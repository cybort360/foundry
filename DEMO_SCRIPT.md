# Foundry demo script

Built by Octane, @OctaneXyz. Narrated product walkthrough, under three minutes.

The recording uses an isolated local copy of the same application with real CoinGecko data. The landing example is explicitly synthetic. Creator authentication uses an ephemeral demonstration wallet and no transactions. Temporary recording data is removed after the take.

## 00:00 Build your own market tools

Foundry is a visual studio for market applications. I built Foundry as a solo project. Start with a market question, connect data and calculations, then publish an interactive app. The landing example is labelled synthetic. Next, I will use live data.

## 00:17 Live CoinGecko data

Explorer connects to CoinGecko through the server. Here are live Bitcoin and Solana market observations. The preview includes field names, units, retrieval time and provider attribution. The API key stays on the backend, alongside caching and request limits.

## 00:33 Start with a working Solana screen

In Studio, I choose the Solana pool starter. This is an editable application, rather than a screenshot or fixed dashboard. I name the project, switch from synthetic data to live, and load Solana pools through CoinGecko's on-chain API.

## 00:49 Inspect the calculation graph

Logic shows how the application works. The pool source feeds a liquidity filter. Results are ranked by trading volume, and a separate calculation counts matching pools. Inputs and connections have types. Validation identifies problems before publication.

## 01:05 Edit the interface

Design contains the interface components. I select the table and change its title to Solana pool shortlist. Charts, tables and controls bind to the graph. The same project has Logic, Design and Preview views, so editing keeps the data and interface connected.

## 01:22 Viewer controls drive the results

In Preview, I raise the minimum liquidity. The chart and table follow the threshold. Changing this input recalculates dependent results without making a fresh provider request. Source attribution stays visible. I also save a private account draft, separate from the browser's local copy.

## 01:40 Publish a working version

Publishing runs server validation and creates an immutable version. Creator access uses a Solana wallet message signature. This recording uses an isolated demonstration wallet, without sending a transaction. I open the published app and change the liquidity control as a viewer.

## 01:57 Remix with attribution

Remix opens an editable copy of the published version. I change the title and publish the copy. Foundry records the parent version and creator attribution. The original app keeps its existing version. Published configurations, version history and source context stay inspectable.

## 02:15 Foundry by Octane

Foundry combines live CoinGecko data, Solana creator identity and a visual application editor. Built by Octane, at Octane X Y Z. Try the deployed app, open a starter, and build your own market tool.

## Upload details

Title: Foundry | Build and publish market-data apps with CoinGecko and Solana

Builder: Octane (@OctaneXyz)

Application: https://foundry-standalone.vercel.app/foundry

Source: https://github.com/cybort360/foundry

Upload the MP4 to YouTube, Loom or X with viewing enabled for anyone with the link. Add the resulting URL to the hackathon form.
