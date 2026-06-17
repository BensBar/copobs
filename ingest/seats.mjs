/**
 * ingest/seats.mjs
 * Ingests Copilot seat and billing data per org.
 *
 * Endpoints used:
 *   GET /orgs/{org}/copilot/billing        → seat_billing_snapshots
 *   GET /orgs/{org}/copilot/billing/seats  → seat_assignments
 *
 * Each run creates a new snapshot record so history is retained.
 * The latest snapshot per org is what the UI queries for current state.
 */

/**
 * Ingest billing summary and seat list for one org.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {ReturnType<import('../lib/github-client.mjs').createGitHubClient>} client
 * @param {string} org
 * @returns {Promise<{snapshotId:number, seatCount:number}>}
 */
export async function ingestOrgSeats(db, client, org) {
  // ── Billing summary ─────────────────────────────────────────────────────
  let billing = null;
  try {
    billing = await client.get(`/orgs/${org}/copilot/billing`);
  } catch (err) {
    if (err.status === 404) {
      console.warn(`[ingest/seats] No Copilot billing found for org "${org}" (404). Skipping.`);
      return { snapshotId: null, seatCount: 0 };
    }
    throw err;
  }

  const breakdown = billing?.seat_breakdown ?? {};

  const snapshotStmt = db.prepare(`
    INSERT INTO seat_billing_snapshots
      (org, total_seats, seats_added_this_cycle, seats_pending_invite,
       seats_pending_cancel, seats_active_this_cycle, seats_inactive_this_cycle,
       seat_mgmt_setting, raw_json)
    VALUES
      (:org, :total_seats, :seats_added_this_cycle, :seats_pending_invite,
       :seats_pending_cancel, :seats_active_this_cycle, :seats_inactive_this_cycle,
       :seat_mgmt_setting, :raw_json)
  `);

  const snapshotResult = snapshotStmt.run({
    org,
    total_seats:              breakdown.total                 ?? null,
    seats_added_this_cycle:   breakdown.added_this_cycle      ?? null,
    seats_pending_invite:     breakdown.pending_invitation    ?? null,
    seats_pending_cancel:     breakdown.pending_cancellation  ?? null,
    seats_active_this_cycle:  breakdown.active_this_cycle     ?? null,
    seats_inactive_this_cycle: breakdown.inactive_this_cycle  ?? null,
    seat_mgmt_setting:        billing?.seat_management_setting ?? null,
    raw_json:                 JSON.stringify(billing),
  });

  const snapshotId = Number(snapshotResult.lastInsertRowid);

  // ── Individual seats ─────────────────────────────────────────────────────
  let seats = [];
  try {
    seats = await client.paginate(`/orgs/${org}/copilot/billing/seats`, {}, 'seats');
  } catch (err) {
    console.error(`[ingest/seats] Failed to fetch seats for "${org}": ${err.message}`);
  }

  const seatStmt = db.prepare(`
    INSERT INTO seat_assignments
      (snapshot_id, org, user_login, user_id, user_type,
       created_at, updated_at, pending_cancellation_date,
       last_activity_at, last_activity_editor, plan_type, raw_json)
    VALUES
      (:snapshot_id, :org, :user_login, :user_id, :user_type,
       :created_at, :updated_at, :pending_cancellation_date,
       :last_activity_at, :last_activity_editor, :plan_type, :raw_json)
  `);

  const insertAll = db.transaction((seatList) => {
    for (const seat of seatList) {
      const assignee = seat.assignee ?? {};
      seatStmt.run({
        snapshot_id:               snapshotId,
        org,
        user_login:                assignee.login          ?? '',
        user_id:                   assignee.id             ?? null,
        user_type:                 assignee.type           ?? null,
        created_at:                seat.created_at         ?? null,
        updated_at:                seat.updated_at         ?? null,
        pending_cancellation_date: seat.pending_cancellation_date ?? null,
        last_activity_at:          seat.last_activity_at   ?? null,
        last_activity_editor:      seat.last_activity_editor ?? null,
        plan_type:                 seat.plan_type          ?? null,
        raw_json:                  JSON.stringify(seat),
      });
    }
  });

  insertAll(seats);

  console.log(`[ingest/seats] ${org}: snapshot ${snapshotId}, ${seats.length} seats ingested.`);
  return { snapshotId, seatCount: seats.length };
}

/**
 * Fetch a single user's Copilot seat status.
 * Useful for drilldown — not stored in DB, returned directly.
 *
 * @param {ReturnType<import('../lib/github-client.mjs').createGitHubClient>} client
 * @param {string} org
 * @param {string} username
 * @returns {Promise<object|null>}
 */
export async function fetchUserCopilotStatus(client, org, username) {
  try {
    return await client.get(`/orgs/${org}/members/${username}/copilot`);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/**
 * Return the latest seat snapshot for each org from the DB.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string[]} [orgs] - If given, filter to these orgs
 * @returns {object[]}
 */
export function getLatestSeatSnapshots(db, orgs = []) {
  const orgFilter = orgs.length
    ? `AND sbs.org IN (${orgs.map((_, i) => `?${i + 1}`).join(',')})`
    : '';

  return db.prepare(`
    SELECT sbs.*
    FROM seat_billing_snapshots sbs
    INNER JOIN (
      SELECT org, MAX(id) AS max_id
      FROM seat_billing_snapshots
      GROUP BY org
    ) latest ON sbs.id = latest.max_id
    WHERE 1=1 ${orgFilter}
    ORDER BY sbs.org
  `).all(...orgs);
}

/**
 * Return seat assignments for a snapshot, with optional staleness filter.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} snapshotId
 * @param {object} [opts]
 * @param {number} [opts.inactiveDays] - Flag seats inactive for N+ days
 * @returns {object[]}
 */
export function getSeatAssignments(db, snapshotId, opts = {}) {
  const params = [snapshotId];
  let extra = '';

  if (opts.inactiveDays) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - opts.inactiveDays);
    extra = `AND (last_activity_at IS NULL OR last_activity_at < ?)`;
    params.push(cutoff.toISOString());
  }

  return db.prepare(`
    SELECT *
    FROM seat_assignments
    WHERE snapshot_id = ? ${extra}
    ORDER BY last_activity_at ASC NULLS FIRST
  `).all(...params);
}
