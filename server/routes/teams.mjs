/**
 * server/routes/teams.mjs
 * Team-level metrics endpoints (derived from joined user + user-teams data).
 */

import { Router } from 'express';
import { getDb } from '../../db/client.mjs';
import { getTeamMetrics } from '../../lib/derive-teams.mjs';

const router = Router();

// GET /api/teams/:org
// List all teams for an org with their latest derived metrics.
router.get('/:org', (req, res) => {
  const db  = getDb();
  const org = req.params.org;
  const days = Math.max(1, Math.min(365, parseInt(req.query.days ?? '7', 10) || 7));

  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceStr = since.toISOString().split('T')[0];

  const metrics = getTeamMetrics(db, org, { from: sinceStr });

  // Group by team_slug, picking the most recent row for summary
  const byTeam = {};
  for (const row of metrics) {
    if (!byTeam[row.team_slug]) {
      byTeam[row.team_slug] = {
        team_slug:              row.team_slug,
        team_id:                row.team_id,
        latest_day:             row.day,
        member_count:           row.member_count,
        active_users:           row.active_users,
        ide_completions_accepts: row.ide_completions_accepts,
        ide_chat_turns:         row.ide_chat_turns,
        trend:                  [],
      };
    }
    byTeam[row.team_slug].trend.push({
      day:                     row.day,
      active_users:            row.active_users,
      ide_completions_accepts: row.ide_completions_accepts,
    });
  }

  const hasData = Object.keys(byTeam).length > 0;

  res.json({
    org,
    days,
    caveat: 'Teams with fewer than 5 active Copilot seats may be omitted from GitHub\'s user-teams report (privacy threshold).',
    has_data: hasData,
    teams: Object.values(byTeam),
  });
});

// GET /api/teams/:org/:team
// Daily trend for a specific team.
router.get('/:org/:team', (req, res) => {
  const db  = getDb();
  const { org, team } = req.params;
  const days = Math.max(1, Math.min(365, parseInt(req.query.days ?? '30', 10) || 30));

  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceStr = since.toISOString().split('T')[0];

  const metrics = db.prepare(`
    SELECT * FROM derived_team_daily
    WHERE org = ? AND team_slug = ? AND day >= ?
    ORDER BY day ASC
  `).all(org, team, sinceStr);

  if (!metrics.length) {
    return res.json({ org, team, message: 'No data found. Ensure user-teams and user reports have been ingested.' });
  }

  // Members visible on the most recent day
  const latestDay = metrics[metrics.length - 1]?.day;
  const members = latestDay ? db.prepare(`
    SELECT ut.user_id, u.ide_completions_accepts, u.ide_chat_turns
    FROM usage_user_teams_daily ut
    LEFT JOIN usage_user_daily u
      ON u.day = ut.day AND u.scope_name = ut.scope_name AND u.user_id = ut.user_id
    WHERE ut.scope_name = ? AND ut.team_slug = ? AND ut.day = ?
    ORDER BY u.ide_completions_accepts DESC NULLS LAST
  `).all(org, team, latestDay) : [];

  res.json({ org, team, days, trend: metrics, members_latest_day: members });
});

export default router;
