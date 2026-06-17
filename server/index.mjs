/**
 * server/index.mjs
 * Express server entry point.
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Load .env if present
const envPath = resolve(__dirname, '..', '.env');
if (existsSync(envPath)) {
  const lines = readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...rest] = trimmed.split('=');
    if (key && rest.length) {
      process.env[key.trim()] ??= rest.join('=').trim().replace(/^["']|["']$/g, '');
    }
  }
}

import express from 'express';
import rateLimit from 'express-rate-limit';
import { getDb } from '../db/client.mjs';
import enterpriseRouter from './routes/enterprise.mjs';
import orgsRouter from './routes/orgs.mjs';
import teamsRouter from './routes/teams.mjs';
import usersRouter from './routes/users.mjs';

const app  = express();
const PORT = parseInt(process.env.PORT ?? '3000', 10);
const requestLimiter = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
});

// Initialise DB on startup
getDb();

app.use(requestLimiter);

// Static files
app.use(express.static(resolve(__dirname, 'public')));

// JSON API
app.use('/api/enterprise', enterpriseRouter);
app.use('/api/orgs',       orgsRouter);
app.use('/api/teams',      teamsRouter);
app.use('/api/users',      usersRouter);

// Health check
app.get('/api/health', (req, res) => {
  const db = getDb();
  const counts = {
    enterprise_daily: db.prepare('SELECT COUNT(*) AS c FROM usage_enterprise_daily').get()?.c ?? 0,
    user_daily:       db.prepare('SELECT COUNT(*) AS c FROM usage_user_daily').get()?.c ?? 0,
    user_teams_daily: db.prepare('SELECT COUNT(*) AS c FROM usage_user_teams_daily').get()?.c ?? 0,
    seat_snapshots:   db.prepare('SELECT COUNT(*) AS c FROM seat_billing_snapshots').get()?.c ?? 0,
    seat_assignments: db.prepare('SELECT COUNT(*) AS c FROM seat_assignments').get()?.c ?? 0,
    derived_teams:    db.prepare('SELECT COUNT(*) AS c FROM derived_team_daily').get()?.c ?? 0,
  };
  res.json({
    status: 'ok',
    enterprise: process.env.GITHUB_ENTERPRISE ?? null,
    orgs: (process.env.GITHUB_ORGS ?? '').split(',').filter(Boolean),
    record_counts: counts,
  });
});

// Catch-all → SPA
app.get('*', (req, res) => {
  res.sendFile(resolve(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Copilot Observability dashboard running at http://localhost:${PORT}`);
  console.log(`Enterprise : ${process.env.GITHUB_ENTERPRISE ?? '(not set)'}`);
  console.log(`Orgs       : ${process.env.GITHUB_ORGS ?? '(not set)'}`);
});
