# FOUNDRY: build anything with market data

**v0.10.0, developer preview.** Build, publish and remix working financial applications from CoinGecko market data
and Solana on-chain data, without writing code. Creators wire data, calculations and inputs together as a visual graph,
lay out charts, tables and controls, and publish an immutable, content-hashed version that anyone can run, inspect and remix.

Built by Octane, [@OctaneXyz](https://x.com/OctaneXyz). Try the [live app](https://foundry-standalone.vercel.app/foundry), [Studio](https://foundry-standalone.vercel.app/foundry/studio), and [live data Explorer](https://foundry-standalone.vercel.app/foundry/explorer).

Prepared for the CoinGecko Long Tail hackathon (Analytics, Data & Media track). Submission package: [SUBMISSION.md](SUBMISSION.md),
three-minute demo: [DEMO_SCRIPT.md](DEMO_SCRIPT.md). FOUNDRY began in a shared developer alpha (FORGE) and is now an
independent repository with no dependency on it; see [SUBMISSION.md](SUBMISSION.md#origin-and-eligibility).

| | |
|---|---|
| ![Studio logic graph: Solana pools, a liquidity threshold driven by a slider, a ratio and a count](docs/screenshots/02-studio-logic-graph.png) | ![Preview after moving the threshold](docs/screenshots/03-studio-preview-threshold.png) |
| ![Published remix, with lineage to the original](docs/screenshots/05-remix-published.png) | ![The original, unchanged, with data provenance](docs/screenshots/06-original-unchanged-provenance.png) |

Screenshots show live CoinGecko and GeckoTerminal data (2026-12-11). They are written by `e2e/live-screenshots.capture.ts` against a server with a key: `npx playwright test -c playwright.capture.config.ts`.

## Run locally

Requires Node.js 24.x. Node runs the TypeScript server directly, so the server needs no build step.

```bash
npm install
```

```bash
cp .env.example .env
```

```bash
npm run dev
```

Open http://localhost:3001/foundry. Studio: http://localhost:3001/foundry/studio.
`npm run dev` rebuilds the browser bundle on change. `npm start` serves the last build.

## What you can build

- **First-party applications** (see [docs/TEMPLATES.md](docs/TEMPLATES.md)), all ordinary v3 specs you can open, edit and remix in Studio: flagship apps **Pulse** (market and narrative intelligence), **Scout** (Solana pool discovery) and **Compare** (normalized performance, relative return, volatility, drawdown, correlation); **Graveyard** and **Parity**, whose limited data is labelled; and templates Liquidity Radar, Trend Lab, Portfolio, Runway, Index, Market Story and Execution.
- **52 node types**: data (asset, collection, pools, history/OHLC, categories, tokenized assets, wallet, static), transforms (filter, sort, limit, select, select dataset, drop missing, group, merge, join, normalize, map, aggregate, lookup, resample), financial (% change, relative return, portfolio value, weighted return, volatility, drawdown, correlation, liquidity ratio, moving average, index, rebase, align, spread), logic (compare, and/or/not, threshold, branch, fallback, conditional output, formula), state and module ports.
- **21 components**: grid, container, section, tabs, module view; metric, table, line, area, bar, candlestick, scatter, progress, indicator, text, markdown; number input, slider, dropdown, toggle, button. Any component can have conditional visibility.
- **Formulas** use a small, allowlisted expression language (no user code runs), for example `volume / liquidity`, `change > $threshold and liquidity > @medianLiquidity`.
- **Studio**: forms generated from the node registry, type-compatible connections, inline path-addressed diagnostics (publishing is blocked while there are errors), a dependency graph, an execution inspector, a JSON view, autosave and drafts.
- **Runtime**: incremental recomputation, explicit loading/unavailable/error states, stale responses discarded, enforced limits. See [docs/RUNTIME.md](docs/RUNTIME.md).
- **Publishing**: immutable versions, `sha256` content hash, remix lineage, version diffs, a marketplace with search, sort and creator pages.
- **Creators**: sign in with a Solana wallet (message signing only, never transactions), profiles, and off-chain signed attestations of a version's hash.

Missing values are unavailable, never zero: they propagate as `null` and are shown as `—`.

## How Solana is used

- **Data:** genuine, read-only mainnet data is available as data sources in the Explorer, Market Objects and Studio:
  - token mints, verified on chain;
  - largest token accounts;
  - account details;
  - recent transactions;
  - viewer wallet holdings, only with the viewer's consent.
- **Identity:** an optional Wallet Standard sign-in (Sign In With Solana) with single-use challenges. You can link more wallets to one account.
- **Provenance:** an optional devnet attestation of each published version's canonical spec hash, verifiable independently with `node scripts/verify-attestation.ts`.
- **Payments:** optional devnet-only purchases and tips (`MARKETPLACE_MODE=devnet`), shown in a transaction preview and verified server-side.

See [docs/SOLANA.md](docs/SOLANA.md) for the networks, verification assumptions and limitations.

## How Coingecko API is used

CoinGecko data is the core input of every FOUNDRY application:
- **19 datasets** behind one typed catalog: `/coins/markets`, history and OHLC (`/coins/{id}/market_chart`, `/ohlc`), categories, tokenized assets (`/rwas/markets`), and GeckoTerminal on-chain endpoints for Solana: trending, new and top pools, token pools, pool OHLCV, trades, token info and holders.
- **The server calls CoinGecko**, with the key kept server-side. Responses are validated, cached, de-duplicated across visitors, rate-limited and budgeted. No raw proxy exists: creators pick datasets, never URLs.
- **Applications** turn the data into calculations: filters, rankings, % change, volatility, drawdown, correlation, relative return, liquidity ratios, rebased comparisons.
- **Attribution:** every app shows where its numbers came from ("Data provided by CoinGecko · Powered by CoinGecko API"), with retrieval time and freshness. Synthetic fixtures are always labelled "not CoinGecko data".

### Setting up live data

1. Get a CoinGecko API key (hackathon registration or your own plan).
2. Set `CG_API_KEY=…` in `.env`, and `CG_PLAN=pro` or `demo`. Restart the server.
3. Choose **CoinGecko live** in any app. The key stays on the server.

Set `CG_TIER` to your plan (`demo`, `basic`, `analyst`, `lite`, `pro` or `enterprise`). It decides which endpoints and how much history FOUNDRY offers.

**Market Explorer** (`/foundry/explorer`): search assets, browse 19 supported CoinGecko and GeckoTerminal datasets, read their schemas, preview data in live, historical or fixture mode, and build reusable **Market Objects**. Objects can be percentage changes, moving averages, realized volatility, correlation, drawdown, relative performance, weighted indices, ratios, ranks and more. Each one states its source, unit, window, methodology, freshness and failure policy. See [docs/MARKET_DATA.md](docs/MARKET_DATA.md) for every endpoint, formula and limitation.

The v0.2 app endpoints are `/coins/markets` and `/onchain/networks/solana/trending_pools`. Responses are validated row by row
(invalid rows are counted and dropped), cached for 60 s, de-duplicated, held to a per-minute budget, and retried
with backoff. On failure the UI reports the error. **The server never substitutes demo data for a live request.** Demo fixtures are synthetic and labelled.
`range` is the 24 h high–low range divided by price, **not** realized volatility. Realized volatility is computed from price history (the `data.history` and `volatility` nodes, or a Market Object).

> Verified on 2026-12-11 with an Analyst-plan key: all 19 datasets returned live data.
> With a key set, apps open in live mode. Without one they open on labelled synthetic fixtures. Automated tests always use fakes.

## PostgreSQL (optional)

The default storage is a JSON file in `.storage/`, using the v0.2 layout. For shared or multi-user deployments:

```bash
DATABASE_URL=postgres://user@host/foundry npm run db:migrate
```

```bash
DATABASE_URL=postgres://user@host/foundry npm run db:import-json -- --dry-run
```

Then run with `STORAGE_DRIVER=postgres`. See [docs/DATABASE.md](docs/DATABASE.md).

## Testing

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npx playwright install chromium && npm run test:e2e
```

`npm test` runs the Node test suites: the v0.2 tests, golden regressions against v0.2 output, the v3 runtime (compiler, executor, nodes, renderer, migration, the acceptance workflow over HTTP), the HTTP contract, core, server and store tests.
Set `TEST_DATABASE_URL` to a **throwaway** database to include the PostgreSQL tests. `npm run test:e2e` runs Playwright in Chromium against a seeded server.
`npm run check` runs all three. Current results are in [BUILD_STATUS.md](BUILD_STATUS.md).

## Docs

- [DEPLOYMENT.md](DEPLOYMENT.md): container, Fly.io, migrations, health, logs, metrics, backups, rollback and the runbook.
- [SECURITY.md](SECURITY.md): security model, audited attack classes, fixes and open items.
- [TEST_REPORT.md](TEST_REPORT.md): test results across 5 browser projects and measured performance.
- [docs/LICENSING.md](docs/LICENSING.md): CoinGecko terms review, open questions, marketplace review.
- [docs/ECOSYSTEM.md](docs/ECOSYSTEM.md): creator accounts, projects, publishing and immutable versions, rollback, remixing and attribution, discovery from recorded usage, reviews, moderation, the devnet-demo marketplace and the API.
- [docs/TEMPLATES.md](docs/TEMPLATES.md): the first-party applications and templates: data sources, graphs, calculations, controls, customization and limitations.
- [docs/RUNTIME.md](docs/RUNTIME.md): the declarative application runtime (spec v3, node and component catalog, compiler, execution, security model, inspector, migration).
- [ARCHITECTURE.md](ARCHITECTURE.md): layers, data flow, expression language, auth, technology decisions.
- [BUILD_STATUS.md](BUILD_STATUS.md): what is verified, what is not, and known blockers.
- [docs/DESIGN.md](docs/DESIGN.md): the design system (tokens, graphite and paper surfaces, creator themes, states, responsive and accessibility rules) and the visual review test.
- [docs/SOLANA.md](docs/SOLANA.md): on-chain data sources, Wallet Standard sign-in and linking, devnet provenance attestations, devnet payments, verification assumptions, limitations.
- [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md): every environment variable.
- [docs/DATABASE.md](docs/DATABASE.md): schema, migrations, immutability trigger, JSON import.
- [docs/MARKET_DATA.md](docs/MARKET_DATA.md): Market Objects, supported endpoints and plans, data modes, formulas, ingestion policies, attribution, limitations.
- [HANDOFF.md](HANDOFF.md): manual acceptance checks and remaining work.

## Compatibility with v0.2

Every v0.2 route (`/foundry`, `/foundry/studio`, `/foundry/play/N`, `/foundry/p/ID`, `/api/market`, `/api/publications…`),
spec and publication record still works. v1 and v2 specs are upgraded to v3 when read and show the same numbers (metrics, bars, rows, counts) in every scenario.
Their markup is no longer byte-identical to v0.2, because the schema renderer replaced the fixed widgets. `.storage/publications.json` keeps its array layout.
Responses carry only additive fields.
Since v0.7, publishing requires a creator account; set `ALLOW_ANONYMOUS_PUBLISH=true` to re-enable v0.2 anonymous publishing locally.

## Icons

Every interface icon comes from [Hugeicons](https://hugeicons.com) (free set, MIT licence, `@hugeicons/core-free-icons`). `src/core/icons.ts` renders the icons as inline SVG for the server-rendered and site pages. `web/studio/icon.tsx` renders them as React elements in Studio. CSS-only spots (select chevrons, disclosure arrows, checklist marks) use the same data URLs in `web/theme/icons.css`, and `tests/core/icons.test.ts` checks they match.

## Limitations

Developer preview, not production-ready. Not deployed. No real-money payments: the marketplace is off by default, `devnet-demo` writes simulated records, and `devnet` moves only valueless devnet SOL; mainnet payments are disabled. Real wallet extensions and real devnet sending are
untested (Playwright registers a Wallet Standard test wallet with real ed25519 keys, against simulated Solana clusters). Rate limits and caches are per process. No arbitrary user code
and no automated trading. Spec v3 apps that use history, categories or tokenized-asset datasets need live data or the
bundled fixtures; their live requests are subject to the CoinGecko plan (`CG_TIER`). Confirm CoinGecko data licensing and hackathon eligibility before submitting or commercializing.
