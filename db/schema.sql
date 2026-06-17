-- Copilot Observability — SQLite Schema
-- Run automatically by db/client.mjs on first connection.
-- Idempotent: all tables use IF NOT EXISTS.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Ingestion audit log
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS usage_ingest_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  fetched_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  scope_type      TEXT    NOT NULL, -- 'enterprise' | 'org'
  scope_name      TEXT    NOT NULL, -- enterprise slug or org login
  report_type     TEXT    NOT NULL, -- 'enterprise-1-day' | 'users-1-day' | 'user-teams-1-day'
  report_date     TEXT,             -- YYYY-MM-DD, null if API didn't specify
  rows_inserted   INTEGER NOT NULL DEFAULT 0,
  rows_skipped    INTEGER NOT NULL DEFAULT 0,
  status          TEXT    NOT NULL DEFAULT 'ok', -- 'ok' | 'error'
  error_message   TEXT,
  UNIQUE (scope_type, scope_name, report_type, report_date)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Raw enterprise/org aggregate metrics (from enterprise-1-day / org-1-day)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS usage_enterprise_daily (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  day                       TEXT    NOT NULL, -- YYYY-MM-DD
  scope_type                TEXT    NOT NULL, -- 'enterprise' | 'org'
  scope_name                TEXT    NOT NULL, -- slug
  total_active_users        INTEGER,
  total_engaged_users       INTEGER,
  -- IDE code completions
  ide_completions_engaged   INTEGER,
  ide_completions_accepts   INTEGER,
  ide_completions_turns     INTEGER,
  -- IDE chat
  ide_chat_engaged          INTEGER,
  ide_chat_turns            INTEGER,
  -- dotcom chat
  dotcom_chat_engaged       INTEGER,
  dotcom_chat_turns         INTEGER,
  -- dotcom pull requests
  dotcom_pr_engaged         INTEGER,
  dotcom_pr_summaries       INTEGER,
  -- Full raw JSON blob for forward compatibility
  raw_json                  TEXT,
  ingested_at               TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (day, scope_type, scope_name)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Per-user daily usage (from users-1-day report)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS usage_user_daily (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  day                       TEXT    NOT NULL,
  scope_type                TEXT    NOT NULL,
  scope_name                TEXT    NOT NULL,
  user_id                   TEXT    NOT NULL, -- GitHub user login or numeric id
  total_active_repositories INTEGER,
  total_engaged_users       INTEGER,
  ide_completions_accepts   INTEGER,
  ide_completions_turns     INTEGER,
  ide_chat_turns            INTEGER,
  dotcom_chat_turns         INTEGER,
  raw_json                  TEXT,
  ingested_at               TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (day, scope_type, scope_name, user_id)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. User-team mapping (from user-teams-1-day report)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS usage_user_teams_daily (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  day         TEXT    NOT NULL,
  scope_name  TEXT    NOT NULL, -- org login
  user_id     TEXT    NOT NULL,
  team_id     TEXT,
  team_slug   TEXT    NOT NULL,
  raw_json    TEXT,
  ingested_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (day, scope_name, user_id, team_slug)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Seat billing snapshots (from /orgs/{org}/copilot/billing)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS seat_billing_snapshots (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshotted_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  org                     TEXT    NOT NULL,
  total_seats             INTEGER,
  seats_added_this_cycle  INTEGER,
  seats_pending_invite    INTEGER,
  seats_pending_cancel    INTEGER,
  seats_active_this_cycle INTEGER,
  seats_inactive_this_cycle INTEGER,
  seat_mgmt_setting       TEXT,
  raw_json                TEXT
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Individual seat assignments (from /orgs/{org}/copilot/billing/seats)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS seat_assignments (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id             INTEGER NOT NULL REFERENCES seat_billing_snapshots(id),
  org                     TEXT    NOT NULL,
  user_login              TEXT    NOT NULL,
  user_id                 INTEGER,
  user_type               TEXT,   -- 'User' | 'Bot' | 'Organization'
  created_at              TEXT,
  updated_at              TEXT,
  pending_cancellation_date TEXT,
  last_activity_at        TEXT,
  last_activity_editor    TEXT,
  plan_type               TEXT,
  raw_json                TEXT
);
CREATE INDEX IF NOT EXISTS idx_seat_assignments_org_login ON seat_assignments(org, user_login);
CREATE INDEX IF NOT EXISTS idx_seat_assignments_last_activity ON seat_assignments(last_activity_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Derived team metrics (materialized by ingest/derive-teams job)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS derived_team_daily (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  day                       TEXT    NOT NULL,
  org                       TEXT    NOT NULL,
  team_slug                 TEXT    NOT NULL,
  team_id                   TEXT,
  member_count              INTEGER, -- users from user-teams report joined to usage that day
  active_users              INTEGER, -- users with completions or chat activity
  ide_completions_accepts   INTEGER,
  ide_completions_turns     INTEGER,
  ide_chat_turns            INTEGER,
  dotcom_chat_turns         INTEGER,
  derived_at                TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (day, org, team_slug)
);
CREATE INDEX IF NOT EXISTS idx_derived_team_daily_day ON derived_team_daily(day, org);
