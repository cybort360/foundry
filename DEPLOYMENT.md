# Deployment and operations

FOUNDRY v0.10.0 supports a persistent Node.js process or Vercel's native Node backend on Fluid compute. Data lives in PostgreSQL. Provider caches and request limits are per instance. The Vercel release has live CoinGecko access on the Analyst tier, synthetic examples and provider streaming disabled.

Status: deployed at https://foundry-standalone.vercel.app under octane's projects, with Neon PostgreSQL. The Fly.io instructions below describe an alternative host. See Vercel deployment for the active setup.

## Architecture

```
browser ──https──▶ edge (TLS, HTTP→HTTPS) ──▶ foundry (node server.js, :8080) ──▶ PostgreSQL
                                                     │
                                                     ├──▶ CoinGecko API (server-side key, cached)
                                                     └──▶ Solana RPC (read-only)
```

## Files

| File | Purpose |
|---|---|
| `Dockerfile` | Two stages. The build stage installs dev dependencies and builds the browser bundle minified. The runtime image has production dependencies only, runs as user `node`, and has a health check. |
| `.dockerignore` | Keeps `node_modules`, `.env`, local storage, tests and docs out of the build context. |
| `fly.toml` | Fly.io app: one always-on machine, `release_command` runs migrations, `/api/health` check, HTTPS forced. |
| `.github/workflows/ci.yml` | Typecheck, unit and Postgres tests, dependency audit, finance reference check, Playwright in 5 browser projects, image build and boot check, and a manual production deploy that verifies the public URL. |
| `ops/backup.sh`, `ops/restore.sh` | `pg_dump` backups with checksum and retention. Restore into an empty database only. |

## Configuration

Full reference: [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md). Production needs:

| Variable | Where | Notes |
|---|---|---|
| `PUBLIC_ORIGIN` | `fly.toml` | `https://<app>.fly.dev` or a custom domain. Sign-in messages, secure cookies and HSTS depend on it. |
| `DATABASE_URL` | secret | `STORAGE_DRIVER=postgres`. Production refuses the JSON store. |
| `CG_API_KEY`, `CG_PLAN`/`CG_TIER` | secret / env | Production key is server-only. Current plan settings: `CG_PLAN=pro`, `CG_TIER=analyst`. Licensing questions are tracked in [docs/LICENSING.md](docs/LICENSING.md). |
| `CG_CREDIT_BUDGET_DAILY`, `CG_CREDIT_BUDGET_MONTHLY` | secret or env | Hard caps on provider spend, shared through PostgreSQL. |
| `METRICS_TOKEN` | secret | Enables `/api/metrics`. |
| `ADMIN_WALLETS` | secret | Moderators. |
| `TRUST_PROXY=true`, `CLIENT_IP_HEADER=fly-client-ip` | `fly.toml` | Rate limits use the edge's client address. |
| `MARKETPLACE_MODE` | `fly.toml` | `off`. Mainnet is refused. |

## First deploy (Fly.io)

These steps need the operator's account; none of them have been run yet.

```bash
fly auth login
```

```bash
fly launch --no-deploy --copy-config --name <app-name> --region <region>
```

Then replace `APP_NAME` in `fly.toml` (twice).

```bash
fly postgres create --name <app-name>-db --region <region>
```

```bash
fly postgres attach <app-name>-db --app <app-name>
```

`attach` sets `DATABASE_URL`. If you use a managed Postgres elsewhere, set it with `fly secrets set DATABASE_URL=...`.

```bash
fly secrets set METRICS_TOKEN=$(openssl rand -hex 24) ADMIN_WALLETS=<address> CG_CREDIT_BUDGET_DAILY=<n> CG_CREDIT_BUDGET_MONTHLY=<n>
```

```bash
fly deploy
```

```bash
curl -fsS https://<app-name>.fly.dev/api/health
```

Expect `"status":"ok"` and `"storage":{"driver":"postgres","healthy":true}`, plus the
`Strict-Transport-Security` header on `/foundry`. The CI deploy job runs the same checks.

The same image runs on any container host with Postgres (Railway, Render, a VM).
Requirements: one always-on instance, a `/api/health` health check, migrations (`node scripts/db-migrate.ts`) before
traffic moves, TLS at the edge, and `CLIENT_IP_HEADER` set to whatever header that edge sets.

## Migrations

- Versioned SQL lives in `drizzle/`; the journal is `drizzle/meta/_journal.json`.
- `node scripts/db-migrate.ts` applies the pending migrations and is idempotent. The server also applies them at startup.
- On Fly they run as `release_command`, before machines are replaced. If a migration fails, the release stops and the old version keeps serving.
- Write migrations to be additive (new tables or columns with defaults), so the previous release still runs against the new schema. That is what makes rollback safe.
- Migration 0007 (`provider_usage`) is additive.

## Rollback

```bash
fly releases --app <app-name>
```

```bash
fly deploy --image <previous-image-ref> --app <app-name>
```

- Migrations are additive, so the previous image runs on the newer schema.
- If a migration itself must be undone, restore a backup into a new database and point `DATABASE_URL` at it (see below). Never hand-edit the live schema.
- Rolling back a *published application version* is a product feature (version history → rollback), not a deploy.

## Health, logs and metrics

- **`GET /api/health`** returns 200 with `status: ok` when the database answers, and 503 `degraded` when it does not. It also reports provider status and cache counters. The container health check and the Fly check use it.
- **`GET /api/market/health`** reports CoinGecko status per endpoint, cooldowns and credits used against the budgets.
- **Logs** are JSON lines on stdout (`fly logs`): one `request` line per request with `requestId`, method, path, status and ms; provider failures and credit-sync warnings; and `shutting down` on SIGTERM. Secrets are redacted.
- **`GET /api/metrics`** (Prometheus text, bearer `METRICS_TOKEN`) exposes:
  - HTTP request counts and latency histogram;
  - process memory and uptime;
  - storage health;
  - provider status and cooldown;
  - upstream calls, cache hits, de-duplicated requests, stale serves, failures, rate limiting and credit rejections;
  - credits used against the budget (day and month);
  - the per-minute request ceiling and cache entries.

  Counters are per process.

Suggested alerts:
- `foundry_storage_healthy == 0` for 1 minute;
- `foundry_provider_status{status="down"} == 1` for 10 minutes;
- day credits used above 80 % of budget;
- 5xx share above 2 %.

## Backups

```bash
DATABASE_URL=<url> ops/backup.sh /path/to/backups
```

- Writes a custom-format dump.
- Checks that `pg_restore` can read the dump, and writes a `.sha256` next to it.
- Keeps the newest `KEEP` dumps (default 14). Older ones move to `expired/`; delete those on your own schedule.
- Run it daily from somewhere other than the app machine, and copy the directory to separate storage.
- Fly Postgres also takes volume snapshots. They are no substitute for logical dumps kept elsewhere.

```bash
DATABASE_URL=<empty-database-url> ops/restore.sh /path/to/backups/foundry-<stamp>.dump
```

`restore.sh` verifies the checksum and refuses a non-empty target. After restoring it prints the
migration count and the creator count. Restore into a new database, check it, then switch `DATABASE_URL`.

## Runbook

| Symptom | Check | Action |
|---|---|---|
| Health 503 | `fly logs`; `foundry_storage_healthy` | Database down or unreachable: check Postgres status and connection limits; restart the app after the database recovers. |
| Apps show "Showing the last successful data…" | `/api/market/health` | CoinGecko is failing. Data is served for up to 24 h, then apps show the error. Check the key, the plan, and the provider's status page. |
| "credit budget" errors | `foundry_provider_credits_used` vs budget | Raise the budget deliberately or wait for the UTC day or month to roll over. Do not remove the caps. |
| 429s for real users | request logs by IP | Shared-NAT users can hit per-IP limits. Raise `*_RATE_PER_MINUTE` carefully. |
| Deploy stuck at release | release logs | A migration failed. Fix it forward in a new migration; the old release keeps serving. |
| Secret leaked | — | Rotate: `fly secrets set CG_API_KEY=...` (restarts machines). Revoke the old key with the provider. |

## What was verified (locally, 2026-12-11)

- A copy with dev dependencies pruned (what the runtime image contains) migrated a fresh PostgreSQL database twice: "migration 8 (8 applied)" both times. It then started with `NODE_ENV=production`:
  - health 200, `storage: postgres, healthy`;
  - HSTS, CSP and `X-Frame-Options` present, ETag served;
  - metrics served with the token;
  - JSON logs written;
  - clean `shutting down` and exit on SIGTERM.
- The backup → restore round trip brought back the data, all 8 migrations and all 6 immutability triggers. A second restore into the now non-empty database was refused. Retention moved older dumps to `expired/`.
- An incomplete production configuration fails at startup and names `PUBLIC_ORIGIN` and `DATABASE_URL`, as the CI image check expects.

**Not verified:**
- `docker build`: the Docker daemon is not running on this machine.
- `fly config validate`: needs a login.
- The GitHub Actions workflow: the project is not in a git repository.
- Any public URL: nothing is deployed.
# Vercel deployment

Vercel supports native Node.js HTTP servers on Fluid compute. `server.js` loads the same backend used locally. `vercel.json` includes the generated browser bundle, HTML shell, brand assets and database migrations in the function. `.vercelignore` excludes local credentials, storage and test artifacts. `scripts/build-vercel.ts` copies the current browser bundle into `public/` inside the cloud checkout, replacing legacy compatibility modules which Vercel would otherwise serve before the backend.

Use PostgreSQL, such as Neon through the Vercel Marketplace. Function disk storage is temporary, so the JSON driver is unsuitable. The PostgreSQL pool registers with `attachDatabasePool`, uses a five-second idle timeout and a ten-second connection timeout. Set `DATABASE_POOL_MAX=3` for the initial deployment.

Required project settings:

| Setting | Value |
|---|---|
| Node.js | 24.x |
| Build command | `NODE_ENV=production node scripts/build-vercel.ts` |
| `STORAGE_DRIVER` | `postgres` |
| `DATABASE_URL` | PostgreSQL connection URL from the connected database |
| `PUBLIC_ORIGIN` | Exact HTTPS production origin |
| `DATABASE_POOL_MAX` | `3` |
| `TRUST_PROXY` | `true` |
| `CLIENT_IP_HEADER` | `x-vercel-forwarded-for` |
| `MARKETPLACE_MODE` | `off` |
| `CG_WEBSOCKET` | `false` |

The owner requested live data on 13 December 2026. The validated key is stored as a sensitive production environment variable. `CG_TIER=analyst`, `CG_PLAN=pro` and `CG_BUDGET_PER_MINUTE=30` match the local configuration. Coin and Solana pool snapshots plus the Explorer preview passed against the public origin. Never upload the local `.env` file. Set the preview deployment's origin separately when testing wallet authentication there.

Deploy with `vercel deploy --prod --scope <verified-team>`. Verify `/api/health`, static scripts, Studio, authenticated saving and publication from the resulting HTTPS origin. Public live data requires shared upstream rate controls beyond the current per-instance limiter.

References: [Native Node servers](https://vercel.com/changelog/deploy-node-servers-with-zero-configuration), [PostgreSQL pooling](https://vercel.com/kb/guide/connection-pooling-with-functions), [Marketplace CLI](https://vercel.com/docs/cli/integration).
