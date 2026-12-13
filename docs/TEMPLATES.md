# First-party applications and templates

FOUNDRY's own applications are built the way a creator builds one. Each is an ordinary v3
specification (`src/core/app/flagships.ts`, registered in `src/core/app/templates.ts`) that uses
only the public node registry, components and Market Objects. They are compiled, executed and
rendered by the same runtime, published through the same Studio flow, and can be opened, edited
and remixed in Studio. No route, component or node exists only for them.

## How this is enforced

- **One registry.** `templates` lists every application in URL order. `/foundry/play/N` and
  `/foundry/studio?template=N` read the same entry, and Studio opens it as a normal project.
- **Self-explaining.** Every application gets a "How this app works" section built from its
  guide (`withGuide`): data sources, graph, calculations, controls, customization and limitations.
  The section is part of the spec, so creators can edit it like any other component.
- **Graph changes, not code changes.** `tests/app/templates.test.ts` edits the Index weights and
  the Execution impact formula in the spec and checks that the results change.
  `e2e/ecosystem.spec.ts` makes the same kind of edit in the Studio UI, publishes, and checks the
  public page in a separate browser session.
- **Platform additions are general.** The release needed three new nodes (`rebase`, `align`,
  `spread`), sortable tables with allowlisted record links (`sortable`, `linkField`, `linkTo`),
  `{{@node.port}}` interpolation in text, and pool `age_hours`/`base_token` fields. All of them
  are in the public catalog and available to every creator.

## Honesty rules the applications follow

- Missing values stay unavailable (`—`); they are never shown as zero. Rates exclude rows that
  were not observed (Graveyard), unpriced holdings are counted and excluded (Runway, Portfolio),
  and comparisons use shared timestamps with coverage stated (Compare, Pulse, Parity).
- Synthetic fixture data is never linked to on-chain explorers: tables show the address
  with a "Synthetic fixture" note instead.
- Scout states that thresholds are filters, not safety checks. Graveyard states that inactivity is
  not evidence of fraud, and runs its survival analysis only on a cohort labelled synthetic,
  because the connected APIs have no historical pool liquidity. Parity states that a price
  difference is not a guaranteed arbitrage, shows no reference price unless the viewer enters one,
  and says that issuer metadata is not available from verified sources. Compare and Parity state
  that different tokenized representations can confer different rights.
- Execution shows estimates from reported reserves, not executable quotes.

## Catalog

The sections below are generated from the registry's guides; the same text appears in each app.

### 0. Pulse (Flagship application)

Market and narrative intelligence: momentum, trading activity and sector performance for an asset collection you choose, with history for any asset in it.

`/foundry/play/0` · Studio: `/foundry/studio?template=0` · 4 sources, 17 graph nodes, 4 inputs

**Data sources**

- Asset collection: CoinGecko /coins/markets for the ids of the chosen collection (price, 24h/7d change, volume, market cap).
- Sectors: CoinGecko /coins/categories (market cap, 24h market cap change, volume).
- History: CoinGecko /coins/{id}/market_chart for the focus asset and Bitcoin over the observation window.

**Graph:** assets → momentum (map) → volume share (normalize) → momentum threshold (filter) → ranking (sort). In parallel: breadth (filter + count), weighted move, sector ranking, and focus history → price/volume change, relative return, alignment and rebasing.

**Calculations**

- Blended momentum = 0.3 × 24h change + 0.7 × 7d change (an editable formula, not a forecast).
- Market move = market-cap-weighted average of 24h price changes; assets without either value are skipped.
- Volume share = each asset's 24h volume ÷ the collection's total.
- Trading activity change = (last − first) ÷ first of the 24h rolling volume series over the window.
- Relative to Bitcoin = (A ÷ A₀) ÷ (BTC ÷ BTC₀) × 100 − 100 on shared timestamps.

**Controls:** Asset collection (changes the universe loaded); Focus asset and observation window (reload history); Momentum threshold slider (recomputes the filter only); Sortable overview and sector tables.

**Customize in Studio**

- Edit the collections in the "collection" input or replace the source with a CoinGecko category.
- Change the momentum weights in the "momentum" map node.
- Add a second benchmark by duplicating btcHistory and a relative_return node.

**Limitations**

- Sector data are CoinGecko's category definitions; categories overlap.
- History depth depends on the server's CoinGecko plan.
- Momentum describes past price changes only.

### 1. Scout (Flagship application)

Configurable Solana pool discovery: trending or newly created pools filtered by your liquidity, volume, price-change and age thresholds, with links to the on-chain records.

`/foundry/play/1` · Studio: `/foundry/studio?template=1` · 2 sources, 13 graph nodes, 6 inputs

**Data sources**

- GeckoTerminal (via the CoinGecko API) trending pools and new pools for Solana: first page, 20 pools each.
- Retrieval time and provider are shown under Data sources; pool age is measured from creation to retrieval.

**Graph:** trending + new → select by pool set → liquidity, volume and price-change thresholds (filter_compare) → age condition (filter) → turnover and buy share (computed fields) → sort by volume.

**Calculations**

- Turnover = 24h volume ÷ liquidity.
- Buy share = 24h buys ÷ (buys + sells) × 100 (counts of trades, not their size).
- Pool age = hours from pool_created_at to retrieval; pools without a creation time stay unknown, never zero.

**Controls:** Pool set (trending or created in the last 48h); Minimum liquidity, 24h volume and 24h price change; Maximum age and whether to drop pools with unknown age; Sortable results table; links open GeckoTerminal pools and Solscan token records.

**Customize in Studio**

- Add or edit conditions in the "aged" filter (any allowlisted formula over pool fields).
- Switch the ranking field in the "ranked" sort node.
- Add "Top pools" as a third data.pools source and key in the select node.

**Limitations**

- Only the first provider page is loaded.
- Liquidity is the provider's reserve estimate in USD.
- Matching thresholds is not a safety, legitimacy or quality assessment.
- Synthetic fixture rows are never linked to explorers.

### 2. Compare (Flagship application)

Cross-market comparison of two assets and a benchmark: normalized performance, relative returns, volatility, drawdown and correlation over a timeframe you choose.

`/foundry/play/2` · Studio: `/foundry/studio?template=2` · 3 sources, 23 graph nodes, 5 inputs

**Data sources**

- CoinGecko /coins/{id}/market_chart for asset A, asset B and the benchmark over the same timeframe, all in USD.

**Graph:** Each history → daily resample (last price per UTC day) → align pairs on shared days → rebase, returns, volatility, drawdown, correlation; relative returns use each asset against the benchmark.

**Calculations**

- Daily close = last observation of each UTC day; days without an observation are omitted, never filled.
- Normalized value = starting value × Pₜ ÷ P₀ from the first shared day.
- Return = (last − first) ÷ first over shared days; relative return = (A ÷ A₀) ÷ (B ÷ B₀) × 100 − 100.
- Volatility = sample standard deviation of daily log returns × √365 × 100.
- Drawdown = Pₜ ÷ running peak − 1; correlation = Pearson of daily log returns on shared days (≥ 10 pairs).

**Controls:** Asset A, asset B and benchmark (cryptocurrencies and tokenized gold); Timeframe (reloads history); Starting value (recomputes normalized values only).

**Customize in Studio**

- Edit the asset lists in the inputs, or bind histories to other CoinGecko ids.
- Change the resample interval (hour/day/week) on the resample nodes.
- Add a third asset by duplicating histA → dailyA → align → rebase.

**Limitations**

- Markets with different trading hours share fewer days; the coverage metric shows how many.
- Tokenized representations do not carry identical legal or economic rights.
- Volatility needs at least 10 regularly spaced returns; shorter windows show unavailable.

### 3. Liquidity Radar (Template)

Screen Solana pools by liquidity and turnover, with a threshold you control.

`/foundry/play/3` · Studio: `/foundry/studio?template=3` · 1 sources, 6 graph nodes, 1 inputs

**Data sources**

- Curated Solana pools snapshot (synthetic scenarios in demo mode).

**Graph:** pools → liquidity filter → turnover field → median and ranking → scatter and table.

**Calculations**

- Turnover = 24h volume ÷ liquidity, rounded to 2 decimals.
- Median turnover over qualifying pools.

**Controls:** Minimum liquidity.

**Customize in Studio**

- Change the filter formula or the ranking field.

**Limitations**

- Curated six-pool universe; switch the source to trending pools for live data.

### 4. Trend Lab (Template)

Price history, moving averages, realized volatility, drawdown and OHLC candles for the coin and window you pick.

`/foundry/play/4` · Studio: `/foundry/studio?template=4` · 2 sources, 6 graph nodes, 3 inputs

**Data sources**

- CoinGecko /coins/{id}/market_chart and /coins/{id}/ohlc for the chosen asset and window.

**Graph:** history → moving average, change, volatility, drawdown; volatility → threshold against your limit.

**Calculations**

- 7-observation simple moving average.
- Annualized realized volatility of log returns (365-day year).
- Drawdown from the running peak.

**Controls:** Asset; Window; Volatility alert limit.

**Customize in Studio**

- Change the moving-average window or add an EMA.

**Limitations**

- OHLC candles have no volume; history depth depends on the CoinGecko plan.

### 5. Portfolio (Template)

Read-only portfolio exposure: value holdings at current prices, see exposure by asset and sector, the stablecoin share and the weighted 24h return.

`/foundry/play/5` · Studio: `/foundry/studio?template=5` · 2 sources, 8 graph nodes, 1 inputs

**Data sources**

- Holdings: a static table (coin id, quantity, sector) the creator edits.
- Prices: CoinGecko /coins/markets for the held ids.

**Graph:** holdings + prices → positions (value, weight) → 24h returns and sectors joined → weighted return, sector exposure, stablecoin share.

**Calculations**

- Value = quantity × price; weight = value ÷ total of priced positions.
- Weighted 24h return = Σ weight × 24h change ÷ Σ weight.

**Controls:** Highlight level for large positions; Sortable positions table.

**Customize in Studio**

- Edit the holdings rows and sectors.
- Group by another field you add to the holdings.

**Limitations**

- Read-only: holdings are typed in; no wallet balances are read and nothing is traded.
- Positions without a price are excluded and counted.

### 6. Graveyard (Application with limited data)

Market lifecycle analysis: current activity of newly created Solana pools, and survival and liquidity retention on a labelled synthetic demonstration cohort.

`/foundry/play/6` · Studio: `/foundry/studio?template=6` · 2 sources, 18 graph nodes, 4 inputs

**Data sources**

- Live: GeckoTerminal new pools on Solana (created within 48 hours), first page.
- Demonstration: a synthetic cohort typed into a static dataset; every label says so.

**Graph:** Live: new pools → quiet (1h volume) and thin (liquidity) thresholds → counts. Demo: cohort → retention field → observed rows → active and retained thresholds → rates; grouped by launch cohort.

**Calculations**

- Retention = day-30 liquidity ÷ launch liquidity × 100.
- Survival (active) rate = pools with at least N trades on day 30 ÷ pools observed on day 30.
- Pools without a day-30 observation are excluded from rates, never counted as dead.

**Controls:** Quiet and thin thresholds (live); Active-trade and retention thresholds (demo); Sortable tables.

**Customize in Studio**

- Replace the static cohort with your own observations (fields: pool, cohort, liquidity_launch, liquidity_day30, trades_day30).
- Define "active" differently in the active and retained filters.

**Limitations**

- No historical pool liquidity is available from the connected APIs: survival analysis is a synthetic demonstration only.
- The live view covers the first provider page of pools created in the last 48 hours, not the whole market.
- Inactivity or lost liquidity is not evidence of fraud.

### 7. Parity (Application with limited data)

Compare tokenized representations of the same asset: current prices, liquidity and activity, and the historical price difference between two gold tokens, with every limitation stated.

`/foundry/play/7` · Studio: `/foundry/studio?template=7` · 4 sources, 7 graph nodes, 3 inputs

**Data sources**

- CoinGecko /coins/markets for PAX Gold and Tether Gold (price, volume, market cap).
- CoinGecko /coins/{id}/market_chart for both tokens (USD).
- CoinGecko /rwas/markets for tokenized stocks, commodities and ETFs.

**Graph:** Gold histories → daily resample → align → price difference (spread). Gold tokens → difference from an optional reference you enter. RWA list → type filter → sort.

**Calculations**

- Difference = (PAXG ÷ XAUT − 1) × 100 on days both observed; latest, mean and largest absolute value.
- Difference from reference = price ÷ your reference × 100 − 100 (unavailable when no reference is entered).

**Controls:** History window; Optional reference price; Tokenized asset type filter; Sortable RWA table.

**Customize in Studio**

- Swap the gold pair for any two CoinGecko ids that track the same asset.
- Add a third representation with another history and spread node.

**Limitations**

- No reference (spot/exchange) market data is available in FOUNDRY.
- Issuer metadata is not available from verified connected sources.
- A price difference is not a guaranteed arbitrage; representations confer different rights.

### 8. Runway (Template)

Treasury exposure and stablecoin runway: value holdings at current prices, split stablecoins from volatile assets and stress the volatile part.

`/foundry/play/8` · Studio: `/foundry/studio?template=8` · 2 sources, 10 graph nodes, 2 inputs

**Data sources**

- Holdings: a static table the creator edits (asset id, quantity, kind).
- Prices: CoinGecko /coins/markets for the held ids.

**Graph:** holdings + prices → portfolio value → kind joined back → stablecoin and volatile subtotals → runway formulas.

**Calculations**

- Stablecoin runway = stablecoin value ÷ monthly spending (assumes stablecoins hold their peg).
- Stressed runway = (stablecoins + volatile × (1 − stress)) ÷ monthly spending.

**Controls:** Monthly spending; Stress on volatile assets.

**Customize in Studio**

- Edit the holdings rows in the treasury source.
- Add a depeg stress for stablecoins with another formula.

**Limitations**

- Holdings are entered by hand; no wallet or custodian is read.
- Assumes current prices; no yield, vesting or liquidity costs.

### 9. Index (Template)

A configurable fixed-weight index of four assets, base 100, compared with Bitcoin, with its return, volatility and drawdown.

`/foundry/play/9` · Studio: `/foundry/studio?template=9` · 4 sources, 10 graph nodes, 1 inputs

**Data sources**

- CoinGecko /coins/{id}/market_chart for four assets.

**Graph:** four histories → daily resample → weighted index → return, volatility, drawdown, relative to Bitcoin.

**Calculations**

- Index = Σ wᵢ·Pᵢ,ₜ ÷ Pᵢ,₀ × 100 ÷ Σ wᵢ from the first shared day (fixed weights, no rebalancing).

**Controls:** Window.

**Customize in Studio**

- Change components by editing the history sources and the weights on the "basket" node.

**Limitations**

- Fixed weights drift with prices; days missing any component are omitted.

### 10. Market Story (Template)

A data-backed publication: a short Solana market story whose every number is computed live from the graph.

`/foundry/play/10` · Studio: `/foundry/studio?template=10` · 4 sources, 6 graph nodes, 1 inputs

**Data sources**

- CoinGecko /coins/markets (SOL), /coins/{id}/market_chart (SOL and BTC), /coins/categories.

**Graph:** asset + histories + categories → change, drawdown, relative return, activity change, sector leaders → text components that insert values with {{@node.port}}.

**Calculations**

- Window move = (last − first) ÷ first of the price series.
- Relative to Bitcoin and drawdown as in Compare.

**Controls:** Story window.

**Customize in Studio**

- Edit the paragraphs: {{@node}} and {{@node.port}} insert any scalar result.
- Swap SOL for another asset in the three data sources.

**Limitations**

- Text is templated, not generated: the creator writes every sentence.

### 11. Execution (Template)

Market liquidity comparison for a trade size: which Solana pools for a token have the reserves to absorb it, by an estimated price impact.

`/foundry/play/11` · Studio: `/foundry/studio?template=11` · 1 sources, 5 graph nodes, 2 inputs

**Data sources**

- GeckoTerminal top pools on Solana (via the CoinGecko API), first page.

**Graph:** top pools → pools whose name contains the token → estimated impact field → sort.

**Calculations**

- Estimated impact = size ÷ (liquidity ÷ 2 + size) × 100: a constant-product swap of `size` into one side holding half the reserves.

**Controls:** Token; Trade size.

**Customize in Studio**

- Use a different impact model in the "impact" map node.
- Add trending or new pools with select_dataset.

**Limitations**

- No executable quotes are available; this compares reported liquidity only.
- Matching by pool name can include unrelated tokens with similar symbols.
