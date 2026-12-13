// Captures the submission screenshots against a running server with a CoinGecko key (live data).
// Not part of the test suite: run on demand with `npx playwright test -c playwright.capture.config.ts`.
// It builds the demo app, publishes it, opens it in a separate session, remixes it as a second creator
// and shows the original unchanged. Sign-in uses throwaway test wallets generated in this process, so
// it adds two test creators and two published apps to the server's storage.
import {test, expect, type Page} from '@playwright/test';
import {publishApp, signIn} from './fixtures.ts';

const DIR = 'docs/screenshots';
// Transitions are finished first, so a tab switch never shows half-faded.
const shot = (page: Page, name: string) => page.screenshot({path: `${DIR}/${name}.png`, animations: 'disabled'});

const spec = (threshold: number) => ({
  type: 'foundry', version: 3, title: 'Liquidity Floor',
  description: 'Solana pools whose liquidity clears a floor you set. Move the slider to see how many pools remain and how deep they are.',
  author: 'Independent creator', theme: 'violet',
  sources: [{id: 'pools1', type: 'data.pools', config: {source: 'trending'}}],
  inputs: [{id: 'minLiquidity', label: 'Minimum liquidity (USD)', kind: 'number', unit: 'USD', initial: threshold, min: 0, max: 2_000_000, step: 10_000}],
  graph: [
    {id: 'filterCompare1', type: 'filter_compare', inputs: {rows: 'pools1', threshold: '$minLiquidity'}, config: {field: 'liquidity', op: '>='}},
    {id: 'aggregate1', type: 'aggregate', inputs: {rows: 'filterCompare1'}, config: {fn: 'count', field: 'id'}},
    {id: 'allPools', type: 'aggregate', inputs: {rows: 'pools1'}, config: {fn: 'count', field: 'id'}},
  ],
  ui: {type: 'grid', id: 'root', children: [
    {type: 'metric', id: 'metric1', title: 'Pools above your liquidity floor', value: 'aggregate1', total: 'allPools'},
    {type: 'slider', id: 'slider1', var: 'minLiquidity'},
    {type: 'bar', id: 'bar1', title: 'Liquidity of matching pools (USD)', rows: 'filterCompare1', value: 'liquidity', label: 'name'},
    {type: 'table', id: 'table1', title: 'Matching pools', rows: 'filterCompare1'},
  ]},
});

test('live submission screenshots', async ({page, browser, request}) => {
  test.setTimeout(180_000);
  const health = await (await request.get('/api/market/health')).json() as {configured: boolean; status: string};
  expect(health.configured, 'the server needs CG_API_KEY for live screenshots').toBe(true);

  // Thresholds from today's live pools: start low, then move to the median so the change is visible.
  const pools = await (await request.get('/api/market/datasets/onchain.trending_pools?mode=live')).json() as {data: {dataset: {rows: {liquidity: number | null}[]}}};
  const liq = pools.data.dataset.rows.map(r => r.liquidity ?? 0).sort((a, b) => a - b);
  const median = Math.round((liq[Math.floor(liq.length / 2)] ?? 0) / 10_000) * 10_000;

  // 01: FOUNDRY's first-party applications.
  await signIn(page);
  await page.goto('/foundry/#originals');
  await expect(page.locator('#originals')).toBeInViewport();
  await shot(page, '01-first-party-apps');

  // 02: the app's logic graph in Studio, with live data in the Data inspector.
  await page.goto('/foundry/studio');
  await page.locator('#import-app').setInputFiles({name: 'liquidity-floor.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(spec(100_000)))});
  await expect(page).toHaveURL(/studio\?project=/);
  await page.locator('#data-mode').selectOption('live');
  await page.getByRole('tab', {name: 'Data inspector'}).click();
  await page.locator('#data-node').selectOption('pools1');
  await expect(page.locator('#panel-body')).toContainText(/GeckoTerminal|CoinGecko/, {timeout: 20_000});
  await shot(page, '02-studio-logic-graph');

  // 03: preview after moving the threshold to today's median liquidity.
  await page.getByRole('tab', {name: 'Preview'}).click();
  const metric = page.locator('#canvas [data-cid="metric1"] .metric');
  await expect(metric).toHaveText(/^\d+$/, {timeout: 20_000});
  await page.locator('#canvas [data-cid="slider1"] input').fill(String(median));
  const above = liq.filter(l => l >= median).length;
  await expect(metric).toHaveText(String(above));
  await shot(page, '03-studio-preview-threshold');

  const href = await publishApp(page);
  const slug = href.split('/').pop()!;
  const before = await (await request.get(`/api/apps/${slug}`)).json() as {version: {number: number; summary: {contentHash: string}}};

  const visitor = await browser.newContext({viewport: {width: 1440, height: 900}});
  try {
    // 04: the published app in a separate session (no shared storage or cookies), on live data.
    const pub = await visitor.newPage();
    await pub.goto(href);
    await expect(pub.getByTestId('attribution')).toContainText('Powered by CoinGecko API', {timeout: 20_000});
    await expect(pub.locator('#experience [data-cid="metric1"] .metric')).toHaveText(/\d/);
    await shot(pub, '04-public-app-other-session');

    // 05: a second creator remixes it and changes the metric title.
    await signIn(pub);
    await pub.goto(href);
    await pub.getByRole('button', {name: 'Remix in Studio'}).click();
    await expect(pub).toHaveURL(/studio\?project=/);
    await pub.getByRole('tab', {name: 'Design'}).click();
    await pub.locator('#canvas [data-cid="metric1"]').click();
    await pub.locator('#props [data-path$=".title"]').fill('Deep pools only');
    await pub.locator('#props [data-path$=".title"]').press('Tab');
    const remixHref = await publishApp(pub);
    await pub.goto(remixHref);
    await expect(pub.locator('.app-head')).toContainText('remix of Liquidity Floor v1');
    await expect(pub.getByTestId('attribution')).toContainText('Powered by CoinGecko API', {timeout: 20_000});
    await shot(pub, '05-remix-published');

    // 06: the original is unchanged (same version and content hash), with its data sources open.
    const after = await (await request.get(`/api/apps/${slug}`)).json() as typeof before;
    expect(after.version.number).toBe(before.version.number);
    expect(after.version.summary.contentHash).toBe(before.version.summary.contentHash);
    await pub.goto(href);
    await expect(pub.locator('#experience [data-cid="metric1"] h3')).toHaveText('Pools above your liquidity floor');
    await expect(pub.getByTestId('attribution')).toContainText('Powered by CoinGecko API', {timeout: 20_000});
    await pub.getByTestId('data-sources').locator('summary').click();
    await pub.getByTestId('data-sources').scrollIntoViewIfNeeded();
    await shot(pub, '06-original-unchanged-provenance');
  } finally { await visitor.close(); }
});
