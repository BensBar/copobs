/**
 * lib/derive-teams.mjs
 * Derive team-level metrics by joining user-teams and per-user usage data.
 *
 * Logic:
 *   For each (day, org, team_slug):
 *     - Find all user_ids that appear in usage_user_teams_daily for that key
 *     - Sum their usage counters from usage_user_daily
 *     - Write results into derived_team_daily (upsert)
 *
 * Caveat: Teams with fewer than 5 active seats may be omitted from the
 * user-teams-1-day report by the GitHub API (privacy threshold). Such teams
 * will appear with zero members in the derived table.
 */

/**
 * Re-derive team metrics for all (day, org) combinations that have new data.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {object} [opts]
 * @param {string} [opts.day]  - If given, only re-derive for this day (YYYY-MM-DD)
 * @param {string} [opts.org]  - If given, only re-derive for this org
 * @returns {{ inserted: number, updated: number }}
 */
export function deriveTeamMetrics(db, opts = {}) {
  const whereClauses = [];
  const params = {};

  if (opts.day) { whereClauses.push('ut.day = :day');   params.day = opts.day; }
  if (opts.org) { whereClauses.push('ut.scope_name = :org'); params.org = opts.org; }

  const where = whereClauses.length ? `AND ${whereClauses.join(' AND ')}` : '';

  const rows = db.prepare(`
    SELECT
      ut.day,
      ut.scope_name                                    AS org,
      ut.team_slug,
      MAX(ut.team_id)                                  AS team_id,
      COUNT(DISTINCT ut.user_id)                       AS member_count,
      COUNT(DISTINCT CASE WHEN (
        COALESCE(u.ide_completions_accepts, 0) +
        COALESCE(u.ide_chat_turns, 0) +
        COALESCE(u.dotcom_chat_turns, 0)
      ) > 0 THEN ut.user_id END)                       AS active_users,
      COALESCE(SUM(u.ide_completions_accepts), 0)      AS ide_completions_accepts,
      COALESCE(SUM(u.ide_completions_turns), 0)        AS ide_completions_turns,
      COALESCE(SUM(u.ide_chat_turns), 0)               AS ide_chat_turns,
      COALESCE(SUM(u.dotcom_chat_turns), 0)            AS dotcom_chat_turns
    FROM usage_user_teams_daily ut
    LEFT JOIN usage_user_daily u
      ON  u.day        = ut.day
      AND u.scope_name = ut.scope_name
      AND u.user_id    = ut.user_id
    WHERE 1=1 ${where}
    GROUP BY ut.day, ut.scope_name, ut.team_slug
  `).all(params);

  const upsert = db.prepare(`
    INSERT INTO derived_team_daily
      (day, org, team_slug, team_id, member_count, active_users,
       ide_completions_accepts, ide_completions_turns, ide_chat_turns, dotcom_chat_turns)
    VALUES
      (:day, :org, :team_slug, :team_id, :member_count, :active_users,
       :ide_completions_accepts, :ide_completions_turns, :ide_chat_turns, :dotcom_chat_turns)
    ON CONFLICT (day, org, team_slug) DO UPDATE SET
      team_id                  = excluded.team_id,
      member_count             = excluded.member_count,
      active_users             = excluded.active_users,
      ide_completions_accepts  = excluded.ide_completions_accepts,
      ide_completions_turns    = excluded.ide_completions_turns,
      ide_chat_turns           = excluded.ide_chat_turns,
      dotcom_chat_turns        = excluded.dotcom_chat_turns,
      derived_at               = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `);

  let inserted = 0;
  let updated  = 0;

  const run = db.transaction(() => {
    for (const row of rows) {
      const result = upsert.run(row);
      if (result.changes > 0) {
        // SQLite doesn't distinguish insert vs update from `changes`; we use lastInsertRowid
        if (result.lastInsertRowid && result.lastInsertRowid > 0) inserted++;
        else updated++;
      }
    }
  });

  run();
  return { inserted, updated, total: rows.length };
}

/**
 * Return derived team metrics for a given org (and optional day range).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} org
 * @param {object} [opts]
 * @param {string} [opts.from] - YYYY-MM-DD
 * @param {string} [opts.to]   - YYYY-MM-DD
 * @returns {object[]}
 */
export function getTeamMetrics(db, org, opts = {}) {
  const params = { org };
  const clauses = ['org = :org'];

  if (opts.from) { clauses.push('day >= :from'); params.from = opts.from; }
  if (opts.to)   { clauses.push('day <= :to');   params.to   = opts.to; }

  return db.prepare(`
    SELECT * FROM derived_team_daily
    WHERE ${clauses.join(' AND ')}
    ORDER BY day DESC, active_users DESC
  `).all(params);
}
