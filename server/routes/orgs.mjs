/**
 * server/routes/orgs.mjs
 * Organization-level metrics and seat utilization endpoints.
 */

import { Router } from 'express';
import { getDb } from '../../db/client.mjs';
import { getLatestSeatSnapshots, getSeatAssignments } from '../../ingest/seats.mjs';

const router = Router();

// GET /api/orgs
// Lists all orgs with their latest seat snapshot summary.
router.get('/', (req, res) => {
  const db   = getDb();
  const orgs = (process.env.GITHUB_ORGS ?? '').split(',').map(s => s.trim()).filter(Boolean);

  const snapshots = getLatestSeatSnapshots(db, orgs);

  // Attach latest day's metric for each org
  const orgData = snapshots.map(snap => {
    const latest = db.prepare(`
      SELECT day, total_active_users, total_engaged_users
      FROM usage_enterprise_daily
      WHERE scope_type = 'org' AND scope_name = ?
      ORDER BY day DESC LIMIT 1
    `).get(snap.org);

    return { ...snap, latest_metrics: latest ?? null };
  });

  // Include orgs from config that have no snapshot yet
  const snapshotOrgs = new Set(snapshots.map(s => s.org));
  const missing = orgs.filter(o => !snapshotOrgs.has(o)).map(org => ({
    org, message: 'No data yet — run ingest first.',
  }));

  res.json({ orgs: [...orgData, ...missing] });
});

// GET /api/orgs/:org
// Detailed view for a single org: metrics trend + seat utilization.
router.get('/:org', (req, res) => {
  const db  = getDb();
  const org = req.params.org;
  const days = Math.max(1, Math.min(365, parseInt(req.query.days ?? '30', 10) || 30));

  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceStr = since.toISOString().split('T')[0];

  // Latest snapshot
  const snapshot = db.prepare(`
    SELECT * FROM seat_billing_snapshots
    WHERE org = ?
    ORDER BY id DESC LIMIT 1
  `).get(org);

  // Seat breakdown
  let seats = [];
  if (snapshot) {
    seats = getSeatAssignments(db, snapshot.id, { inactiveDays: 30 });
  }

  // Inactive seat count (null or > 30 days)
  const inactiveSeats = snapshot
    ? db.prepare(`
        SELECT COUNT(*) AS cnt FROM seat_assignments
        WHERE snapshot_id = ? AND (
          last_activity_at IS NULL OR
          last_activity_at < datetime('now', '-30 days')
        )
      `).get(snapshot.id)?.cnt ?? 0
    : 0;

  // Metrics trend
  const metrics = db.prepare(`
    SELECT day, total_active_users, total_engaged_users,
           ide_completions_accepts, ide_chat_turns, dotcom_chat_turns
    FROM usage_enterprise_daily
    WHERE scope_type = 'org' AND scope_name = ? AND day >= ?
    ORDER BY day ASC
  `).all(org, sinceStr);

  res.json({
    org,
    days,
    seat_snapshot: snapshot ?? null,
    seat_utilization: {
      total:          snapshot?.total_seats ?? null,
      active:         snapshot?.seats_active_this_cycle ?? null,
      inactive:       snapshot?.seats_inactive_this_cycle ?? null,
      stale_30d:      inactiveSeats,
      pending_cancel: snapshot?.seats_pending_cancel ?? null,
    },
    inactive_seats: seats,
    metrics_trend: metrics,
  });
});

export default router;
