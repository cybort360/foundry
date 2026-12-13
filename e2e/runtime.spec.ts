// The declarative runtime in a real browser.
//
// Acceptance: a creator defines a data source, connects a financial transformation, adds a
// user-controlled threshold, renders a filtered chart and changes the threshold during execution;
// the chart and calculated metrics update correctly. Built only through the studio's forms.
import {test, expect, publishApp, signIn} from './fixtures.ts';

// Curated Solana pools (demo fixture, normal scenario): 24h volume ÷ liquidity per pool.
// SOL/USDC 5.76×, BONK/SOL 8.39×, WIF/SOL 14.61×; the other three are below 5×.
test('acceptance: source → financial transformation → threshold → filtered chart, built in the studio and changed live', async ({page}) => {
  await signIn(page);
  await page.goto('/foundry/studio?blank=1');
  const props = page.locator('#props'), canvas = page.locator('#canvas');
  // 1. Data source, 2. financial transformation (24h volume ÷ liquidity), 3. a threshold filter on it.
  await page.locator('[data-lib="preset:solana-pools"]').click();
  await page.locator('[data-lib="node:liquidity_ratio"]').click();
  await expect(props.locator('[data-path="graph.0.inputs.rows"]')).toHaveValue('pools1');
  await props.locator('[data-path="graph.0.config.numerator"]').selectOption('volume');
  await props.locator('[data-path="graph.0.config.denominator"]').selectOption('liquidity');
  await page.locator('[data-lib="node:filter_compare"]').click();
  await props.locator('[data-path="graph.1.config.field"]').selectOption('turnover');
  await page.locator('[data-lib="node:aggregate"]').click();

  // 4. Filtered chart, a metric bound to the count, and a slider driving the threshold.
  await page.getByRole('tab', {name: 'Design'}).click();
  await page.locator('[data-lib="comp:slider"]').click();
  await props.getByLabel('Drives calculation input').selectOption('filterCompare1|threshold');
  await page.locator('[data-lib="comp:bar"]').click();
  await props.locator('select[data-path$=".value"]').selectOption('turnover');
  await page.locator('[data-lib="comp:metric"]').click();
  await expect(page.locator('#diagnostics')).toContainText('No problems');
  await page.getByRole('tab', {name: 'Preview'}).click();
  const slider = canvas.locator('[data-cid="slider1"] input');
  const metric = canvas.locator('[data-cid="metric1"] .metric'), bars = canvas.locator('[data-cid="bar1"] .chartrow');
  await slider.fill('5');
  await expect(metric).toHaveText('3');
  await expect(bars.locator('span:first-child')).toHaveText(['SOL / USDC', 'BONK / SOL', 'WIF / SOL']);
  await expect(bars.first().locator('span').last()).toHaveText('5.76×');

  // 5. Change the threshold during execution: chart and metric update, no source reload.
  const requests: string[] = [];
  page.on('request', r => { if (r.url().includes('/api/market')) requests.push(r.url()); });
  await slider.fill('10');
  await expect(metric).toHaveText('1');
  await expect(bars.locator('span:first-child')).toHaveText(['WIF / SOL']);
  await slider.fill('0');
  await expect(metric).toHaveText('6');
  expect(requests, 'threshold changes recompute without reloading data').toEqual([]);
  // The debugger shows the incremental pass: the filter and the count, never the source.
  await page.getByRole('button', {name: 'Inspect results', exact: true}).click();
  await page.getByRole('tab', {name: 'Debugger'}).click();
  await expect(page.locator('.passes li').first()).toContainText('2 recomputed');
  await expect(page.locator('.passes li').first()).not.toContainText('pools1');

  // Published, the same specification runs for viewers with the same behaviour.
  await page.getByLabel('Application name').fill('Turnover screen');
  await page.goto(await publishApp(page));
  const live = page.locator('#experience');
  await live.locator('[data-cid="slider1"] input').fill('8');
  await expect(live.locator('[data-cid="metric1"] .metric')).toHaveText('2');
  await expect(live.locator('[data-cid="bar1"] .chartrow')).toHaveCount(2);
  await expect(page.locator('#versions')).toContainText('v1');
});

test('controls, events, tabs and conditional components update only what changed', async ({page}) => {
  await page.goto('/foundry/play/4'); // Trend Lab
  const app = page.locator('#experience');
  const vol = app.locator('[data-cid="volCard"] .metric');
  await expect(vol).toHaveText(/%$/);
  const before = await vol.textContent();
  // Changing the window reloads history (a bound data parameter) and recomputes the series.
  await app.getByLabel('Window').selectOption('90');
  await expect(vol).not.toHaveText(before!);
  // The volatility alert follows a slider through a threshold node.
  await expect(app.locator('[data-cid="volAlert"] .indicator')).toHaveAttribute('data-state', 'false');
  await app.getByLabel('Volatility alert above (%)').fill('10');
  await expect(app.locator('[data-cid="volAlert"] .indicator')).toHaveAttribute('data-state', 'true');
  // Tabs switch panels; candlesticks render from genuine OHLC candles.
  await expect(app.locator('.candle').first()).toBeHidden();
  await app.getByRole('tab', {name: 'Candles'}).click();
  await expect(app.locator('.candle').first()).toBeVisible();
  await expect(app.getByRole('tab', {name: 'Candles'})).toHaveAttribute('aria-selected', 'true');

  await page.goto('/foundry/play/1'); // Scout: a computed condition drives conditional visibility
  await expect(page.locator('[data-cid="none"]')).toBeHidden();
  await page.getByLabel('Minimum liquidity (USD)').focus();
  await page.keyboard.press('End');
  await expect(page.locator('[data-cid="none"]')).toBeVisible();
  await expect(page.locator('[data-cid="matchingCard"] .metric')).toHaveText('0');
});

test('a slider keeps focus while dragging because only dependent components are patched', async ({page}) => {
  await page.goto('/foundry/play/1'); // Scout
  const slider = page.getByLabel('Minimum liquidity (USD)');
  await slider.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(slider).toBeFocused();
  await expect(page.locator('[data-cid="liquiditySlider"] output')).toHaveText('$150,000');
  await expect(page.locator('[data-cid="matchingCard"] .metric')).toHaveText('2');
  for (let i = 0; i < 63; i++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-cid="liquiditySlider"] output')).toHaveText('$780,000');
  await expect(page.locator('[data-cid="matchingCard"] .metric')).toHaveText('1');
  await expect(slider).toBeFocused();
});
