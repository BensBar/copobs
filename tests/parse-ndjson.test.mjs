/**
 * tests/parse-ndjson.test.mjs
 * Tests for NDJSON parsing and record normalisation.
 */

import { describe, it, expect } from 'vitest';
import {
  parseNdjson,
  normaliseEnterpriseRecord,
  normaliseUserRecord,
  normaliseUserTeamRecord,
} from '../lib/parse-ndjson.mjs';

// ─── parseNdjson ─────────────────────────────────────────────────────────────

describe('parseNdjson', () => {
  it('parses a single valid NDJSON line', () => {
    const input = JSON.stringify({ foo: 'bar', count: 42 });
    expect(parseNdjson(input)).toEqual([{ foo: 'bar', count: 42 }]);
  });

  it('parses multiple lines', () => {
    const lines = [
      { day: '2024-01-01', total_active_users: 10 },
      { day: '2024-01-02', total_active_users: 15 },
    ];
    const input = lines.map(l => JSON.stringify(l)).join('\n');
    expect(parseNdjson(input)).toEqual(lines);
  });

  it('skips blank lines', () => {
    const input = '{"a":1}\n\n{"b":2}\n';
    expect(parseNdjson(input)).toHaveLength(2);
  });

  it('skips unparseable lines and continues', () => {
    const input = '{"valid":true}\nNOT_JSON\n{"also":true}';
    const result = parseNdjson(input);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ valid: true });
    expect(result[1]).toEqual({ also: true });
  });

  it('returns empty array for empty input', () => {
    expect(parseNdjson('')).toEqual([]);
  });

  it('returns empty array for whitespace-only input', () => {
    expect(parseNdjson('   \n  \n  ')).toEqual([]);
  });
});

// ─── normaliseEnterpriseRecord ────────────────────────────────────────────────

describe('normaliseEnterpriseRecord', () => {
  const raw = {
    date: '2024-01-15',
    total_active_users: 1200,
    total_engaged_users: 800,
    copilot_ide_code_completions: {
      total_engaged_users: 750,
      total_acceptances: 5000,
      languages: [
        { name: 'python', total_acceptances: 3000, total_code_suggestions: 6000 },
        { name: 'javascript', total_acceptances: 2000, total_code_suggestions: 4000 },
      ],
    },
    copilot_ide_chat: {
      total_engaged_users: 400,
      total_chats: 1500,
    },
    copilot_dotcom_chat: {
      total_engaged_users: 200,
      total_chats: 600,
    },
    copilot_dotcom_pull_requests: {
      total_engaged_users: 150,
      total_pr_summaries_created: 300,
    },
  };

  it('extracts the day field (prefers date over day)', () => {
    const r = normaliseEnterpriseRecord(raw, 'enterprise', 'my-ent');
    expect(r.day).toBe('2024-01-15');
  });

  it('falls back to day key if date is missing', () => {
    const { date: _, ...noDate } = raw;
    const r = normaliseEnterpriseRecord({ ...noDate, day: '2024-01-16' }, 'enterprise', 'x');
    expect(r.day).toBe('2024-01-16');
  });

  it('copies scope_type and scope_name', () => {
    const r = normaliseEnterpriseRecord(raw, 'org', 'my-org');
    expect(r.scope_type).toBe('org');
    expect(r.scope_name).toBe('my-org');
  });

  it('extracts total_active_users', () => {
    const r = normaliseEnterpriseRecord(raw, 'enterprise', 'e');
    expect(r.total_active_users).toBe(1200);
  });

  it('sums acceptances across languages', () => {
    const r = normaliseEnterpriseRecord(raw, 'enterprise', 'e');
    expect(r.ide_completions_accepts).toBe(5000); // 3000 + 2000
  });

  it('extracts IDE chat turns', () => {
    const r = normaliseEnterpriseRecord(raw, 'enterprise', 'e');
    expect(r.ide_chat_turns).toBe(1500);
  });

  it('extracts dotcom PR summaries', () => {
    const r = normaliseEnterpriseRecord(raw, 'enterprise', 'e');
    expect(r.dotcom_pr_summaries).toBe(300);
  });

  it('serialises raw_json', () => {
    const r = normaliseEnterpriseRecord(raw, 'enterprise', 'e');
    expect(JSON.parse(r.raw_json)).toEqual(raw);
  });

  it('handles missing copilot sections gracefully', () => {
    const r = normaliseEnterpriseRecord({ date: '2024-01-01', total_active_users: 5 }, 'enterprise', 'e');
    expect(r.ide_chat_turns).toBeNull();
    expect(r.dotcom_chat_turns).toBeNull();
    expect(r.dotcom_pr_summaries).toBeNull();
  });
});

// ─── normaliseUserRecord ──────────────────────────────────────────────────────

describe('normaliseUserRecord', () => {
  const raw = {
    date: '2024-01-15',
    user_id: 'octocat',
    total_active_repositories: 3,
    copilot_ide_code_completions: { total_acceptances: 200 },
    copilot_ide_chat: { total_chats: 50 },
    copilot_dotcom_chat: { total_chats: 10 },
  };

  it('extracts user_id', () => {
    const r = normaliseUserRecord(raw, 'org', 'my-org');
    expect(r.user_id).toBe('octocat');
  });

  it('falls back to login key for user_id', () => {
    const { user_id: _, ...rest } = raw;
    const r = normaliseUserRecord({ ...rest, login: 'johndoe' }, 'org', 'my-org');
    expect(r.user_id).toBe('johndoe');
  });

  it('extracts active repositories', () => {
    const r = normaliseUserRecord(raw, 'org', 'my-org');
    expect(r.total_active_repositories).toBe(3);
  });

  it('extracts ide_completions_accepts', () => {
    const r = normaliseUserRecord(raw, 'org', 'my-org');
    expect(r.ide_completions_accepts).toBe(200);
  });

  it('extracts dotcom_chat_turns', () => {
    const r = normaliseUserRecord(raw, 'org', 'my-org');
    expect(r.dotcom_chat_turns).toBe(10);
  });
});

// ─── normaliseUserTeamRecord ──────────────────────────────────────────────────

describe('normaliseUserTeamRecord', () => {
  it('normalises a standard record', () => {
    const raw = { date: '2024-01-15', user_id: 'alice', team_id: 42, team_slug: 'backend' };
    const r = normaliseUserTeamRecord(raw, 'my-org');
    expect(r.day).toBe('2024-01-15');
    expect(r.user_id).toBe('alice');
    expect(r.team_id).toBe('42');
    expect(r.team_slug).toBe('backend');
    expect(r.scope_name).toBe('my-org');
  });

  it('handles missing team_id', () => {
    const raw = { date: '2024-01-15', user_id: 'bob', team_slug: 'frontend' };
    const r = normaliseUserTeamRecord(raw, 'my-org');
    expect(r.team_id).toBeNull();
  });

  it('uses day key when date is absent', () => {
    const raw = { day: '2024-02-01', user_id: 'carol', team_slug: 'devops' };
    const r = normaliseUserTeamRecord(raw, 'my-org');
    expect(r.day).toBe('2024-02-01');
  });

  it('converts numeric user_id to string', () => {
    const raw = { date: '2024-01-15', user_id: 12345, team_slug: 'infra' };
    const r = normaliseUserTeamRecord(raw, 'my-org');
    expect(r.user_id).toBe('12345');
    expect(typeof r.user_id).toBe('string');
  });
});
