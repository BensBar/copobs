#!/usr/bin/env node
/**
 * ingest/run-daily.mjs
 * Daily ingestion orchestrator. Run with: node ingest/run-daily.mjs
 *
 * Reads GITHUB_ENTERPRISE, GITHUB_ORGS, and GITHUB_TOKEN from the environment
 * (or .env file), then runs all configured ingestion jobs in sequence.
 *
 * Designed to be safe to re-run (idempotent via DB UNIQUE constraints).
 *
 * Usage:
 *   node ingest/run-daily.mjs
 *   node ingest/run-daily.mjs --enterprise-only
 *   node ingest/run-daily.mjs --orgs my-org-1,my-org-2
 *   node ingest/run-daily.mjs --since 2024-01-01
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

import { getDb } from '../db/client.mjs';
import { createGitHubClient } from '../lib/github-client.mjs';
import { getToken } from '../lib/oauth.mjs';
import {
  ingestEnterpriseMetrics,
  ingestOrgMetrics,
  ingestEnterpriseUserMetrics,
  ingestOrgUserMetrics,
  ingestOrgUserTeams,
} from './usage-metrics.mjs';
import { ingestOrgSeats } from './seats.mjs';
import { deriveTeamMetrics } from '../lib/derive-teams.mjs';

// ─── CLI arg parsing ─────────────────────────────────────────────────────────

const args = process.argv.slice(2);

function getFlag(name) {
  const idx = args.indexOf(name);
  if (idx !== -1) {
    const next = args[idx + 1];
    // Only use the next arg as the value if it exists and doesn't look like a flag itself
    return (next && !next.startsWith('--')) ? next : null;
  }
  return null;
}

const enterpriseOnly  = args.includes('--enterprise-only');
const sinceOverride   = getFlag('--since');
const orgsOverride    = getFlag('--orgs');

// ─── Config ──────────────────────────────────────────────────────────────────

const enterprise = process.env.GITHUB_ENTERPRISE;
const orgs       = (orgsOverride || process.env.GITHUB_ORGS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const opts = sinceOverride ? { since: sinceOverride } : {};

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  // Get token via OAuth Device Flow (or cached token / GITHUB_TOKEN env)
  const token  = await getToken();
  const db     = getDb();
  const client = createGitHubClient({ token });

  console.log('╔═══════════════════════════════════════════════╗');
  console.log('║   Copilot Observability — Daily Ingest Job    ║');
  console.log('╚═══════════════════════════════════════════════╝');
  console.log(`Enterprise : ${enterprise ?? '(not set)'}`);
  console.log(`Orgs       : ${orgs.length ? orgs.join(', ') : '(not set)'}`);
  console.log(`Since      : ${opts.since ?? '(all available)'}`);
  console.log('');

  // 1. Enterprise-level metrics
  if (enterprise) {
    console.log(`▶ Ingesting enterprise metrics for "${enterprise}" …`);
    const r = await ingestEnterpriseMetrics(db, client, enterprise, opts);
    console.log(`  ↳ enterprise-1-day: inserted=${r.inserted}, skipped=${r.skipped}`);

    console.log(`▶ Ingesting enterprise user metrics for "${enterprise}" …`);
    const ru = await ingestEnterpriseUserMetrics(db, client, enterprise, opts);
    console.log(`  ↳ users-1-day: inserted=${ru.inserted}, skipped=${ru.skipped}`);
  } else {
    console.warn('⚠  GITHUB_ENTERPRISE not set — skipping enterprise ingestion.');
  }

  if (enterpriseOnly) {
    console.log('\nDone (enterprise-only mode).');
    process.exit(0);
  }

  // 2. Per-org metrics
  for (const org of orgs) {
    console.log(`\n▶ Ingesting org metrics for "${org}" …`);
    const ro = await ingestOrgMetrics(db, client, org, opts);
    console.log(`  ↳ org-1-day: inserted=${ro.inserted}, skipped=${ro.skipped}`);

    console.log(`▶ Ingesting org user metrics for "${org}" …`);
    const ruo = await ingestOrgUserMetrics(db, client, org, opts);
    console.log(`  ↳ users-1-day: inserted=${ruo.inserted}, skipped=${ruo.skipped}`);

    console.log(`▶ Ingesting user-teams for "${org}" …`);
    const rut = await ingestOrgUserTeams(db, client, org, opts);
    console.log(`  ↳ user-teams-1-day: inserted=${rut.inserted}, skipped=${rut.skipped}`);

    console.log(`▶ Ingesting seat data for "${org}" …`);
    const rs = await ingestOrgSeats(db, client, org);
    console.log(`  ↳ seats: snapshot=${rs.snapshotId}, count=${rs.seatCount}`);
  }

  // 3. Derive team metrics from the joined data
  if (orgs.length) {
    console.log('\n▶ Deriving team metrics …');
    for (const org of orgs) {
      const dr = deriveTeamMetrics(db, { org });
      console.log(`  ↳ ${org}: ${dr.total} team-day rows processed`);
    }
  }

  console.log('\n✓ Daily ingest complete.');
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
