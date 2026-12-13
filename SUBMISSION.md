# Foundry submission

Solo builder: Octane, [@OctaneXyz](https://x.com/OctaneXyz).

## Public GitHub repository

https://github.com/cybort360/foundry

## Deployed application

https://foundry-standalone.vercel.app/foundry

Live data Explorer: https://foundry-standalone.vercel.app/foundry/explorer

## Demo video

The narrated MP4 is prepared locally for upload by Octane. Add the public or unlisted YouTube, Loom or X link after upload. Maximum submission length: three minutes.

## Project name and one-line pitch

Foundry: Build and publish interactive market-data apps without writing code, powered by CoinGecko and Solana.

## What role does CoinGecko API play in your project?

CoinGecko supplies Foundry's live market data, including coin prices, market metrics and Solana DEX pools. Users turn these datasets into charts, tables, filters and calculations through a visual editor. Server-side requests protect the API key and apply caching, request limits and provider attribution. Live coin and pool data are verified on the deployed app.

## How does your project use Solana?

Foundry uses Solana wallet signatures to authenticate creators and associate accounts with their wallets. Users build Solana pool screens using CoinGecko's on-chain data. A Solana RPC inspector supports read-only inspection of accounts, tokens and transactions. Optional transaction features target devnet. Mainnet payments are disabled.

## Team members' X handles

@OctaneXyz, sole builder.

## Feedback on building with CoinGecko API

Combining coin markets and on-chain pool data supports several analysis workflows through one integration. More consistent field names, units and timestamps across endpoints would simplify normalization. Clearer endpoint-level plan requirements and historical coverage would help developers explain data availability to users.

## Anything else?

Try Foundry at https://foundry-standalone.vercel.app/foundry. The deployed app supports visual editing, private drafts, publishing, version history and remix attribution. Documentation, a walkthrough and a collapsible FAQ are included.

## Verification

The current local publication check passed 250 unit tests and 54 Chromium browser checks. Earlier creator checks passed across Chromium, Firefox and WebKit. PostgreSQL storage and credit tests passed against an isolated database. Hosted checks verified secure wallet sessions, saved drafts, publication, separate visitor access, live coin and pool data, and Explorer attribution. See [BUILD_STATUS.md](BUILD_STATUS.md) and [hosted verification](docs/hosted-verification.json).

## Implementation boundaries

- Landing examples use labelled synthetic fixtures. Explorer opens in Live when the provider is configured. Studio exposes its data mode explicitly.
- Real-money payments and provider WebSocket streaming are disabled in production.
- Creator versions store application configuration, rather than frozen provider data.
- API keys, local storage and deployment credentials are excluded from the repository.
- The finished video records a local copy of the app with live CoinGecko data and an isolated Solana signing account. No transactions are sent. The recording account is removed after the take.

## Origin and eligibility

Foundry began inside FORGE, a shared developer alpha which also produced MOD. Foundry is now an independent repository without a runtime dependency on FORGE or MOD. The earlier eligibility questions about shared origin and work completed since 1 December have not been resolved by publishing this repository. Confirm eligibility with the organizers before submitting, and document dates from reliable history rather than copied file timestamps.
