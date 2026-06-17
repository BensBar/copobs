/**
 * server/routes/users.mjs
 * User-level seat status and daily usage endpoints.
 */

import { Router } from 'express';
import { getDb } from '../../db/client.mjs';

const router = Router();

// GET /api/users/:org
// List users in an org's latest seat snapshot, with usage summary.
router.get('/:org', (req, res) => {
  const db  = getDb();
  const org = req.params.org;
  const limit  = Math.min(Math.max(0, parseInt(req.query.limit  ?? '100', 10) || 100), 500);
  const offset = Math.max(0, parseInt(req.query.offset ?? '0',   10) || 0);
  const filter = req.query.filter; // 'inactive' | 'active'

  // Get latest snapshot
  const snapshot = db.prepare(`
    SELECT id FROM seat_billing_snapshots WHERE org = ? ORDER BY id DESC LIMIT 1
  `).get(org);

  if (!snapshot) {
    return res.json({ org, message: 'No seat data. Run ingest first.', users: [] });
  }

  let inactiveClause = '';
  if (filter === 'inactive') {
    inactiveClause = `AND (sa.last_activity_at IS NULL OR sa.last_activity_at < datetime('now', '-30 days'))`;
  } else if (filter === 'active') {
    inactiveClause = `AND sa.last_activity_at >= datetime('now', '-30 days')`;
  }

  const users = db.prepare(`
    SELECT
      sa.user_login,
      sa.last_activity_at,
      sa.last_activity_editor,
      sa.pending_cancellation_date,
      sa.plan_type,
      sa.created_at AS seat_created_at,
      u.ide_completions_accepts,
      u.ide_chat_turns,
      u.dotcom_chat_turns,
      u.day AS latest_usage_day
    FROM seat_assignments sa
    LEFT JOIN (
      SELECT ud.user_id, ud.day, ud.ide_completions_accepts, ud.ide_chat_turns, ud.dotcom_chat_turns
      FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY day DESC) AS rn
        FROM usage_user_daily WHERE scope_name = ?
      ) ud WHERE ud.rn = 1
    ) u ON u.user_id = sa.user_login
    WHERE sa.snapshot_id = ? ${inactiveClause}
    ORDER BY sa.last_activity_at DESC NULLS LAST
    LIMIT ? OFFSET ?
  `).all(org, snapshot.id, limit, offset);

  const total = db.prepare(`
    SELECT COUNT(*) AS cnt FROM seat_assignments WHERE snapshot_id = ?
  `).get(snapshot.id)?.cnt ?? 0;

  res.json({ org, total, limit, offset, users });
});

// GET /api/users/:org/:username
// User profile: seat status + daily usage history.
router.get('/:org/:username', (req, res) => {
  const db  = getDb();
  const { org, username } = req.params;
  const days = Math.max(1, Math.min(365, parseInt(req.query.days ?? '30', 10) || 30));

  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceStr = since.toISOString().split('T')[0];

  // Latest seat record
  const seat = db.prepare(`
    SELECT sa.*
    FROM seat_assignments sa
    INNER JOIN (
      SELECT id FROM seat_billing_snapshots WHERE org = ? ORDER BY id DESC LIMIT 1
    ) snap ON sa.snapshot_id = snap.id
    WHERE sa.user_login = ?
  `).get(org, username);

  // Daily usage
  const usage = db.prepare(`
    SELECT day, ide_completions_accepts, ide_completions_turns,
           ide_chat_turns, dotcom_chat_turns
    FROM usage_user_daily
    WHERE scope_name = ? AND user_id = ? AND day >= ?
    ORDER BY day ASC
  `).all(org, username, sinceStr);

  // Teams this user belongs to (latest day)
  const latestDay = db.prepare(`
    SELECT MAX(day) AS d FROM usage_user_teams_daily WHERE scope_name = ? AND user_id = ?
  `).get(org, username)?.d;

  const teams = latestDay ? db.prepare(`
    SELECT team_slug, team_id FROM usage_user_teams_daily
    WHERE scope_name = ? AND user_id = ? AND day = ?
  `).all(org, username, latestDay) : [];

  const daysSinceActive = seat?.last_activity_at
    ? Math.floor((Date.now() - new Date(seat.last_activity_at).getTime()) / 86_400_000)
    : null;

  res.json({
    org,
    username,
    seat: seat ?? null,
    days_since_active: daysSinceActive,
    teams,
    usage_days: days,
    usage,
  });
});

export default router;
