# FOUNDRY development handoff

> v0.3 status: most of prompts 1, 3 and 4 below are implemented. See BUILD_STATUS.md for what is verified and what is still open
> (live CoinGecko, real wallets, on-chain anchoring, deployment, CI run).

## Manual acceptance checks

- FOUNDRY: open all three templates; create a blank app; add/remove filters and components; verify metrics against the rows; publish and remix. Try invalid ranges and missing API key. Check touch/keyboard navigation and no overflow.
- Add authorized CoinGecko key, restart, verify live rows and the Solana trending pool sample. Confirm retrieval timestamp and provider attribution. Check failure path with a bad key; never display synthetic values as live.

## Coding-agent prompt 1 — Harden this alpha

Read README, source and tests. Preserve existing product routes and declarative schemas. Run the tests and actual browser smoke tests in Playwright. Fix issues, add regression tests, validate all data returned by providers, add per-source error backoff and API budget limits, bound request sizes and cache, expose source timestamps/staleness, and add typed schemas. Do not invent live data or claim untested integrations work. Keep demo and live modes clearly separated. Return exact test outputs and a list of unresolved issues.

## Prompt 3 — FOUNDRY application engine

Build a visual component canvas and a validated typed dependency graph. Add user-controlled inputs, reusable transforms, relative comparisons, temporal series, layout and conditional views, multiple compatible data sources, charts, provenance inspector and version diffs. Make Pulse, Scout and Compare actual reusable specs; use real data when configured and clear fixtures otherwise. Keep user-provided code disabled. Add draft persistence, accessible responsive public apps and tests. Don't publish arbitrary raw market data externally or sell API access.

## Prompt 4 — Deployment and safety

Move persistence to PostgreSQL with migrations, authenticated creator accounts, project ownership, immutable version records, parent attribution, rate limits, moderation and deletion procedures. Deploy this standalone product independently. Add secure Solana wallet authentication if appropriate and meaningful on-chain provenance without raw data commitments that violate licensing. Use devnet only if adding optional creator tips. Add CI, integration and E2E coverage, logs, monitoring and provider budget controls. Verify data license and hackathon shared-infrastructure eligibility before public commercialization/submission. Document actual deployment URLs only after deployment succeeds.

## Submission demo

FOUNDRY: create a blank app, connect a Solana pool source, filter liquidity, add metric/chart/table, publish, remix and demonstrate the original version is unchanged. Show evidence of actual live API responses when tested.


Disclose the original shared foundation and independently verify eligibility. Never present synthetic data as live.

## v0.4: market intelligence layer (2026-12-10)

Reference: docs/MARKET_DATA.md. Manual acceptance checks once a CoinGecko key is available:

1. Set `CG_API_KEY` and `CG_TIER` to the real plan. Open `/foundry/explorer`. Live and historical modes should be enabled.
2. Preview `coins.markets`, `coins.market_chart` (30 days), `onchain.trending_pools` and `rwas.markets`. Check that the values look plausible and that the attribution reads "Data provided by CoinGecko".
3. Confirm the pool OHLCV timestamp convention (open or close) and the Demo pool-history window. Both are assumptions in `catalog.ts`.
4. Use a wrong key: expect `provider_auth_failed`, and `/api/market/health` should show `down`.
5. Optional: set `CG_WEBSOCKET=true` on a Basic+ plan and request `stream.simple_price`.
6. Review the CoinGecko licence for your commercial use before public launch.

## v0.5: declarative application runtime (2026-12-10)

Reference: docs/RUNTIME.md. Manual checks:

1. `/foundry/studio?blank=1`: add a Solana pools source, a Liquidity ratio step (volume ÷ liquidity), an input, a Filter
   `turnover >= $threshold1`, an Aggregate, then a Bar chart, Metric and Slider. Move the slider. The chart and metric should update,
   and the Execution inspector should show only the downstream nodes recomputed.
2. Type a wrong field into a formula. The error should appear next to the field and on the graph node, and Publish should be disabled.
3. `/foundry/play/4` (Trend Lab): change the coin and window, open the Candles tab, lower the volatility alert.
4. With a CoinGecko key, switch Trend Lab and Portfolio Check to live and confirm history and OHLC load (untested so far).
5. Open an old v0.2 publication. It should run, say "upgraded to v3 at run time", and remix into the new studio.

Remaining ideas: a drag-and-drop graph canvas, more chart options (axes, log scale), per-app scheduled refresh on the
server, and sharing compiled plans across viewers.
