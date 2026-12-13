# Build status: v0.10.0 (2026-12-11)

## v0.10: Production hardening

Developer preview deployed at [Foundry](https://foundry-standalone.vercel.app/foundry) on Vercel under octane's projects, with Neon PostgreSQL. Hosted creator and live-data checks passed on 13 December 2026. Live CoinGecko data is enabled on the Analyst tier. Landing examples use labelled synthetic data. Provider licensing review and end-user terms are tracked separately.

Details: [SECURITY.md](SECURITY.md), [TEST_REPORT.md](TEST_REPORT.md), [DEPLOYMENT.md](DEPLOYMENT.md), [docs/LICENSING.md](docs/LICENSING.md).

### Results

- tsc clean.
- `npm test`: 244 pass, 4 skipped (JSON store); 256/256 on PostgreSQL.
- Playwright: 98 pass, 1 skipped, across Chromium, Firefox, WebKit, Pixel 7 and iPhone 14.
- `npm audit --omit=dev`: 0.

### Fixed

- Rate limits could be bypassed with a forged `X-Forwarded-For`. The client IP now comes from a trusted header or the rightmost hop.
- HSTS was missing.
- Spec lists were uncapped while parsing.
- The CoinGecko credit budget reset on every restart and was per instance. It is now persisted in PostgreSQL (migration 0007).
- Duplicate upstream calls when requests overlapped an in-flight batch.
- "Powered by CoinGecko" appeared on Solana-only apps.
- The attribution font was under 10 pt.
- A history shorter than the requested window was not labelled.
- Production accepted the JSON file store.
- Two spread inputs in different currencies were not rejected.
- Firefox: the handle `pattern` was invalid.

### Added

- `/api/metrics` (Prometheus, token-protected).
- Brotli/gzip and ETag for static files; the Studio editor is lazy-loaded.
- `npm run bench`.
- An independent Python finance reference, checked in CI.
- Security, XSS, credit, static and attribution tests.
- Firefox, WebKit and mobile Playwright projects.
- Deployment: `Dockerfile`, `fly.toml`, CI (test, e2e matrix, image, manual deploy), `ops/backup.sh` and `ops/restore.sh`.

### Measured

- Slow-4G first paint about 1.28 s, down from about 2.96 s uncompressed.
- First-load JavaScript 122 KB gzip; the React/React Flow chunk (226 KB gzip) is no longer on every page.
- 5,000-row recompute: median 2.5 ms.

### Release blockers

1. Deployment completed on Vercel with Neon PostgreSQL. See [DEPLOYMENT.md](DEPLOYMENT.md) for the active setup.
2. **End-user terms** (CoinGecko API Terms 7.1). FOUNDRY has none; they need counsel, not generated text.
3. CoinGecko clarification on derived metrics, fixed-weight indices and creator-built public apps is tracked in docs/LICENSING.md. The owner requested live-data enablement on 13 December 2026. Provider responses and the deployed Explorer were verified with the configured key.
4. **Image and CI never executed.** Docker was unavailable locally and the project is not in a git repository.
5. **No axe-core audit.** The package install was refused by this environment's permission policy.
6. **No external penetration test.** No `security.txt`.


## v0.9: Platform redesign

v0.9 gives FOUNDRY its own visual identity and design system. [docs/DESIGN.md](docs/DESIGN.md) describes the tokens,
the surfaces and the states. Every control is connected to existing functionality: no page gained a decorative mockup.

- **Design system.** One tokenised stylesheet, `web/theme/foundry.css`, replaces the old dark-green `public/style.css`.
  - Graphite and ivory surfaces, copper for the next action, amber for synthetic or stale data.
  - Newsreader, Schibsted Grotesk and IBM Plex Mono, self-hosted under the OFL and served by the existing CSP.
  - Tokens for type, colour, space, borders, elevation, motion and port types.
  - Reduced-motion, forced-colours and print rules.
- **Landing page.** The headline is "Build anything with market data."
  - The specimen beside it shows the real compiled graph of any bundled application, chosen with a selector. It shows
    the application's source, calculation and component counts, with Run and Edit links.
  - A four-step workflow follows, each step linking to the real page.
  - The page has no statistics, testimonials or claims.
- **Covers.** Application covers are structural proof sheets drawn from each version's real sources, node count and
  component types. They replace the random art.
- **Discovery.** A category rail with live counts, plus filters for search, category, data source, sort and
  remixable only. The results area has error, retry and empty states.
- **Marketplace.** A filter by listing type with counts.
- **Studio.**
  - A graphite workspace with the ivory device proof, and a one-row toolbar at 1440px.
  - The Library, Tools and Inspector panels can be shown or hidden, and the choice persists.
  - Below 900px a notice explains what is limited.
  - The graph refits to its canvas when the canvas changes size, until the person pans or zooms.
  - The minimap is hidden below 1100px.
- **Appearance.** Creators choose an accent and a surface (paper or graphite) for their application. These are stored
  as `theme` and the new optional `layout.surface`, and are applied in the Studio, the player and public pages.
  Chart series are re-picked per accent so that four series stay distinct.
- **Version history.**
  - Comparisons show each changed value as a labelled Before/After pair (`<del>`/`<ins>`).
  - Remix ancestry is a drawn tree: ancestors, then this application, then its published remixes.
- **States.** When any source was served from stored data, application pages say so, with the oldest retrieval time.
- **Tests.**
  - `e2e/visual-review.spec.ts` captures ten surfaces plus the Studio at 1440, 834 and 390px. It fails on horizontal
    overflow and, at desktop width, on unlabelled controls, unnamed buttons and links, or text below WCAG AA contrast.
  - `e2e/a11y-scan.spec.ts` checks that the scan catches planted problems.
  - The e2e server's sign-in rate limit is raised, as it already was for the devnet server.

| Check (v0.9) | Result |
|---|---|
| `npx tsc -p tsconfig.json` | clean |
| `npm test` (JSON store) | 224 pass, 3 skipped (Postgres-only), 0 fail |
| `npm test` with `TEST_DATABASE_URL` (Postgres) | **235/235 pass** |
| `npx playwright test` (Chromium) | **34/34 pass**, including the visual review and the scan self-test |

Not verified in v0.9:
- No browser other than Chromium was tested.
- No screen-reader session was run. The accessibility scan is automated and does not replace one.
- axe-core could not be added as a dependency in this session, so the scan is the custom one described above.

## v0.8: Solana integration

v0.8 adds Solana as a data source and as an optional layer for identity, provenance and payments. [docs/SOLANA.md](docs/SOLANA.md) describes all of it.

- **On-chain data.** Five read-only mainnet catalog entries:
  - token mints, with on-chain verification;
  - largest token accounts;
  - account;
  - recent signatures;
  - wallet tokens.

  They feed Market Objects, the Explorer and five builder nodes. The wallet holdings node runs only after the viewer consents. An address and transaction inspector is at `/foundry/solana`. The RPC client allows read methods only and checks the endpoint's genesis hash.
- **Wallet identity.** Wallet Standard discovery and Sign In With Solana (`solana:signIn`, with a `signMessage` fallback):
  - challenges expire after 5 minutes and are single-use, burned before any check;
  - signatures are verified server-side with ed25519;
  - a message signed for the wrong network is rejected;
  - linking another wallet takes an account-bound challenge signed by the new wallet, and database triggers stop one wallet from reaching two accounts.
- **Provenance.** An optional devnet memo attestation (SPL Memo v2, pinned) of the canonical SHA-256 spec hash, version and creator wallet:
  - the server re-reads it before recording it and when anyone verifies it;
  - `scripts/verify-attestation.ts` verifies it without FOUNDRY;
  - the disclaimer is shown wherever an attestation appears.
- **Devnet payments** (`MARKETPLACE_MODE=devnet`):
  - payment intents with idempotency keys;
  - a transparent preview (recipients, amounts, platform fee, network fee, network);
  - the wallet sends System Program transfers plus a reference memo;
  - the server checks the exact transfers before granting an entitlement;
  - duplicate confirmations are idempotent, and a signature reused for another intent is refused;
  - cancelled and expired intents are handled, and reconciliation runs per intent or by an admin.

  Mainnet mode is rejected at startup. The server holds no keys and sends no transactions.

### v0.8 verification (2026-12-11)

| Check | Result |
|---|---|
| `npx tsc -p tsconfig.json` | clean |
| `npm test` (JSON store) | 227 tests: 224 pass, 0 fail, 3 Postgres-only skipped |
| `npm test` with `TEST_DATABASE_URL` (PostgreSQL 7 migrations) | 235 / 235 pass |
| `npx playwright test` | 32 / 32 pass, including `e2e/solana.spec.ts` |

`e2e/solana.spec.ts` runs the complete workflow in Chromium:

1. A creator signs in through a registered Wallet Standard wallet.
2. The creator builds on `data.solana_tokens`, publishes an immutable version and runs it on live on-chain mint data.
3. The creator records provenance on devnet and verifies it; the inspector decodes the attestation.
4. A second account declines a tip in its wallet (the intent is cancelled), then tips after the preview, and the tip is verified.
5. A second wallet is linked to the first account and signs in to it.

The Node tests cover these failure cases:

- invalid, malformed and wrong-wallet signatures;
- expired challenges;
- replay;
- wrong network, wrong domain and wrong purpose;
- unauthorized linking across accounts;
- seven invalid attestation cases and attestation reuse;
- cancelled payments;
- duplicate confirmations and signature reuse;
- invalid recipients, underpayment and failed transactions;
- reconciliation;
- an RPC endpoint on the wrong network;
- mainnet configuration rejected.

**Real networks.** The server read all seven default mints from real **mainnet** through the public RPC; each was verified on chain and returned its current supply. `scripts/verify-attestation.ts` was run against real mainnet and correctly refused it, because the genesis hash was not devnet's.

**Not verified:**

- Sending real devnet transactions. It needs a funded wallet that the user holds, and the public devnet endpoint was unreachable from this machine during the final check.
- Real wallet extensions (Phantom, Solflare, Backpack).

All automated tests use simulated Solana clusters that verify real ed25519 signatures on transactions built with Kit.

## v0.7 (2026-12-10)

v0.7 adds FOUNDRY's application publishing and creator ecosystem. It covers:

- creator profiles and workspaces
- persistent projects and drafts
- applications with stable URLs and immutable numbered versions
- rollback, unpublishing and unlisted visibility
- version comparison
- remixing with attribution and family trees
- discovery ranked from recorded usage
- favourites, reviews, comments and collections
- reports and moderation
- account deletion and suspension
- a creator dashboard
- a marketplace that is off by default; with `MARKETPLACE_MODE=devnet-demo` it writes only simulated, labelled devnet payment records

See [docs/ECOSYSTEM.md](docs/ECOSYSTEM.md).

### v0.7 results

| Check | Result |
|---|---|
| `npx tsc -p tsconfig.json` | clean |
| `npm test` with `TEST_DATABASE_URL` set | **223/223 pass**, 0 skipped (v0.6: 214) |
| `npx playwright test` (Chromium) | **30/30 pass** (v0.6: 29) |
| Multi-account workflow over HTTP (`tests/server/ecosystem.test.ts`) | 5 wallet-signed accounts, on the JSON store **and** PostgreSQL. Covers: ownership (non-members get 404, viewers get 403, editors cannot publish); draft conflicts (409); v2 never alters v1 (content hash and spec read back); compare reports the changed calculation; rollback creates v3 with v1's hash; remixes never see the source's private draft; remix attribution, parent publication and family tree; closed remix policy blocks remixing; credential scan blocks publishing; view and run dedupe, and the creator's own use not counted; trending only from recorded events; reviews, comments and moderation; unpublish hides every version URL, including `/api/publications/:id`; unlisted apps are not listed; collections and staff picks; premium remix requires a purchase; 999 → 849/150 and 500 → 475/25 splits; dashboard numbers; account deletion; suspension |
| Database guarantees (PostgreSQL) | updating or deleting `application_versions` raises an error; updating `payment_records` raises an error; an unbalanced split and a non-devnet or non-simulated payment are rejected by checks |
| Browser loop (`e2e/creator-ecosystem.spec.ts`) | two creators, an anonymous visitor and staff in separate contexts. Covers: publish with settings; publish v2; search; favourite, review and comment; server refuses a non-owner PATCH; remix and publish with attribution; family tree; compare; roll back to v1; dashboard counts (1 view, 1 favourite, 1 remix, 4★); unpublish blocks the anonymous visitor on the latest and v1 URLs; republish; report and dismiss; devnet labelling |
| Visual check | details, discovery, browse and marketplace pages in the Browser pane at desktop and 375 px width; no page-level horizontal overflow |

**Changed expectations**
- Publishing now requires an account by default (`ALLOW_ANONYMOUS_PUBLISH` defaults to `false`). The v0.2 contract tests opt back in explicitly.
- Studio publishing while signed in creates or updates the account project and publishes a version of its application. The result link is now `/foundry/a/SLUG` instead of `/foundry/p/ID`, and the publishing browser tests sign in first.
- The store contract test expects 6 applied migrations.

**Not verified**
- Real payments of any kind; none are implemented. The splits are proposals pending legal and payment-security review.
- Real wallet extensions (tests use an injected ed25519 wallet).
- Rate limits across several processes; they are in memory, per process.
- Discovery performance with large catalogues: rankings are computed in the application from at most 5,000 published apps per request.

### v0.6 (2026-12-10)

v0.6 adds FOUNDRY's first-party application and template ecosystem: Pulse, Scout and Compare
(release), Graveyard and Parity (limited data, labelled), and the templates Runway, Index,
Market Story, Execution and Portfolio, plus the earlier Liquidity Radar and Trend Lab. All are
ordinary v3 specs built from the public node registry and components. See [docs/TEMPLATES.md](docs/TEMPLATES.md).

### v0.6 results

| Check | Result |
|---|---|
| `npx tsc -p tsconfig.json` | clean |
| `npm test` with `TEST_DATABASE_URL` set | **214/214 pass**, 0 skipped (v0.5: 163) |
| `npx playwright test` (Chromium) | **29/29 pass** (v0.5: 22) |
| Every template (`tests/app/templates.test.ts`) | compiles, runs on fixture data with no unavailable nodes, renders without failed components, includes its "How this app works" section; key numbers checked for Pulse, Scout, Compare, Graveyard, Parity, Runway and Portfolio |
| Graph changes change the app | Index weights and the Execution impact formula edited in the spec (Node) and in the Studio UI, then published and opened in a separate browser session (`e2e/ecosystem.spec.ts`) |
| Published independently | Pulse, Scout and Compare published from Studio and opened in a fresh browser context with no page errors |
| Missing data | live mode without a key shows an error and no numbers (Pulse, Scout, Compare); Graveyard's synthetic cohort and Parity's missing reference price are labelled and shown as `—` |

**Not verified:** the release apps against live CoinGecko/GeckoTerminal data (no API key in the build
environment), and links to on-chain records (fixture addresses are deliberately not linked).

**Changed expectations:** `/foundry/play/0`–`2` now hold the new Pulse, Scout and Compare. The v0.2
golden-number browser test imports the original v0.2 specs through Studio instead, and the Node
migration tests run on the converted specs (`converted` in `src/core/app/templates.ts`).

### v0.5 (2026-12-10)

v0.5 adds the declarative application runtime: spec v3, 42 typed node types, 20 components, a graph compiler, incremental
async execution, a schema-driven renderer, an execution inspector, and a rebuilt studio. Pulse, Scout, Compare and Liquidity
Radar are now ordinary v3 specs. See [docs/RUNTIME.md](docs/RUNTIME.md). v0.4 added the market intelligence layer
([docs/MARKET_DATA.md](docs/MARKET_DATA.md)).

### v0.5 results

| Check | Result |
|---|---|
| `npx tsc -p tsconfig.json` | clean |
| `npm test` with `TEST_DATABASE_URL` set | **163/163 pass**, 0 skipped (v0.4: 116) |
| `npx playwright test` (Chromium) | **22/22 pass** (v0.4: 18) |
| Acceptance workflow, Node (`tests/app/acceptance.test.ts`) | spec sent to the real HTTP API, validated, published, read back and run with data loaded over HTTP; threshold changed to 5, 10, 0, 20; count, median, liquidity and chart rows match an independent calculation each time; only the 5 downstream nodes recompute; the source loads once |
| Acceptance workflow, browser (`e2e/runtime.spec.ts`) | built entirely in the studio forms from a blank app (source → liquidity ratio → threshold input → filter → count → bar chart, metric, slider); slider moved 10 → 0 → 20; chart and metric update with no data requests; inspector shows 2 recomputed nodes; the published app behaves the same |
| Migration equivalence | every golden spec, template and legacy publication × 3 scenarios: identical metrics, bars, rows and counts |
| Security tests | no node has URL/path/header/host params; no component has src/href/html/script; `javascript`/`iframe` types rejected; non-allowlisted functions rejected; creator text and data escaped; markdown links https-only |

The browser tests found three runtime bugs, which are now fixed and covered by tests: a `variable` node read through
configuration was not recomputed; editing an input's initial value was masked in the studio preview; a variable that only
drove visibility did not re-render.

**Changed expectation:** the old Playwright test asserting v0.2 **byte-identical markup** in the browser was replaced by a
test comparing the numbers (metric values and chart bars) in the golden HTML. The Node golden suite still verifies the
legacy engine byte for byte.

The v0.4 table below is kept for history.

Everything listed under **Verified** was run in the build environment (macOS, Node 26.7.0,
PostgreSQL 16, Playwright 1.65 with Chromium). Anything not run is listed under **Not verified**.

## Verified

| Check | Result |
|---|---|
| Baseline: original v0.2 `npm test` before any change | 7/7 pass |
| `npm run typecheck` (TypeScript 7, strict) | clean |
| `npm test` with `TEST_DATABASE_URL` set | **116/116 pass**, 0 skipped (v0.3: 67) |
| `npx playwright test` (Chromium) | **18/18 pass** (v0.3: 13) |
| HTTP contract test against the **original v0.2 server** (`FOUNDRY_ROOT`) | pass. The same test passes against v0.3. |
| Golden regression: 21 v1 render cases and 7 rejection messages from the v0.2 code | byte-identical in Node and in Chromium |
| `npm run db:migrate` on a fresh database | v0.3: 2 migrations applied, re-run is a no-op. v0.4: the Postgres contract test applies all 3 (including `0002_market_objects`) and checks the count. |
| `npm run db:import-json` with 4 real v0.2 records (including remixes) | dry run: 4 importable, 0 problems. Import: 4. Re-run: 0 new, 4 skipped. |
| Server with `STORAGE_DRIVER=postgres` | health ok, imported publications listed, remix counts correct |
| Immutability trigger | UPDATE of spec, hash or lineage and DELETE are rejected by the database. A status change is allowed. |

The Node suite covers: the v0.2 engine and HTTP tests (unchanged), golden output, the HTTP contract, the expression
parser, type checker and evaluator (null semantics, limits), the graph compiler (cycles, schema inference, diagnostics),
the runtime (every node and view kind, inputs, `when`), the CoinGecko gateway (cache, de-duplication, budget, backoff,
`Retry-After`, invalid rows, missing key), config validation, wallet signature verification, the authorization policy,
the API (publish, remix, lineage, diff, attestation, moderation, drafts, marketplace, origin checks, body limits,
rate limits), and the shared store contract run against both the JSON and Postgres drivers.

v0.4 adds tests for:
- **Financial calculations**, checked against hand-computed values: percent change, ratios, aggregation, sample and population standard deviation, log and simple returns, SMA and EMA, realized volatility annualization (daily and hourly), correlation (±1, too few pairs, no shared timestamps), drawdown, relative performance, rebase, z-scores, min-max, ranking ties and the weighted index.
- **Market Object definitions**: validation and resolution, the declared contract, units, missing values, freshness and provider lag.
- **The endpoint catalog**: every one of 19 endpoints' fixtures through its normalizer, malformed envelopes, malformed records counted and dropped, missing values kept as `null`, bounded parameters, and plan history windows.
- **Ingestion**:
  - invalid credentials pause the whole provider
  - `429` with `Retry-After`
  - per-minute rate limit
  - daily and monthly credit budgets (failed calls free)
  - per-endpoint exponential backoff; `404` and `400` without cooldown
  - timeouts and non-JSON responses
  - stale data served only when allowed, labelled, never past 24 h
  - in-flight de-duplication and the 24 h TTL cap
  - batching of concurrent requests
  - LRU eviction by count and bytes
  - health states
- **Service and HTTP**:
  - fixture labelling
  - no silent substitution
  - mode and plan gating
  - provider errors mapped to statuses
  - no raw proxy (unknown parameters and paths refused); the key never appears in responses
  - per-client market rate limit
  - owner-only saved objects
- **WebSocket stream (fake socket)**: subscribe and `set_tokens` messages, quotes, 0.1-credit charging and pause, reconnect with backoff, and the 25-id bound.

Playwright adds:
- Explorer modes, with live disabled when there is no key.
- Fixture attribution.
- Search → series → realized-volatility object card with every declared field.
- Invalid-parameter message.
- Signed-in save, resolve and delete.
- Published-app attribution and data-sources panel.
- No overflow on `/foundry/explorer`.

Found and fixed while testing v0.4:
- A malformed envelope on a batched endpoint was read as "no matching coins". It is now `provider_payload_invalid`.
- The Explorer builder lost typed values when a preview finished loading.
- The dataset panel overflowed at 1280 px.
- List parameters showed a raw regex as their error.

The Playwright suite covers: discovery, the v0.2 templates and seeded v0.2 publications, live mode without a key (an error,
never fake data), error pages, the blank-app build → publish → remix flow with the original unchanged, inline formula
diagnostics blocking publish, graph-template inputs, conditional views, scatter and graph navigation, wallet sign-in →
profile → draft → verified publish → attestation → marketplace search → creator page → sign out, autosave resume,
no horizontal overflow at 375 px and 1280 px, and keyboard access. Every test fails on any browser console error.

## Not verified

- **Live CoinGecko requests.** No API key was available. Request building, headers, normalization and failure handling for all 19 endpoints are tested with documented payload shapes only.
- **CoinGecko WebSocket.** Tested only with a fake socket that follows the documented message format.
- **Plan entitlements.** Tier gating and history windows follow the docs as read on 2026-12-10. A real key may reveal differences, for example the Demo pool OHLCV window, which is assumed.
- **Real wallet extensions** (Phantom, Solflare, Backpack). Tests inject a provider that has the same `connect` / `signMessage` interface and a real ed25519 key.
- **Live Solana RPC** slot check.
- **CI workflow** `.github/workflows/ci.yml`: written but never run (there is no git repository yet).
- **Production deployment**: not deployed. No URL exists.
- Visual review was done on screenshots of studio, Liquidity Radar and 375 px studio only. Scatter labels can overlap when points cluster.

## Not implemented (blockers and next steps)

1. **Mainnet payments and real devnet sending.** Mainnet monetization stays disabled pending security and legal review. Real devnet transactions and real wallet extensions have not been exercised; reconciliation is on demand, not scheduled.
2. **Next.js / React / React Flow / ECharts migration.** Deferred on purpose (see ARCHITECTURE.md → Technology decisions). The current UI is framework-free and covered by e2e tests.
3. **Horizontal scaling.** Rate limits and the provider cache are in-memory per process. The JSON store is single-node only.
4. **Live data for v3 history/category/RWA nodes** is untested without a key (fixtures only). The studio has no drag-and-drop canvas; the graph is shown and navigable, and editing uses forms.
7. **Shared budgets across instances.** Credit and rate counters are in memory; several instances would each spend the full budget.
5. **Data licensing and hackathon eligibility** must be confirmed by the project owner before public launch or submission.
6. Expired sessions and challenges are swept whenever a new one is created. There is no separate scheduled cleanup job.

## Reproduce

```bash
npm run typecheck && npm test && npm run test:e2e
```

With Postgres:

```bash
TEST_DATABASE_URL=postgres://…/throwaway_db npm test
```
# Vercel release preparation, 12 December 2026

The user completed real-wallet checks. Automated creator checks pass across Chromium, Firefox and WebKit: six workflows cover building from blank, controls, calculations, publishing, separate visitor sessions, remixes, version integrity and moderation. The Studio acceptance test now opens Inspect results before selecting Debugger, matching the revised interface.

TypeScript and the build pass. Unit results: 250 passed, four skipped, zero failures. A separate temporary PostgreSQL cluster passed all 20 storage and credit checks, including immutable publications and concurrent credit increments. Database tests ran sequentially because both files reset their test schema. Runtime dependency audit reports zero vulnerabilities.

Vercel preparation adds explicit function asset and migration inclusion, credential exclusions and Fluid compute pool cleanup. The user selected octane's projects. Deployment completed on 13 December 2026 using the existing `server.js` entry and a free Neon PostgreSQL database in iad1. The cloud build replaces legacy `public/` modules with the current browser bundle before Vercel collects static assets.

Final deployment: `dpl_CSrwD382mTTw5S5WN7c2UfPtWHAS`, production status READY. Public URL: [Foundry](https://foundry-standalone.vercel.app/foundry). The hosted browser check passed: healthy PostgreSQL, desktop and phone layouts, native FAQ toggles, wallet message authentication, Secure/HttpOnly/SameSite cookies, account drafts, publication and access through a separate visitor session. Cleanup deleted the generated verification account and confirmed its app became inaccessible. No runtime error logs were returned for the final deployment after these checks.

Evidence: `docs/hosted-verification.json` and `test-results/hosted/`. Reproduce with `FOUNDRY_VERIFY_URL=https://foundry-standalone.vercel.app npx playwright test --config playwright.hosted.config.ts`.

# Live-data enablement, 13 December 2026

Current production deployment: `dpl_AJSHch5DckVv8mXBoJsqQ3Cgoqh1`. The owner requested live data. The local Analyst key passed direct provider checks and was added to Vercel as a sensitive server-side secret. Existing plan and request-limit settings were copied without exposing the key.

Both hosted checks passed in 47.1 seconds. The creator workflow covers account sessions, private drafts, publication, separate visitor access and cleanup. The live check verifies real CoinGecko coin snapshots, Solana pool snapshots, timestamps and a two-asset Explorer preview with provider attribution. The header reports live data, and Explorer defaults to Live. Studio retains an explicit data selector. Landing examples retain synthetic labels. See `docs/hosted-verification.json` for current deployment evidence.
