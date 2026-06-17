# Copilot Observability

An MVP app that tracks GitHub Copilot adoption at **enterprise**, **organization**, **team**, and **user** levels. It ingests data from the GitHub Copilot Usage Metrics API, stores it in a local SQLite database, and exposes a lightweight dashboard.

---

## Architecture

```
copilot-observability/
├── db/
│   ├── schema.sql         # SQLite schema (idempotent, IF NOT EXISTS)
│   └── client.mjs         # Singleton DB client; auto-applies schema on startup
├── lib/
│   ├── github-client.mjs  # GitHub API wrapper (auth, pagination, rate-limit backoff)
│   ├── parse-ndjson.mjs   # NDJSON download + parse + record normalisation
│   └── derive-teams.mjs   # Team metric derivation via SQL join
├── ingest/
│   ├── usage-metrics.mjs  # Enterprise/org/user/user-teams ingestion jobs
│   ├── seats.mjs          # Seat billing + assignment ingestion
│   └── run-daily.mjs      # Orchestrator — run this daily
├── server/
│   ├── index.mjs          # Express server
│   ├── routes/
│   │   ├── enterprise.mjs # GET /api/enterprise
│   │   ├── orgs.mjs       # GET /api/orgs, /api/orgs/:org
│   │   ├── teams.mjs      # GET /api/teams/:org[/:team]
│   │   └── users.mjs      # GET /api/users/:org[/:username]
│   └── public/            # Vanilla JS SPA (no bundler)
│       ├── index.html
│       ├── style.css
│       └── app.js
└── tests/
    ├── parse-ndjson.test.mjs
    └── derive-teams.test.mjs
```

### Data flow

```
GitHub API
  ├─ /enterprises/{ent}/copilot/metrics         ──► usage_enterprise_daily
  ├─ /enterprises/{ent}/copilot/usage/reports   ──► (NDJSON) → same table
  ├─ /orgs/{org}/copilot/metrics                ──► usage_enterprise_daily (scope_type='org')
  ├─ /orgs/{org}/copilot/usage/reports          ──► usage_user_daily + usage_user_teams_daily
  └─ /orgs/{org}/copilot/billing[/seats]        ──► seat_billing_snapshots + seat_assignments

  derive-teams job: usage_user_teams_daily ⋈ usage_user_daily  ──► derived_team_daily
```

---

## Prerequisites

- Node.js ≥ 20.19 or ≥ 22.12
- A GitHub PAT with the following scopes:
  - `read:enterprise` (for enterprise-level endpoints)
  - `read:org` (for org-level endpoints)
  - `copilot` (for Copilot billing/seats)

---

## Setup

```bash
cd copilot-observability

# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env — set GITHUB_TOKEN, GITHUB_ENTERPRISE, GITHUB_ORGS at minimum
```

### `.env` reference

| Variable           | Required | Description |
|--------------------|----------|-------------|
| `GITHUB_TOKEN`     | ✅       | PAT with `read:enterprise`, `read:org`, `copilot` scopes |
| `GITHUB_ENTERPRISE`| for ent. | Enterprise slug (from `github.com/enterprises/<slug>`) |
| `GITHUB_ORGS`      | for orgs | Comma-separated org logins |
| `GITHUB_API_URL`   | optional | Override for GHES instances (default: `https://api.github.com`) |
| `GITHUB_API_VERSION` | optional | API version header (default: `2022-11-28`) |
| `DB_PATH`          | optional | Path to SQLite file (default: `./copilot.db`) |
| `PORT`             | optional | Dashboard port (default: `3000`) |

---

## Running ingestion

```bash
# Run all jobs (enterprise + all configured orgs)
node ingest/run-daily.mjs

# Enterprise metrics only
node ingest/run-daily.mjs --enterprise-only

# Override orgs for this run
node ingest/run-daily.mjs --orgs my-org-1,my-org-2

# Backfill from a specific date
node ingest/run-daily.mjs --since 2024-01-01
```

Ingestion is **idempotent** — it is safe to re-run. Each `(day, scope_type, scope_name)` triple
is protected by a `UNIQUE` constraint; duplicate records are silently ignored via `INSERT OR IGNORE`.

### Report-links vs direct API

The ingestion layer automatically tries the **report-links** API first
(`/enterprises/{ent}/copilot/usage/reports?report_type=enterprise-1-day`). This API returns
signed NDJSON download URLs that are parsed on-the-fly. If the endpoint returns 404 (not yet
available for your plan), the code falls back to the direct `/copilot/metrics` JSON endpoint.

---

## Running the dashboard

```bash
node server/index.mjs
# Open http://localhost:3000
```

### API endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /api/health` | Record counts + configuration summary |
| `GET /api/enterprise?days=30` | Enterprise summary + trend |
| `GET /api/orgs` | All orgs with latest seat snapshot |
| `GET /api/orgs/:org?days=30` | Org detail: seats + stale users + trend |
| `GET /api/teams/:org?days=7` | All teams with derived metrics |
| `GET /api/teams/:org/:team?days=30` | Team detail + member list |
| `GET /api/users/:org?limit=100&filter=inactive` | User list with seat status |
| `GET /api/users/:org/:username?days=30` | User profile: seat + usage history |

---

## Running tests

```bash
npm test          # Run once
npm run test:watch  # Watch mode
```

35 tests cover NDJSON parsing, record normalisation, and team metric derivation.

---

## Known gaps / next steps

| Gap | Notes |
|-----|-------|
| **Report-links availability** | The `/usage/reports` NDJSON endpoint may not be enabled for all enterprise plans. The fallback to direct `/metrics` is aggregate-only; per-user data requires the report-links path. |
| **Teams < 5 seats** | GitHub omits teams with fewer than 5 active Copilot seats from the `user-teams-1-day` report (privacy threshold). These teams will show zero members in the derived table. The UI displays a caveat. |
| **Billing spend/budget** | Cost/spend data is not yet available in the public Copilot API. Seat counts and utilization rates are proxies. |
| **Scheduled ingestion** | `run-daily.mjs` is a one-shot script. Wire it to a cron job, GitHub Actions scheduled workflow, or similar for continuous ingestion. |
| **Authentication for dashboard** | The Express server has no auth layer. Add reverse-proxy auth or a session/token check before exposing externally. |
| **GHES support** | Set `GITHUB_API_URL` to your GHES base URL. Endpoint availability may differ by GHES version. |
