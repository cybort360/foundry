# FOUNDRY architecture (v0.8)

FOUNDRY is a no-code builder and publisher for market-data applications. A creator assembles a
**declarative spec** (sources → transforms → views), previews it against demo fixtures or live
CoinGecko data, and publishes an **immutable, content-hashed version** that others can run and
remix with attribution. It has no runtime dependency on any other product.

## Layering

```
              ┌──────────────────────────── web/ (browser, bundled by esbuild) ──────────────────────────┐
              │ main.ts routes · builder.ts inspector · graph-view.ts · runtime.ts · wallet.ts · api.ts │
              └───────────────▲──────────────────────────────────────────────────────▲─────────────────┘
                              │ imports (isomorphic)                                  │ JSON over HTTP
┌─────────────────────── src/core/ (no I/O, no Node APIs) ───────────────┐   ┌──── src/server/ ──────────────────────────┐
│ spec/      Zod (mini) schemas v1 + v2, upgradeV1, diff, canonical JSON │   │ http/      router, body limits, headers    │
│ expr/      lexer · Pratt parser · type checker · evaluator             │   │ app.ts     routes → services               │
│ graph/     compile: topo sort, cycles, schema inference, diagnostics   │◄──┤ services/  publications (publish, lineage…) │
│ runtime/   execute (pure RunResult) │ render-html (string renderer)    │   │ auth/      SIWS-style wallet sign-in, policy│
│ sdk/       v0.3 snapshot SDK (immutable, chainable)                    │   │ providers/ legacy gateway (over ingestion)  │
│ market/    typed values · transforms · Market Object schema/resolve    │
│ app/       v0.5 runtime: spec v3 · node/component registries · compile │
│            · incremental session · render · inspector · migrate        │   │ market/    catalog · ingestion · stream ·   │
│                                                                        │   │            plans · service (modes, gating) │
│ engine.ts  v0.2 filter/calc semantics (frozen)                         │   │ persistence/ Store: json | postgres        │
└────────────────────────────────────────────────────────────────────────┘   │ config.ts · errors.ts · logger.ts          │
                                                                             └────────────────────────────────────────────┘
```

Rules that keep the layers honest:

- `src/core` performs no I/O and imports nothing from `src/server` or `web`. The same code
  validates a spec in the browser and on the server, so the preview and the published app cannot disagree.
- **Execution is separate from rendering.** `runtime/execute.ts` turns `(spec, snapshot, inputs)`
  into a plain `RunResult` (numbers, rows, view models). `runtime/render-html.ts` turns that
  into HTML. Tests can check results without parsing HTML, and another renderer (React, PDF,
  an API) could reuse `execute` unchanged.
- **Providers are separate from execution.** The runtime receives a `Snapshot`
  (`rows`, `asOf`, `cached`, `ageMs`, `rejectedRows`). It never knows whether the rows came from
  CoinGecko, fixtures or the database.
- **Persistence is separate from services.** Services depend on the `Store` interface
  (`persistence/types.ts`). Both drivers pass one shared contract test suite.

## Application runtime (v0.5)

Every app, including the originals, runs on one declarative runtime in `src/core/app/`. It is documented in full in
[docs/RUNTIME.md](docs/RUNTIME.md). In short:

- **Spec v3** (`app/spec.ts`) has metadata, sources, Market Objects, inputs, internal state, a graph, named conditions, a
  component tree, events, layout, refresh policy, permissions and limits.
- **Registries.** `app/nodes.ts` holds 47 node types with typed ports and parameters. `app/components.ts` holds 20 components.
  The compiler, the executor, the studio's forms and the API all read these registries. Adding a node type is one registry entry.
- **Compiler** (`app/compile.ts`): type and unit checking, cycles, depth and complexity limits, permissions, UI bindings,
  and a deterministic Kahn order. Publishing requires zero errors.
- **Session** (`app/session.ts`): incremental passes, generation-guarded async loads, explicit node states, atomic events,
  and run-time limits.
- **Host** (`web/app-host.ts`) patches only the components a pass affected. The builder (`web/builder.ts`) and the player
  (`web/main.ts`) both mount it.
- v1/v2 specs are upgraded to v3 when read (`app/migrate.ts`). The v0.2/v0.3 code paths (`core/graph`, `core/runtime`)
  remain only as the reference the migration tests compare against, and to report diagnostics in v1/v2 terms on publish.

## Market intelligence layer (v0.4)

Full reference: [docs/MARKET_DATA.md](docs/MARKET_DATA.md).

- `src/core/market/`:
  - `values.ts`: typed scalars, series, OHLCV and datasets.
  - `transforms.ts`: pure financial math; every formula is documented in code and in MARKET_DATA.md.
  - `object.ts`: the Market Object definition schema, resolution, freshness, attribution and the methodology text.
  - The core is isomorphic, so the Explorer and the server resolve objects identically.
- `src/server/market/catalog.ts`: the only place that knows CoinGecko paths. Each of the 19
  entries declares its docs URL, plan requirement, mode, bounded parameters, schema, TTL,
  normalizer and a fixture in the real wire format.
- `src/server/market/ingestion.ts`: the only code that talks to CoinGecko over HTTP. It handles
  the cache, de-duplication, batching, budgets, backoff, stale fallback and health. The v0.2
  `/api/market` gateway now runs on it, so every upstream call shares one budget.
- `src/server/market/service.ts`: mode rules (live, historical or fixture; never silent
  substitution), plan gating and Market Object resolution with benchmarks and components.
- Routes:
  - `GET /api/market/catalog`
  - `GET /api/market/health`
  - `GET /api/market/datasets/:id`
  - `POST /api/market/objects/resolve`
  - `GET|POST|DELETE /api/market/objects[/:id]`
- `web/explorer.ts` (`/foundry/explorer`, lazy-loaded chunk). `web/provenance.ts` renders
  attribution and the data-sources panel in every published app.

## Data flow

1. **Ingestion**: `providers/gateway.ts` fetches `/coins/markets` and
   `/onchain/networks/solana/trending_pools` through the shared ingestor (`market/ingestion.ts`).
   The ingestor adds a bounded LRU cache, in-flight de-duplication, budgets, exponential backoff
   that honours `Retry-After`, and a timeout. With no key it returns a structured 502. It never
   substitutes demo data.
2. **Normalization**: `providers/coingecko/normalize.ts` validates every upstream row with Zod.
   Rows that do not validate are counted in `rejectedRows`, not silently coerced. Missing numbers stay `null`.
3. **Spec validation**: `core/spec`. v1 is the frozen v0.2 format. v2 is a typed graph.
   `validateSpec` dispatches on `version`. Error messages for v1 are byte-identical to v0.2.
4. **Compilation**: `core/graph/compile.ts` builds a plan: it checks node references, runs Kahn's
   topological sort with cycle detection (including `@scalar` references inside formulas),
   infers each node's output schema, type-checks every expression against it, and returns
   path-addressed diagnostics (`nodes[3].expr`) that the builder shows next to the field.
5. **Execution**: `core/runtime/execute.ts` walks the plan once, in order. Node kinds:
   `source`, `filter`, `derive`, `sort`, `limit`, `union`, `aggregate`, `scalar`. Views:
   `metric`, `chart`, `scatter`, `table`, `text`, each with an optional `when` condition.
6. **Rendering**: `render-html.ts` (string output, everything escaped) is used by the browser
   runtime and the golden tests. Charts are SVG with no dependencies.

### Expression language

A small, total, allowlisted language. It is not JavaScript and never `eval`s anything.

- Syntax: arithmetic, comparisons (non-chaining), `and/or/not`, `if(c, a, b)`, field names,
  `$input`, `@scalarNode`, and number/string/boolean literals.
- Functions come from `expr/functions.ts` only (`abs`, `floor`, `ceil`, `sqrt`, `ln`, `round`, `pow`, `min`, `max`, `clamp`, `ratio`, `coalesce`, `if`, `contains`, `lower`, `upper`).
- Limits: 500 characters, nesting depth 32, 200 AST nodes. The parser enforces them before anything else runs.
- Semantics: SQL-like nulls. Arithmetic with `null` gives `null`, comparisons with `null` give
  "unknown", and `and/or` use three-valued logic. Filters keep a row only when the result is `true`.
  This keeps the v0.2 rule that missing values are unavailable, never zero.
- `check.ts` type-checks statically, so a publish can never contain a formula that fails at runtime because of types.

### Spec versions and compatibility

- v1 and v2 specs (every v0.2/v0.3 publication) are still accepted and stored as-is. Since v0.5 the browser runs them
  through `upgradeToV3` on the v3 runtime. `tests/app/migrate.test.ts` checks that metrics, chart bars, table rows and match
  counts equal the legacy engine's for every golden spec, template and legacy publication in all three demo scenarios.
- The golden suite (`tests/regression/golden.test.ts`, built from the original v0.2 code by `scripts/make-golden.js`) still
  proves the legacy engine's HTML is byte-identical for 21 cases and that 7 rejection messages are unchanged. The
  **browser** no longer renders v0.2 markup byte for byte (the schema renderer replaced the fixed widgets). The Playwright
  regression now compares the numbers inside the golden HTML instead.
- Content hash: `sha256:` plus the hex SHA-256 of canonical JSON (sorted keys). Version diffs (`spec/diff.ts`) match nodes and views by id.

## Publishing, lineage and the marketplace

- A publication is `{id, createdAt, parent, spec}` (the v0.2 projection) plus additive fields:
  `specVersion`, `contentHash`, `title`, `author`, `creator`, `status`, `attestation`, `sources`.
  v0.2 clients see the same shape they always did.
- Immutability is enforced twice. The service never updates a spec, and in PostgreSQL the
  trigger `publications_immutable` (migration 0001) rejects `DELETE` and any change to immutable columns. An attestation can be set once.
- Remix stores `parent`. `/lineage` walks ancestors and descendants, and `/diff?against=` compares any two versions.
- Moderation changes only `status` (`listed`/`unlisted`/`removed`) and writes a `moderation_events` row.
  Removed publications return 404 to the public but stay in lineage, so attribution chains are preserved.
- Marketplace: search, source filter, sort by `new` or `remixed`, and creator pages.

### Creator ecosystem (v0.7)

- **Records and URLs.**
  - Applications sit on top of the immutable `publications` records. Each numbered `application_versions` row points to exactly one publication.
  - `/foundry/a/SLUG` follows the latest version; `/foundry/a/SLUG/v/N` and `/foundry/p/ID` are fixed.
- **Services.** The ecosystem services (`src/server/services/ecosystem/`) are written against a small table repository (`persistence/repo.ts`). It has two implementations: the JSON file driver and drizzle/PostgreSQL. Both enforce unique keys and the append-only tables.
- **Authorization** lives in the services:
  - Project access is decided by workspace membership: outsiders get 404 and viewers cannot write.
  - Publish, rollback, unpublish and delete are owner-only.
  - Moderation is admin-only.
- **Rankings** are computed from `usage_events`, `favourites`, `reviews` and `remixes` at request time. See [docs/ECOSYSTEM.md](docs/ECOSYSTEM.md).

## Auth and authorization

- **Sign in with Solana** (v0.8): wallets are discovered through the Wallet Standard. `POST /api/auth/challenge`
  issues a single-use SIWS message (domain, URI, `Chain ID: mainnet`, nonce, 5-minute expiry). The wallet signs
  it with `solana:signIn` or `solana:signMessage`; FOUNDRY never asks for a transaction to sign in.
  `POST /api/auth/verify` consumes the nonce atomically (`DELETE … RETURNING`) **before** any check, verifies the
  ed25519 signature with Node's `crypto`, and checks a wallet-returned message field by field. Linking a second
  wallet uses an account-bound `link` challenge signed by the new wallet; database triggers keep a wallet on one account.
- Sessions: 32 random bytes in an `HttpOnly; SameSite=Lax` cookie (`Secure` when the origin is https).
  The server stores only its SHA-256.
- `auth/policy.ts` `can(actor, action, resource)` is the single authorization point: drafts are owner-only,
  status changes are owner or admin, moderation history is admin-only.
- Every non-GET `/api` request must have a matching `Origin` (CSRF defence). Rate limits apply to publish and auth.
- Anonymous publishing (v0.2 behaviour) stays on in development and is **off by default in production**.

### Solana integrations: what is and isn't on-chain

See [docs/SOLANA.md](docs/SOLANA.md). In summary:

- **Data (mainnet, read-only):** `src/server/market/solana-catalog.ts` adds five catalog entries backed by an
  allowlisted, genesis-checked JSON-RPC client (`src/server/providers/solana-rpc.ts`). They flow through Market
  Objects, the Explorer and builder nodes like any other source.
- **Provenance (devnet):** an optional memo transaction (SPL Memo v2, pinned) carrying the publication id, the
  canonical SHA-256 of the spec, the version and the creator wallet. The server builds it unsigned with Kit, the wallet
  signs and sends it, and the server re-reads it before recording. `scripts/verify-attestation.ts` checks it
  without FOUNDRY. Off-chain signed statements from v0.6 still exist.
- **Payments (devnet):** intents → preview → wallet-sent System transfers + memo → server verification →
  entitlement, with idempotency and reconciliation (`src/server/services/solana.ts`). Mainnet is rejected by config.
- The server holds no keys and never sends transactions. Creator applications cannot create transactions.

## Persistence

Selected by `STORAGE_DRIVER`:

- `json` (default): `.storage/publications.json` keeps the exact v0.2 array layout. Accounts, sessions and drafts
  go in `accounts.json`. Writes are serialized and atomic (temp file + rename). This driver is single-process only.
- `postgres`: Drizzle ORM over `pg`. Migrations are SQL files in `/drizzle`, applied at boot and by `npm run db:migrate`.
  See [docs/DATABASE.md](docs/DATABASE.md).
- `npm run db:import-json` moves a JSON store into Postgres. It supports dry runs, is idempotent (existing ids are skipped),
  orders parents first so foreign keys hold, preserves ids, timestamps and lineage, and reports any problems.

## Cross-cutting concerns

- `config.ts`: every environment variable is declared once in a Zod schema. Invalid config fails at boot with a list of problems.
  See [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md).
- `errors.ts`: `AppError(status, code, message)`. Every API error is `{error, code, details?, requestId}`.
  Unexpected errors are logged with a stack and shown as a generic 500.
- `logger.ts`: JSON lines, with redaction of keys, cookies and authorization headers. Each request gets an `X-Request-Id`.
- Security headers: the v0.2 CSP (no inline script), plus `frame-ancestors 'none'`, `nosniff` and a strict referrer policy.

## Technology decisions (ADR summary)

| Choice | Decision | Why |
|---|---|---|
| Language | **TypeScript 7 strict** (`noUncheckedIndexedAccess`, `erasableSyntaxOnly`) | Type safety across core, server and web. Erasable syntax lets Node ≥ 22.18 run `.ts` directly, so the server has no build step. |
| Validation | **Zod 4**: `zod/mini` in `src/core`, classic `zod` on the server | Classic Zod added about 450 KB minified to the browser bundle. `zod/mini` keeps all client JS around 100 KB. |
| DB | **PostgreSQL + Drizzle ORM + drizzle-kit** | Typed schema, plain-SQL migrations that can be reviewed, and room for custom SQL (the immutability trigger). |
| Bundler | **esbuild** with ESM splitting | One fast dependency. Entry URLs match the v0.2 module paths. |
| Browser tests | **Playwright** | Real Chromium, with an injected ed25519 wallet for the sign-in flow. |
| Next.js / React | **Deferred** | The v0.2 UI is server-agnostic vanilla modules with a strict CSP. A framework migration would rewrite every route without fixing any current defect. The core/runtime split means a React shell can be added later without touching execution. |
| React Flow | **Deferred**, replaced by `graph-view.ts` (SVG and keyboard navigation) | Specs are small DAGs (fewer than 50 nodes). A layered layout plus inspector editing covers it without about 150 KB of dependency. |
| ECharts | **Deferred**, replaced by SVG bar and scatter views | Same reasoning, and SVG output is deterministic, so golden tests stay byte-exact. |

## Known architectural limits

- Rate limiter and gateway cache are in-memory per process. Horizontal scaling needs a shared store (Redis or Postgres).
- The JSON driver is single-node. Use Postgres for anything shared.
- There is no history API from CoinGecko in use yet, so there are no temporal series. Specs operate on the latest snapshot only.
