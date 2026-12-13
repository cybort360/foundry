# Data licensing and marketplace review

Reviewed 2026-12-11 against CoinGecko's **API Terms of Service** (latest version 5 Sept 2025) and the
**Website Terms of Use** (12 Aug 2025), which the API terms incorporate.

This is an engineering reading of the terms, not legal advice. Plan-specific commercial scope is on
CoinGecko's pricing page, which was not reviewed, and neither was the attribution guide at
brand.coingecko.com. **Status: clarification needed before a public, commercial launch** (see "Open questions").

## How FOUNDRY uses CoinGecko data

- The server calls the CoinGecko API with the operator's key. Browsers and published apps never see
  the key or call CoinGecko directly.
- Responses live only in the server's **in-memory** cache:
  - entries are refreshed when their TTL expires (60 s by default for latest data);
  - when CoinGecko is unavailable, a cached copy is served only up to **24 h** old (`MAX_DATA_AGE_MS`), and it is labelled stale;
  - nothing from CoinGecko is written to PostgreSQL. The database holds app specs, structural summaries, accounts and credit counters.
- Visitors see data **inside FOUNDRY applications**:
  - values, charts, and metrics computed from the data (returns, volatility, correlation, drawdowns, indices);
  - every app shows an attribution line, and synthetic fixtures are labelled as not CoinGecko data.
- **No raw-data export.** Studio "Export" writes the application spec only (`exportEnvelope`). It holds
  creator-authored configuration and never loaded data. There is no CSV download, no data API for
  third parties, and no endpoint that relays arbitrary CoinGecko paths.

## Clause by clause

| Term | Requirement | FOUNDRY | Status |
|---|---|---|---|
| API 4.3 Attribution | "Powered by CoinGecko", prominent, legible, at least font size 10 | Attribution line beside the data: "Data provided by CoinGecko · Powered by CoinGecko API", linked. Now 14 px (10.5 pt). Shown only when CoinGecko data is on screen. | Meets the text as read. Check against the brand attribution guide. |
| API 4.4 Brand | No implied endorsement; follow the brand guide | No CoinGecko logo or endorsement language | Meets |
| API 4.1.6 No resale or syndication of **API access** | Cannot sell, sublicense or redistribute access | No proxy, no data API, no key sharing. Visitors only see app outputs. | Likely meets. **Confirm** that creator-built public apps count as "your Application". |
| API 4.1.6 Charging | May charge for products that incorporate the API | Marketplace is devnet-only. No real charges. | n/a today |
| API 4.1.7 Ads | No Data in ads or ad targeting | No ads | Meets |
| API 6.1 Caching | Discouraged; if cached, refresh at least every 24 h, secure it, delete on termination | In-memory only, served at most 24 h old, gone on restart | Meets |
| API 6.2 Storing and deriving | No storing or **deriving** from Data except as permitted | Metrics are computed on request and not stored. Derived values are shown. | **Unclear.** See Q1. |
| Website 4.4 No "index" | No index built from Content | `rebase` scales each price series to 100. The `index` node lets a creator build a **fixed-weight basket at base 100**, shown inside their app; templates such as "Index" use it. It is not published as a standalone index product or feed. | **Unclear, closest to a conflict.** See Q2. If the answer is no, disable `index` for CoinGecko-sourced series. |
| API 7.1 End-user terms | Products offered to others need a user agreement naming the API as CoinGecko's property and disclaiming its liability | **FOUNDRY has no published end-user terms** | **Release blocker** |
| API 4.2 Limits | Do not exceed or circumvent plan limits | Per-minute ceiling, daily and monthly credit caps (shared in PostgreSQL), cache and de-duplication | Meets |
| API 8.1 Security | Robust security; report breaches | See [SECURITY.md](../SECURITY.md) | Meets, as far as tested |

## Kept disabled (and how it is enforced)

- **Unrestricted API access:** creators pick catalog datasets, and the server builds requests. There is no URL parameter. Tested in `market-service.test.ts` ("no raw proxy").
- **Raw-data resale and exports:** no export of loaded data exists. Spec export only.
- **Incompatible commercialization:** mainnet payments are refused at startup. Devnet only, labelled as a demonstration.
- **Live data on the public deployment:** off until a key and plan are chosen (`CG_API_KEY` unset → fixtures, labelled synthetic).

## Open questions for CoinGecko

Send these through support (https://support.coingecko.com/hc/en-us/requests/new). The operator should
send them; FOUNDRY's developers have not contacted CoinGecko.

> Subject: API licensing question: no-code app builder showing CoinGecko data
>
> We operate FOUNDRY, a web platform where creators assemble market dashboards from a fixed catalog of
> CoinGecko endpoints. Our server calls the API with our own key and caches responses in memory for at
> most 24 hours. Visitors see values, charts and computed metrics (percentage change, volatility,
> correlation, drawdown, prices rebased to 100, and creator-defined fixed-weight baskets at base 100) with "Powered by CoinGecko" attribution. We offer no data
> export, no data API and no key sharing. Which plan covers this use, and can you confirm:
> 1. Computed metrics shown on screen and not stored are permitted (API Terms 6.2, "derive")?
> 2. Are on-screen comparisons that rebase assets to 100, and creator-defined fixed-weight baskets at
>    base 100 shown inside an app (not distributed as an index product), permitted under Website Terms 4.4?
> 3. Public applications built by our creators on our platform count as our "Application" under 3.1, and
>    are not "syndicating access" under 4.1.6?
> 4. If creators later charge for apps (paid listings), are additional terms or an Executed Agreement needed?
> 5. Does your attribution guide require a logo or specific placement beyond 4.3?

## Marketplace review

- **Mode:** `off` by default. `devnet-demo` writes simulated records only. `devnet` moves devnet SOL with wallet-signed, server-verified transfers. `mainnet` is refused at startup.
- **Enforcement:** `payment_records` must have `network = 'devnet'`, enforced by a database check, and are append-only (trigger).
- **Labelling:** the UI labels every price and payment as a devnet demonstration.
- **Before real payments, still needed:**
  - custody and signing review;
  - refunds and chargebacks;
  - tax and money-transmission obligations;
  - creator payout terms;
  - marketplace terms of sale;
  - CoinGecko answers to Q3 and Q4.
- **Licenses:** creators choose a license per application. Remixes respect "Allow remixes", `ALL-RIGHTS-RESERVED` and share-alike (`docs/ECOSYSTEM.md`). These cover creator-authored specs only, never provider data.

## Release blockers from this review

1. Publish end-user terms (API 7.1), written by counsel. Do not use generated legal text.
2. Get CoinGecko's answers to Q1 to Q3 and choose a plan, before turning on live data on a public deployment.
