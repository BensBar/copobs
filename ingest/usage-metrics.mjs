/**
 * ingest/usage-metrics.mjs
 * Ingests Copilot Usage Metrics from the GitHub API.
 *
 * The GitHub Copilot Metrics API (api-version: 2022-11-28+) exposes per-day
 * aggregate and per-user data. This module supports two patterns:
 *
 *   1. REPORT-LINKS pattern (preferred): The API returns a list of report objects
 *      each with a `download_links` array of signed NDJSON URLs. We download
 *      each NDJSON file and upsert the parsed records.
 *
 *   2. DIRECT JSON pattern (fallback): The API returns a JSON array of metric
 *      objects directly (e.g., GET /enterprises/{ent}/copilot/metrics).
 *      We normalise and upsert these directly.
 *
 * Ingestion is idempotent: the UNIQUE constraint on (day, scope_type, scope_name)
 * triggers an INSERT OR IGNORE so reruns are safe.
 *
 * Supported report types:
 *   - enterprise-1-day  → usage_enterprise_daily
 *   - users-1-day       → usage_user_daily
 *   - user-teams-1-day  → usage_user_teams_daily
 *   - org-1-day         → usage_enterprise_daily  (scope_type = 'org')
 */

import {
  downloadAndParseNdjson,
  normaliseEnterpriseRecord,
  normaliseUserRecord,
  normaliseUserTeamRecord,
} from '../lib/parse-ndjson.mjs';

// ─── Statements (lazily prepared) ───────────────────────────────────────────

function stmts(db) {
  return {
    logUpsert: db.prepare(`
      INSERT INTO usage_ingest_log
        (scope_type, scope_name, report_type, report_date, rows_inserted, rows_skipped, status, error_message)
      VALUES
        (:scope_type, :scope_name, :report_type, :report_date, :rows_inserted, :rows_skipped, :status, :error_message)
      ON CONFLICT (scope_type, scope_name, report_type, report_date) DO UPDATE SET
        fetched_at    = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
        rows_inserted = excluded.rows_inserted,
        rows_skipped  = excluded.rows_skipped,
        status        = excluded.status,
        error_message = excluded.error_message
    `),

    insertEnterprise: db.prepare(`
      INSERT OR IGNORE INTO usage_enterprise_daily
        (day, scope_type, scope_name, total_active_users, total_engaged_users,
         ide_completions_engaged, ide_completions_accepts, ide_completions_turns,
         ide_chat_engaged, ide_chat_turns, dotcom_chat_engaged, dotcom_chat_turns,
         dotcom_pr_engaged, dotcom_pr_summaries, raw_json)
      VALUES
        (:day, :scope_type, :scope_name, :total_active_users, :total_engaged_users,
         :ide_completions_engaged, :ide_completions_accepts, :ide_completions_turns,
         :ide_chat_engaged, :ide_chat_turns, :dotcom_chat_engaged, :dotcom_chat_turns,
         :dotcom_pr_engaged, :dotcom_pr_summaries, :raw_json)
    `),

    insertUser: db.prepare(`
      INSERT OR IGNORE INTO usage_user_daily
        (day, scope_type, scope_name, user_id,
         total_active_repositories, total_engaged_users,
         ide_completions_accepts, ide_completions_turns,
         ide_chat_turns, dotcom_chat_turns, raw_json)
      VALUES
        (:day, :scope_type, :scope_name, :user_id,
         :total_active_repositories, :total_engaged_users,
         :ide_completions_accepts, :ide_completions_turns,
         :ide_chat_turns, :dotcom_chat_turns, :raw_json)
    `),

    insertUserTeam: db.prepare(`
      INSERT OR IGNORE INTO usage_user_teams_daily
        (day, scope_name, user_id, team_id, team_slug, raw_json)
      VALUES
        (:day, :scope_name, :user_id, :team_id, :team_slug, :raw_json)
    `),
  };
}

// ─── Enterprise-level ingestion ──────────────────────────────────────────────

/**
 * Ingest enterprise-level aggregate metrics.
 *
 * Tries the report-links API first; falls back to the direct metrics endpoint.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {ReturnType<import('../lib/github-client.mjs').createGitHubClient>} client
 * @param {string} enterprise - Enterprise slug
 * @param {object} [opts]
 * @param {string} [opts.since] - ISO date string for filtering (YYYY-MM-DD)
 * @returns {Promise<{inserted:number, skipped:number}>}
 */
export async function ingestEnterpriseMetrics(db, client, enterprise, opts = {}) {
  const s = stmts(db);
  let totalInserted = 0;
  let totalSkipped  = 0;

  try {
    // Try report-links pattern first
    const reports = await fetchReportLinks(client, 'enterprise', enterprise, 'enterprise-1-day', opts);

    if (reports) {
      for (const report of reports) {
        const records = await downloadAndParseNdjson(report.url, (url) => client.download(url));
        const { inserted, skipped } = upsertEnterpriseRecords(db, s, records, 'enterprise', enterprise);
        totalInserted += inserted;
        totalSkipped  += skipped;

        s.logUpsert.run({
          scope_type: 'enterprise', scope_name: enterprise,
          report_type: 'enterprise-1-day', report_date: report.date ?? null,
          rows_inserted: inserted, rows_skipped: skipped,
          status: 'ok', error_message: null,
        });
      }
    } else {
      // Fallback: direct JSON metrics endpoint
      const data = await client.get(`/enterprises/${enterprise}/copilot/metrics`, opts.since ? { since: opts.since } : {});
      const records = Array.isArray(data) ? data : [data];
      const { inserted, skipped } = upsertEnterpriseRecords(db, s, records, 'enterprise', enterprise);
      totalInserted += inserted;
      totalSkipped  += skipped;

      s.logUpsert.run({
        scope_type: 'enterprise', scope_name: enterprise,
        report_type: 'enterprise-1-day', report_date: null,
        rows_inserted: inserted, rows_skipped: skipped,
        status: 'ok', error_message: null,
      });
    }
  } catch (err) {
    console.error(`[ingest/enterprise] Failed for ${enterprise}: ${err.message}`);
    s.logUpsert.run({
      scope_type: 'enterprise', scope_name: enterprise,
      report_type: 'enterprise-1-day', report_date: null,
      rows_inserted: 0, rows_skipped: 0,
      status: 'error', error_message: err.message,
    });
  }

  return { inserted: totalInserted, skipped: totalSkipped };
}

/**
 * Ingest org-level aggregate metrics.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {ReturnType<import('../lib/github-client.mjs').createGitHubClient>} client
 * @param {string} org - Org login
 * @param {object} [opts]
 * @returns {Promise<{inserted:number, skipped:number}>}
 */
export async function ingestOrgMetrics(db, client, org, opts = {}) {
  const s = stmts(db);
  let totalInserted = 0;
  let totalSkipped  = 0;

  try {
    const reports = await fetchReportLinks(client, 'org', org, 'org-1-day', opts);

    if (reports) {
      for (const report of reports) {
        const records = await downloadAndParseNdjson(report.url, (url) => client.download(url));
        const { inserted, skipped } = upsertEnterpriseRecords(db, s, records, 'org', org);
        totalInserted += inserted;
        totalSkipped  += skipped;

        s.logUpsert.run({
          scope_type: 'org', scope_name: org,
          report_type: 'org-1-day', report_date: report.date ?? null,
          rows_inserted: inserted, rows_skipped: skipped,
          status: 'ok', error_message: null,
        });
      }
    } else {
      const data = await client.get(`/orgs/${org}/copilot/metrics`, opts.since ? { since: opts.since } : {});
      const records = Array.isArray(data) ? data : [data];
      const { inserted, skipped } = upsertEnterpriseRecords(db, s, records, 'org', org);
      totalInserted += inserted;
      totalSkipped  += skipped;

      s.logUpsert.run({
        scope_type: 'org', scope_name: org, report_type: 'org-1-day', report_date: null,
        rows_inserted: inserted, rows_skipped: skipped, status: 'ok', error_message: null,
      });
    }
  } catch (err) {
    console.error(`[ingest/org] Failed for ${org}: ${err.message}`);
    s.logUpsert.run({
      scope_type: 'org', scope_name: org, report_type: 'org-1-day', report_date: null,
      rows_inserted: 0, rows_skipped: 0, status: 'error', error_message: err.message,
    });
  }

  return { inserted: totalInserted, skipped: totalSkipped };
}

// ─── Per-user ingestion ──────────────────────────────────────────────────────

/**
 * Ingest per-user daily metrics for an enterprise.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {ReturnType<import('../lib/github-client.mjs').createGitHubClient>} client
 * @param {string} enterprise
 * @param {object} [opts]
 * @returns {Promise<{inserted:number, skipped:number}>}
 */
export async function ingestEnterpriseUserMetrics(db, client, enterprise, opts = {}) {
  return _ingestUsers(db, client, 'enterprise', enterprise, opts);
}

/**
 * Ingest per-user daily metrics for an org.
 */
export async function ingestOrgUserMetrics(db, client, org, opts = {}) {
  return _ingestUsers(db, client, 'org', org, opts);
}

async function _ingestUsers(db, client, scopeType, scopeName, opts) {
  const s = stmts(db);
  const reportType = `${scopeType === 'enterprise' ? 'enterprise' : 'org'}-users-1-day`;
  let totalInserted = 0;
  let totalSkipped  = 0;

  try {
    const path = scopeType === 'enterprise'
      ? `/enterprises/${scopeName}/copilot/usage`
      : `/orgs/${scopeName}/copilot/usage`;

    const reports = await fetchReportLinks(client, scopeType, scopeName, 'users-1-day', opts);

    if (reports) {
      for (const report of reports) {
        const records = await downloadAndParseNdjson(report.url, (url) => client.download(url));
        const { inserted, skipped } = upsertUserRecords(db, s, records, scopeType, scopeName);
        totalInserted += inserted;
        totalSkipped  += skipped;
        s.logUpsert.run({
          scope_type: scopeType, scope_name: scopeName,
          report_type: 'users-1-day', report_date: report.date ?? null,
          rows_inserted: inserted, rows_skipped: skipped, status: 'ok', error_message: null,
        });
      }
    } else {
      // The direct /copilot/usage endpoint returns aggregate data, not per-user.
      // Per-user data requires the report-links API or a different endpoint.
      // Log as skipped with a note.
      console.warn(`[ingest/users] No report-links API available for ${scopeName}. Per-user ingestion skipped.`);
      s.logUpsert.run({
        scope_type: scopeType, scope_name: scopeName,
        report_type: 'users-1-day', report_date: null,
        rows_inserted: 0, rows_skipped: 0,
        status: 'ok', error_message: 'No report-links endpoint found; skipped',
      });
    }
  } catch (err) {
    console.error(`[ingest/users] Failed for ${scopeName}: ${err.message}`);
    s.logUpsert.run({
      scope_type: scopeType, scope_name: scopeName,
      report_type: 'users-1-day', report_date: null,
      rows_inserted: 0, rows_skipped: 0, status: 'error', error_message: err.message,
    });
  }

  return { inserted: totalInserted, skipped: totalSkipped };
}

// ─── User-teams ingestion ────────────────────────────────────────────────────

/**
 * Ingest user-teams mapping for an org.
 */
export async function ingestOrgUserTeams(db, client, org, opts = {}) {
  const s = stmts(db);
  let totalInserted = 0;
  let totalSkipped  = 0;

  try {
    const reports = await fetchReportLinks(client, 'org', org, 'user-teams-1-day', opts);

    if (reports) {
      for (const report of reports) {
        const records = await downloadAndParseNdjson(report.url, (url) => client.download(url));
        const { inserted, skipped } = upsertUserTeamRecords(db, s, records, org);
        totalInserted += inserted;
        totalSkipped  += skipped;
        s.logUpsert.run({
          scope_type: 'org', scope_name: org,
          report_type: 'user-teams-1-day', report_date: report.date ?? null,
          rows_inserted: inserted, rows_skipped: skipped, status: 'ok', error_message: null,
        });
      }
    } else {
      console.warn(`[ingest/user-teams] No report-links API available for ${org}. User-teams ingestion skipped.`);
      s.logUpsert.run({
        scope_type: 'org', scope_name: org, report_type: 'user-teams-1-day', report_date: null,
        rows_inserted: 0, rows_skipped: 0, status: 'ok', error_message: 'No report-links endpoint found; skipped',
      });
    }
  } catch (err) {
    console.error(`[ingest/user-teams] Failed for ${org}: ${err.message}`);
    s.logUpsert.run({
      scope_type: 'org', scope_name: org, report_type: 'user-teams-1-day', report_date: null,
      rows_inserted: 0, rows_skipped: 0, status: 'error', error_message: err.message,
    });
  }

  return { inserted: totalInserted, skipped: totalSkipped };
}

// ─── Report-links API helper ─────────────────────────────────────────────────

/**
 * Try to fetch download links from the Copilot Usage Metrics report-links API.
 * Returns null if the endpoint doesn't exist (404) so callers can fall back.
 *
 * The expected API shape:
 *   GET /enterprises/{ent}/copilot/usage/reports?report_type=enterprise-1-day
 *   Response: [{ report_type, generated_at, download_links: [{ url, expires_at }] }]
 *
 * @returns {Promise<Array<{url:string, date:string|null}>|null>}
 */
async function fetchReportLinks(client, scopeType, scopeName, reportType, opts = {}) {
  const basePath = scopeType === 'enterprise'
    ? `/enterprises/${scopeName}/copilot/usage/reports`
    : `/orgs/${scopeName}/copilot/usage/reports`;

  try {
    const data = await client.get(basePath, { report_type: reportType });
    if (!Array.isArray(data)) return null;

    const links = [];
    for (const report of data) {
      const date = report.generated_at ? report.generated_at.split('T')[0] : null;
      for (const link of (report.download_links ?? [])) {
        links.push({ url: link.url, date });
      }
    }
    return links.length > 0 ? links : null;
  } catch (err) {
    if (err.status === 404 || err.status === 422) return null;
    throw err;
  }
}

// ─── Upsert helpers ──────────────────────────────────────────────────────────

function upsertEnterpriseRecords(db, s, records, scopeType, scopeName) {
  let inserted = 0;
  let skipped  = 0;

  const run = db.transaction(() => {
    for (const raw of records) {
      const normalised = normaliseEnterpriseRecord(raw, scopeType, scopeName);
      if (!normalised.day) { skipped++; continue; }
      const result = s.insertEnterprise.run(normalised);
      if (result.changes > 0) inserted++; else skipped++;
    }
  });

  run();
  return { inserted, skipped };
}

function upsertUserRecords(db, s, records, scopeType, scopeName) {
  let inserted = 0;
  let skipped  = 0;

  const run = db.transaction(() => {
    for (const raw of records) {
      const normalised = normaliseUserRecord(raw, scopeType, scopeName);
      if (!normalised.day || !normalised.user_id) { skipped++; continue; }
      const result = s.insertUser.run(normalised);
      if (result.changes > 0) inserted++; else skipped++;
    }
  });

  run();
  return { inserted, skipped };
}

function upsertUserTeamRecords(db, s, records, scopeName) {
  let inserted = 0;
  let skipped  = 0;

  const run = db.transaction(() => {
    for (const raw of records) {
      const normalised = normaliseUserTeamRecord(raw, scopeName);
      if (!normalised.day || !normalised.user_id || !normalised.team_slug) { skipped++; continue; }
      const result = s.insertUserTeam.run(normalised);
      if (result.changes > 0) inserted++; else skipped++;
    }
  });

  run();
  return { inserted, skipped };
}
