# Environment variables

All variables are declared and validated in `src/server/config.ts`. Invalid values stop the server
at boot with a list of every problem. A `.env` file in the project root is read at startup, and
variables already set in the real environment take precedence.

## Server

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` or `production`. Production requires `PUBLIC_ORIGIN` and disables anonymous publishing unless you opt in. |
| `HOST` | `127.0.0.1` | Bind address. Loopback by default. Use `0.0.0.0` only behind a proxy or firewall. |
| `PORT` | `3001` | `0` picks a free port (used by tests). |
| `PUBLIC_ORIGIN` | unset | For example `https://foundry.example.com`. Used in sign-in messages and the `Origin` check, and it turns on `Secure` cookies when https. **Required in production.** |
| `TRUST_PROXY` | `false` | Behind a proxy you control: take the client address from `CLIENT_IP_HEADER`, else the **rightmost** `X-Forwarded-For` hop (the one your proxy appended). Never the leftmost, which the client can forge. |
| `CLIENT_IP_HEADER` | — | With `TRUST_PROXY`, a header your edge sets to the client address, e.g. `fly-client-ip` or `cf-connecting-ip`. |
| `METRICS_TOKEN` | — | At least 24 characters. Enables `GET /api/metrics` (Prometheus text) behind `Authorization: Bearer <token>`. Unset: the endpoint returns 404. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` or `silent`. JSON lines on stdout, secrets redacted. |

## CoinGecko

| Variable | Default | Notes |
|---|---|---|
| `CG_API_KEY` | empty | Server-side only, never sent to the browser. Without it, live mode returns `502` and demo fixtures still work. |
| `CG_PLAN` | `pro` | `pro` (pro-api host, `x-cg-pro-api-key`) or `demo` (public host, `x-cg-demo-api-key`). |
| `CG_TIER` | from `CG_PLAN` (`demo` → `demo`, `pro` → `basic`) | `demo`, `basic`, `analyst`, `lite`, `pro` or `enterprise`. Decides the host, which endpoints are offered and the history windows. When set, it overrides `CG_PLAN`. Set it to your real plan: a wrong tier gives `403 plan_required` locally or a rejected key upstream. |
| `CG_CREDIT_BUDGET_DAILY` | unlimited | Optional cap on credits per UTC day (1 per successful call, 0.1 per WebSocket message). Above it the API returns `503 provider_credits_exhausted`. In memory per process. |
| `CG_CREDIT_BUDGET_MONTHLY` | unlimited | Same, per UTC calendar month. |
| `CG_WEBSOCKET` | `false` | Enables the CGSimplePrice WebSocket stream. Needs Basic or above. Beta upstream; not verified against the real service. |
| `CG_CACHE_MAX_BYTES` | `33554432` (32 MiB) | Byte bound on the shared provider cache, 1 MiB to 1 GiB. |
| `CG_CACHE_TTL_MS` | `60000` | Lifetime of the v0.2 snapshot cache, 1 s to 1 h. Market datasets use per-endpoint TTLs, capped at 24 h. |
| `CG_CACHE_MAX_ENTRIES` | `500` | Entry bound on the shared provider cache (it now also holds per-item batch entries). |
| `CG_BUDGET_PER_MINUTE` | `30` | Upstream attempts allowed per minute, failures included (cache hits are free). Above this the API returns `503 provider_budget_exhausted`. |
| `CG_TIMEOUT_MS` | `8000` | Per-request timeout. |

## Solana

| Variable | Default | Notes |
|---|---|---|
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Mainnet endpoint for the read-only Solana data sources (`solana.*` catalog entries, inspector). Its genesis hash must be mainnet's or requests fail with `wrong_network`. Only allowlisted read methods are ever called. |
| `SOLANA_DEVNET_RPC_URL` | `https://api.devnet.solana.com` | Devnet endpoint used to read attestation and payment transactions (genesis-checked). The server never sends transactions; wallets do. |
| `SOLANA_ATTESTATIONS` | `devnet` | `devnet` lets owners record publication provenance as a memo on devnet; `off` hides it. There is no mainnet option. |
| `PLATFORM_TREASURY_WALLET` | — | Required when `MARKETPLACE_MODE=devnet`: the devnet address that receives the platform fee share. |

Wallet sign-in (SIWS) does not use RPC: signatures are verified locally with ed25519.

## Storage

| Variable | Default | Notes |
|---|---|---|
| `STORAGE_DRIVER` | `json` | `json` (single process, v0.2 file layout) or `postgres`. Production refuses `json` unless `ALLOW_JSON_STORAGE=true`. |
| `ALLOW_JSON_STORAGE` | `false` | Allows the JSON store in production, for a single-machine trial with a persistent volume only. |
| `STORAGE_DIR` | `.storage` | JSON driver directory, relative to the project root. |
| `DATABASE_URL` | unset | `postgres://…`. Required when `STORAGE_DRIVER=postgres`. Also read by `db:migrate` and `db:import-json`. |
| `DATABASE_POOL_MAX` | `10` | Connection pool size. |
| `DATABASE_SSL` | `false` | Enable TLS to the database. |
| `MAX_PUBLICATIONS` | `1000` | Storage cap. Publishing beyond it returns `507`. |

## Auth and limits

| Variable | Default | Notes |
|---|---|---|
| `ALLOW_ANONYMOUS_PUBLISH` | `false` | Publishing requires a creator account. `true` re-enables the v0.2 anonymous `POST /api/publications` endpoint (local compatibility testing only). |
| `SESSION_TTL_HOURS` | `168` | Session lifetime, 1 h to 90 days. |
| `ADMIN_WALLETS` | empty | Comma-separated base58 wallet addresses that may moderate any publication. |
| `PUBLISH_RATE_PER_MINUTE` | `20` | Per client IP (in-memory, per process). |
| `AUTH_RATE_PER_MINUTE` | `30` | Per client IP for challenge and verify. |
| `MARKET_RATE_PER_MINUTE` | `120` | Per client IP for live and historical `/api/market/*` requests. Fixture requests are not limited. |
| `SOCIAL_RATE_PER_MINUTE` | `30` | Per account (or IP) for ecosystem writes: projects, remixes, favourites, reviews, comments, reports, collections, listings. |
| `USAGE_RATE_PER_MINUTE` | `120` | Per client IP for recorded view/run events. |
| `MARKETPLACE_MODE` | `off` | `off`, `devnet-demo` or `devnet`. `devnet-demo`: simulated records only, no funds move. `devnet`: real **devnet** SOL transfers signed by the buyer's wallet and verified server-side before an entitlement is granted (needs `PLATFORM_TREASURY_WALLET`). `mainnet` is rejected at startup until security and legal review is complete. |

## Test only

| Variable | Notes |
|---|---|
| `TEST_DATABASE_URL` | When set, `npm test` also runs the Postgres store contract, the immutability trigger test and the import test. **The database is wiped** for each test, so never point it at real data. |
| `FOUNDRY_ROOT` | Lets `tests/regression/http-contract.test.ts` start a different checkout (used to check the contract against the original v0.2). |
