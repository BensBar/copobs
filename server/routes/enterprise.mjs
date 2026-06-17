/**
 * server/routes/enterprise.mjs
 * Enterprise-level summary endpoints.
 */

import { Router } from 'express';
import { getDb } from '../../db/client.mjs';

const router = Router();

// GET /api/enterprise
// Returns the latest aggregate metrics for the configured enterprise.
router.get('/', (req, res) => {
  const db         = getDb();
  const enterprise = process.env.GITHUB_ENTERPRISE;

  if (!enterprise) {
    return res.json({ enterprise: null, message: 'GITHUB_ENTERPRISE not configured.' });
  }

  // Last N days of daily metrics — validate to guard against NaN/unreasonable values
  const days = Math.max(1, Math.min(365, parseInt(req.query.days ?? '30', 10) || 30));
  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceStr = since.toISOString().split('T')[0];

  const metrics = db.prepare(`
    SELECT day, total_active_users, total_engaged_users,
           ide_completions_engaged, ide_completions_accepts,
           ide_chat_engaged, ide_chat_turns,
           dotcom_chat_engaged, dotcom_chat_turns
    FROM usage_enterprise_daily
    WHERE scope_type = 'enterprise' AND scope_name = ? AND day >= ?
    ORDER BY day ASC
  `).all(enterprise, sinceStr);

  // Summary stats
  const latest = metrics[metrics.length - 1] ?? null;
  const totalAccepts = metrics.reduce((s, r) => s + (r.ide_completions_accepts ?? 0), 0);
  const avgActiveUsers = metrics.length
    ? Math.round(metrics.reduce((s, r) => s + (r.total_active_users ?? 0), 0) / metrics.length)
    : 0;

  res.json({
    enterprise,
    days,
    summary: {
      latest_day:        latest?.day ?? null,
      avg_active_users:  avgActiveUsers,
      total_accepts:     totalAccepts,
      latest_active:     latest?.total_active_users ?? null,
      latest_engaged:    latest?.total_engaged_users ?? null,
    },
    trend: metrics,
    ingestion: db.prepare(`
      SELECT report_type, report_date, fetched_at, rows_inserted, rows_skipped, status, error_message
      FROM usage_ingest_log
      WHERE scope_type = 'enterprise' AND scope_name = ?
      ORDER BY fetched_at DESC LIMIT 20
    `).all(enterprise),
  });
});

export default router;
