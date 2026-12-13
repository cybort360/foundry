# Market data: Market Objects, endpoints and policies

FOUNDRY turns provider data into **Market Objects**: typed, reusable values that state where they
came from, what they measure, in which unit, over which window, how they were calculated and how
fresh they are. This document lists what is supported, how it works, and what is *not* supported.

CoinGecko facts here come from the official docs (docs.coingecko.com), checked on 2026-12-10.
Where those docs were ambiguous, the choice is marked **(assumption)**.

**Verification status.** Everything below is tested against recorded and hand-built provider
payloads (malformed payloads included) and against synthetic fixtures. **No request has been made
to the real CoinGecko API or WebSocket from this codebase**, because no key was available. Live
behaviour is implemented to the documentation but not observed.

## Data modes

| Mode | Source | Label shown | When available |
|---|---|---|---|
| `live` | CoinGecko latest-data endpoints, through the shared cache | "Data provided by CoinGecko" / "On-chain data provided by GeckoTerminal" | `CG_API_KEY` set |
| `historical` | CoinGecko historical endpoints, limited by the plan's history window | same as live | `CG_API_KEY` set |
| `fixture` | Deterministic synthetic data in each endpoint's real wire format, run through the real normalizers | "Synthetic development fixture — not CoinGecko data" | always |

- Each dataset belongs to exactly one of `live` or `historical`. Asking for the other mode is a `400`.
- **Synthetic data is never substituted for unavailable live data.** Without a key, live and
  historical requests return `502 provider_not_configured`.
- Fixtures are never attributed to CoinGecko, and their freshness status is `synthetic`.

## Supported endpoints

"Plan" is the minimum CoinGecko plan. Analyst+ means Analyst, Lite, Pro and Enterprise.

| Dataset id | Endpoint | Mode | Plan | Notes |
|---|---|---|---|---|
| `coins.markets` | `/coins/markets` | live | Demo | Price; changes over 1h, 24h, 7d, 14d, 30d, 200d and 1y; market cap; FDV; 24h volume; supply; ATH. Batched by `ids` (up to 250 per upstream call). |
| `coins.market_chart` | `/coins/{id}/market_chart` | historical | Demo | Price, market cap and volume series. Granularity: 1 day → 5-minute, 2–90 days → hourly, more → daily. |
| `coins.market_chart_range` | `/coins/{id}/market_chart/range` | historical | Demo | Same series between two dates. |
| `coins.ohlc` | `/coins/{id}/ohlc` | historical | Demo | Candles with **no volume**. Timestamp marks the candle close. 1–2 days → 30-minute, 3–30 → 4-hour, 31+ → 4-day. |
| `coins.categories` | `/coins/categories` | live | Demo | Category market cap, 24h change, volume, top 3 coins. |
| `global.overview` | `/global` | live | Demo | Total market cap and volume, counts. |
| `global.dominance` | `/global` | live | Demo | Market-cap share by asset. Shares one cached request with `global.overview`. |
| `search` | `/search` | live | Demo | Coins, categories and RWAs (stock, commodity, ETF). |
| `rwas.markets` | `/rwas/markets` | live | Demo | Tokenized stocks, commodities and ETFs: `tokenized_market_data`. |
| `onchain.trending_pools` | `/onchain/networks/{network}/trending_pools` | live | Demo | Durations 5m, 1h, 6h, 24h. |
| `onchain.new_pools` | `/onchain/networks/{network}/new_pools` | live | Demo | Pools created in the past 48 h. |
| `onchain.top_pools` | `/onchain/networks/{network}/pools` | live | Demo | Sorted by 24h volume or 24h transactions. |
| `onchain.token_pools` | `/onchain/networks/{network}/tokens/{address}/pools` | live | Demo | Path from the endpoint overview; the per-endpoint docs page could not be confirmed. |
| `onchain.pools_multi` | `/onchain/networks/{network}/pools/multi/{addresses}` | live | Demo | Batched; **30** addresses per call **(assumption: the docs give conflicting limits)**. |
| `onchain.pool_ohlcv` | `/onchain/networks/{network}/pools/{pool}/ohlcv/{timeframe}` | historical | Demo | day (1), hour (1, 4, 12), minute (1, 5, 15); ≤ 1000 candles. History: 6 months below Analyst **(assumption for Demo: the docs state Basic only)**. Whether timestamps mark candle open or close is not documented. |
| `onchain.pool_trades` | `/onchain/networks/{network}/pools/{pool}/trades` | live | Demo | Last 300 trades in 24 h. |
| `onchain.token_info` | `/onchain/networks/{network}/tokens/{address}/info` | live | Demo | Metadata. `holders.count` is beta and may be missing. |
| `onchain.top_holders` | `…/tokens/{address}/top_holders` | live | Analyst+ | Beta. Solana: up to 40 holders. |
| `onchain.holders_chart` | `…/tokens/{address}/holders_chart` | historical | Analyst+ | Beta. 7 days, 30 days or max. |
| `stream.simple_price` | `wss://stream.coingecko.com/v1`, channel CGSimplePrice | live | Basic+ | Off unless `CG_WEBSOCKET=true`. Beta and outside CoinGecko's SLA. 0.1 credit per message. |

The only on-chain network enabled is `solana`.

**History windows** for coin history: Demo 365 days, Basic 2 years, Analyst+ full history.
Requests beyond the window are refused with `403 plan_required`, before any upstream call.

### Not supported, and why

The Explorer also lists these (`GET /api/market/catalog` → `unsupported`):

- **Holders on Demo/Basic plans.** `top_holders` and `holders_chart` are Analyst+ endpoints.
- **Volume in coin OHLC.** `/coins/{id}/ohlc` has no volume field. Use `coins.market_chart` for volume.
- **Historical category performance.** CoinGecko only reports current category data and 24h change.
- **Historical dominance.** `/global` is current only.
- **Commodities and stocks themselves.** Only tokenized RWAs that CoinGecko tracks are available.
- **Non-USD quotes.** Every endpoint is requested in USD.
- **Networks other than Solana.**

## Market Objects

A definition (schema version 1) names a dataset, its parameters, a metric, an optional subject
(a row id), a transformation and a failure policy:

```json
{"schemaVersion": 1, "title": "SOL 90d realized vol", "dataset": "coins.market_chart",
 "params": {"id": "solana", "days": "90"}, "metric": "price",
 "transform": {"op": "realized_volatility"}, "failurePolicy": "fail"}
```

Resolving a definition (`POST /api/market/objects/resolve`) returns an object that declares:
`id` (stable hash of the definition), `schemaVersion`, `provider`, `source` (endpoint, path, docs
URL, parameters), `subject` (asset reference), `metric`, `unit`, `dataType`, `window`, `refresh`,
`timestamp` (observed and retrieved), `methodology` (the actual formula and observation counts),
`freshness`, `missingValuePolicy`, `failurePolicy`, `attribution` and `value`.

**Value types:** `money` (USD), `percentage` (percentage points), `ratio`, `quantity` (with
unit), `timestamp`, `boolean`, `text`, `timeseries`, `ohlcv` and `dataset`.

Signed-in creators can save up to 100 definitions (`/api/market/objects`). Only the definition is
stored, never provider data.

## Transformations and formulas

All percentages are in percentage points. Missing values are `null` and never treated as zero.

| Op | Formula / rule |
|---|---|
| `percent_change` | (last − first) ÷ \|first\| × 100; `null` if first is 0 or missing |
| `returns` | log ln(Pₜ ÷ Pₜ₋₁) by default, or simple; a missing or non-positive price breaks the pair |
| `moving_average` | Simple mean of the last *n* observations; `null` until the window is full or when it contains a missing value |
| `ema` | α = 2 ÷ (n + 1), seeded with the first full-window SMA, restarts after a gap |
| `realized_volatility` | Sample standard deviation (n − 1) of log returns × √(periods per year) × 100. Periods per year = 365 days ÷ median spacing (continuous trading). Needs ≥ 10 returns; refuses series with gaps > 1.5× the median spacing. Close-to-close only. |
| `correlation` | Pearson on log returns of timestamps both series share (no interpolation); ≥ 10 pairs |
| `drawdown`, `max_drawdown` | Pₜ ÷ max(P₀…Pₜ) − 1, × 100 |
| `relative_performance` | (A ÷ A₀) ÷ (B ÷ B₀) × 100 − 100, on shared timestamps |
| `rebase` | Pₜ ÷ P₀ × 100 |
| `weighted_index` | Fixed weights at the base date, base 100: Σ wᵢ · Pᵢ,ₜ ÷ Pᵢ,₀ × 100 ÷ Σ wᵢ. A timestamp missing any component is omitted. |
| `ratio` | Numerator ÷ denominator, same unit required; `null` if the denominator is ≤ 0. Covers liquidity ratios and volume ÷ market cap. |
| `aggregate` | count, sum, mean, median, min, max over non-missing values |
| `rank` | Competition ranking (1, 1, 3); missing values are not ranked |
| `zscore` | (x − mean) ÷ population standard deviation |
| `minmax` | (x − min) ÷ (max − min); `null` when all values are equal |

**The 24h high–low range is not volatility.** The `high_low_range_24h` field,
(high − low) ÷ price × 100, is labelled "24h high-low range (proxy)" everywhere it appears.

## Ingestion and protection of the upstream API

All provider traffic goes through one server-side ingestor (`src/server/market/ingestion.ts`).

- **Keys:** `CG_API_KEY` is read on the server only and sent as a header (`x-cg-demo-api-key` or
  `x-cg-pro-api-key`). It is never logged or returned to the browser. The WebSocket protocol
  requires the key in the URL; that URL is never logged.
- **No proxy:** the browser can only name a catalog dataset and its validated parameters. Unknown
  parameters, paths and datasets are refused. Every parameter is bounded, so cache keys are bounded too.
- **Caching:** an LRU cache bounded by entry count and bytes. TTL is per endpoint and never longer
  than 24 hours (CoinGecko ToS §6). Identical concurrent requests share one upstream call.
- **Batching:** `coins.markets` and `onchain.pools_multi` merge ids requested within 10 ms into
  shared upstream calls and cache each item separately.
- **Budgets:** a per-minute rate limit (`CG_BUDGET_PER_MINUTE`, counting every attempt, since
  failed calls count toward CoinGecko's rate limit too), plus optional daily and monthly credit
  budgets. A credit is charged only for a successful call, 0.1 per WebSocket message. Budgets are
  in memory per process and reset on restart.
- **Per-client limits:** live and historical requests through `/api/market/*` are limited per IP
  (`MARKET_RATE_PER_MINUTE`). Fixture requests are not.
- **Failures:**
  - `401`/`403` → `provider_auth_failed` and the whole provider pauses.
  - `429` → `provider_rate_limited`; the whole provider pauses for `Retry-After`.
  - `404` → `provider_not_found`.
  - Other `4xx` → `provider_rejected_request`.
  - `5xx` and timeouts → `provider_error`, with exponential backoff per endpoint.
  - Malformed bodies → `provider_payload_invalid`.
- **Stale data:** served only when the object's failure policy is `serve-stale-labelled`, never
  older than 24 hours, and always marked stale with the reason.
- **Health:** `GET /api/market/health` shows per-endpoint status (healthy, degraded or down),
  failures, cooldowns, credits used and stream state.
- **Logging:** structured JSON lines per upstream call: successes at `debug` (endpoint, path, status, latency), failures at `warn` (endpoint, error code, upstream status). The key is never logged.

## Attribution and terms

- Every published app shows an attribution line and a **Data sources** panel. The panel lists the
  provider, endpoint, mode, retrieval time and age, row counts, calculation steps and field definitions.
- CoinGecko data is credited as "Data provided by CoinGecko" and on-chain data as "On-chain data
  provided by GeckoTerminal", each linking to coingecko.com/en/api. Text is at least 10 px (ToS §4.3).
- FOUNDRY does not resell or expose raw API access (ToS §4.6), and caches data for at most 24 hours (ToS §6).
- **Not reviewed:** whether a particular commercial deployment's plan allows displaying this data
  to the public. Check your CoinGecko agreement before a commercial launch.

## Known limitations

- Not run against the real CoinGecko API or WebSocket (no key in this environment).
- Rate limits, credit counters and the cache are per process. Several instances need a shared
  store (for example Redis) to enforce one budget.
- WebSocket support covers CGSimplePrice only. On-chain stream channels are not implemented.
- The pool OHLCV timestamp convention (open or close) is not documented by CoinGecko.
- Fixture values are synthetic and anchored at 2026-01-01; they are for building and testing only.
