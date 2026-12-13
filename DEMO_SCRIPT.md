# FOUNDRY: three-minute demo script

Goal: build and publish a working app on camera, then show it remixed without touching the original.
Every step below was performed on 2026-12-11 in the Studio UI and again by `e2e/studio-workflow.spec.ts`.

## Before recording

- `.env` has `CG_API_KEY` and `CG_TIER=analyst`. Restart, and check that `/api/market/health` says `healthy` with tier `analyst`. Apps then open on live data.
- Studio's preview starts on **Synthetic** so editing doesn't spend credits. Switch its **Data** menu to **Live** before recording.
- Browser window **≥ 1440 px wide** (the Studio toolbar fits one row there). Sign in with a Solana wallet first, so publishing is one click.
- Open two windows: the main one, and a private window for the "someone else" scenes.
- Close other tabs, hide bookmarks, zoom 100 %.

## Script

| Time | Screen | Do | Say |
|---|---|---|---|
| 0:00–0:15 | Landing `/foundry` | Scroll to first-party apps | "Market dashboards answer someone else's question. FOUNDRY lets you build the one you have, from CoinGecko and Solana data, with no code." |
| 0:15–0:30 | Scout `/foundry/play/1` | Move a control; open **Data sources & methodology** | "This is a first-party app. Every number says where it came from, when, and how it was calculated." |
| 0:30–0:45 | Studio → **New blank application** | Drag **Solana trending pools** onto the canvas | "A blank app. I start with Solana trending pools from CoinGecko's on-chain API." |
| 0:45–1:10 | Logic | Add **Threshold filter**, set field to *liquidity*. Add **Input variable** "Minimum liquidity (USD)", drag its output to the filter's threshold. Add **Aggregate → count** | "Keep pools above a liquidity floor. The floor is an input the viewer controls, wired straight into the calculation. Then count what survives." |
| 1:10–1:35 | Design | Add a metric (count) and set its **Out of** to a count of all pools; add a slider (set the input to show as **US dollars**), a bar chart of liquidity and a table. Pick an accent | "Components bind to the graph's outputs: eleven of twenty pools, in dollars. The problems panel says the app compiles." |
| 1:35–1:55 | Preview | Drag the slider from 100k to 650k | "Moving the floor recomputes two nodes, in under a millisecond, with no new API calls. Count, chart and table all follow." |
| 1:55–2:15 | **Publish…** | Checklist passes → **Publish immutable version** → open the public page | "Publishing validates on the server with the same compiler and freezes this version with a content hash." |
| 2:15–2:40 | Private window | Paste the URL, move the slider, press **Remix in Studio**, change the metric title, publish | "Someone else opens it, uses it and remixes it. Their copy records its lineage: remix of … v1." |
| 2:40–2:55 | Original URL | Reload the original | "The original is untouched: same version, same hash. Remixes can't change it." |
| 2:55–3:00 | `/foundry/solana` | Click the **USDC mint** example (mainnet `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) | "Creators sign in with Solana, and on-chain data sits next to CoinGecko's. Build the question you actually have." |

## If something fails on camera

- **Live data unavailable:** the app says so with the provider's error and never substitutes fake numbers. Switch the data mode to *Synthetic* and say it is synthetic.
- **No wallet extension:** publishing needs one. Record publishing from the signed-in window.
- **Rate-limited:** the app serves the last good data, labelled stale with its age. Say so.

## Claims not to make

Do not mention users, revenue, partnerships, or "first platform of its kind". Do not say the data is live unless the
attribution line shows "Powered by CoinGecko API" with a retrieval time.
