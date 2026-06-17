/**
 * tests/derive-teams.test.mjs
 * Tests for team metric derivation logic.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDb, closeDb } from '../db/client.mjs';
import { deriveTeamMetrics, getTeamMetrics } from '../lib/derive-teams.mjs';

// Use an in-memory database for tests
process.env.DB_PATH = ':memory:';

describe('deriveTeamMetrics', () => {
  let db;

  beforeEach(() => {
    closeDb();
    db = getDb(':memory:');

    // Seed user-teams data
    db.prepare(`
      INSERT INTO usage_user_teams_daily (day, scope_name, user_id, team_id, team_slug, raw_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('2024-01-15', 'my-org', 'alice', '10', 'backend', '{}');

    db.prepare(`
      INSERT INTO usage_user_teams_daily (day, scope_name, user_id, team_id, team_slug, raw_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('2024-01-15', 'my-org', 'bob', '10', 'backend', '{}');

    db.prepare(`
      INSERT INTO usage_user_teams_daily (day, scope_name, user_id, team_id, team_slug, raw_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('2024-01-15', 'my-org', 'carol', '20', 'frontend', '{}');

    // Seed per-user usage data
    db.prepare(`
      INSERT INTO usage_user_daily (day, scope_type, scope_name, user_id,
        ide_completions_accepts, ide_completions_turns, ide_chat_turns, dotcom_chat_turns, raw_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('2024-01-15', 'org', 'my-org', 'alice', 50, 100, 20, 5, '{}');

    db.prepare(`
      INSERT INTO usage_user_daily (day, scope_type, scope_name, user_id,
        ide_completions_accepts, ide_completions_turns, ide_chat_turns, dotcom_chat_turns, raw_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('2024-01-15', 'org', 'my-org', 'bob', 30, 60, 10, 2, '{}');

    // carol has no usage entry (she's in the team but inactive)
  });

  afterEach(() => {
    closeDb();
  });

  it('creates derived_team_daily rows for all teams', () => {
    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });

    const rows = db.prepare('SELECT * FROM derived_team_daily ORDER BY team_slug').all();
    expect(rows).toHaveLength(2);
    const slugs = rows.map(r => r.team_slug);
    expect(slugs).toContain('backend');
    expect(slugs).toContain('frontend');
  });

  it('sums usage correctly for backend team (alice + bob)', () => {
    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });

    const backend = db.prepare(
      "SELECT * FROM derived_team_daily WHERE org = 'my-org' AND team_slug = 'backend'"
    ).get();

    expect(backend.ide_completions_accepts).toBe(80);  // 50 + 30
    expect(backend.ide_chat_turns).toBe(30);            // 20 + 10
    expect(backend.dotcom_chat_turns).toBe(7);          // 5 + 2
    expect(backend.member_count).toBe(2);
    expect(backend.active_users).toBe(2);               // both alice and bob are active
  });

  it('handles team members with no usage (carol in frontend)', () => {
    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });

    const frontend = db.prepare(
      "SELECT * FROM derived_team_daily WHERE org = 'my-org' AND team_slug = 'frontend'"
    ).get();

    expect(frontend.member_count).toBe(1);
    expect(frontend.active_users).toBe(0);              // carol has no usage
    expect(frontend.ide_completions_accepts).toBe(0);
  });

  it('is idempotent — running twice does not duplicate rows', () => {
    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });
    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });

    const count = db.prepare('SELECT COUNT(*) AS c FROM derived_team_daily').get().c;
    expect(count).toBe(2);  // still just 2 rows, not 4
  });

  it('updates values on re-derivation', () => {
    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });

    // Add more usage for alice
    db.prepare(`
      UPDATE usage_user_daily SET ide_completions_accepts = 999
      WHERE user_id = 'alice' AND day = '2024-01-15'
    `).run();

    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });

    const backend = db.prepare(
      "SELECT ide_completions_accepts FROM derived_team_daily WHERE team_slug = 'backend'"
    ).get();
    expect(backend.ide_completions_accepts).toBe(1029); // 999 + 30
  });

  it('scopes derivation to a specific org when opts.org is set', () => {
    // Add data for a different org
    db.prepare(`
      INSERT INTO usage_user_teams_daily (day, scope_name, user_id, team_slug, raw_json)
      VALUES ('2024-01-15', 'other-org', 'dave', 'ops', '{}')
    `).run();

    deriveTeamMetrics(db, { org: 'my-org', day: '2024-01-15' });

    const otherOrgRows = db.prepare(
      "SELECT COUNT(*) AS c FROM derived_team_daily WHERE org = 'other-org'"
    ).get().c;
    expect(otherOrgRows).toBe(0);
  });
});

// ─── getTeamMetrics ───────────────────────────────────────────────────────────

describe('getTeamMetrics', () => {
  let db;

  beforeEach(() => {
    closeDb();
    db = getDb(':memory:');

    // Insert some derived rows
    const insert = db.prepare(`
      INSERT INTO derived_team_daily
        (day, org, team_slug, member_count, active_users, ide_completions_accepts, ide_chat_turns, dotcom_chat_turns)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run('2024-01-13', 'my-org', 'backend', 3, 2, 100, 20, 5);
    insert.run('2024-01-14', 'my-org', 'backend', 3, 3, 120, 25, 8);
    insert.run('2024-01-15', 'my-org', 'backend', 3, 1, 50,  10, 2);
    insert.run('2024-01-15', 'my-org', 'frontend', 2, 2, 80, 15, 3);
    insert.run('2024-01-15', 'other-org', 'ops', 1, 1, 40, 5, 0);
  });

  afterEach(() => {
    closeDb();
  });

  it('returns rows for the given org only', () => {
    const rows = getTeamMetrics(db, 'my-org');
    const orgs = [...new Set(rows.map(r => r.org))];
    expect(orgs).toEqual(['my-org']);
  });

  it('filters by from date', () => {
    const rows = getTeamMetrics(db, 'my-org', { from: '2024-01-14' });
    const days = rows.map(r => r.day);
    expect(days.every(d => d >= '2024-01-14')).toBe(true);
    expect(days).not.toContain('2024-01-13');
  });

  it('filters by to date', () => {
    const rows = getTeamMetrics(db, 'my-org', { to: '2024-01-14' });
    const days = rows.map(r => r.day);
    expect(days.every(d => d <= '2024-01-14')).toBe(true);
    expect(days).not.toContain('2024-01-15');
  });

  it('returns rows in day DESC order', () => {
    const rows = getTeamMetrics(db, 'my-org', {});
    const days = rows.map(r => r.day);
    const sorted = [...days].sort().reverse();
    expect(days).toEqual(sorted);
  });

  it('returns empty array when no data for org', () => {
    const rows = getTeamMetrics(db, 'nonexistent-org');
    expect(rows).toEqual([]);
  });
});
