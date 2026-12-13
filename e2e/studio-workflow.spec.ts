// Acceptance workflow for FOUNDRY Studio, performed only through the visual builder:
//  1 create a blank application · 2 select Solana market data · 3 add filtering and calculations ·
//  4 add an interactive slider · 5 connect the slider to the filter · 6 add a chart and a table ·
//  7 customize the interface · 8 preview it · 9 change inputs and verify the runtime ·
//  10 publish · 11 open the public application in a separate browser session.
//
// Curated Solana pools (synthetic fixture, normal scenario): liquidity per pool
// 200,299 · 449,709 · 800,522 · 233,070 and two pools below 150,000.
import {test, expect, publishApp, signIn} from './fixtures.ts';


test('acceptance: build, preview, publish and open a Solana pool screen without code', async ({page, browser}) => {
  test.setTimeout(120_000);
  await signIn(page); // publishing (step 10) requires a creator account
  // 1. Create a blank application from the project launcher.
  await page.goto('/foundry/studio');
  await page.getByRole('link', {name: 'New blank application'}).click();
  await expect(page).toHaveURL(/\/foundry\/studio\?project=[\w-]+$/);
  await expect(page.getByRole('tab', {name: 'Logic'})).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.flow-empty')).toBeVisible();
  const props = page.locator('#props');

  // 2. Select Solana market data: drag it from the library onto the logic canvas.
  await page.locator('[data-lib="preset:solana-pools"]').dragTo(page.locator('.react-flow__pane'), {targetPosition: {x: 160, y: 140}});
  await expect(page.locator('[data-flow-node="pools1"]')).toBeVisible();
  await expect(props.getByRole('heading', {name: 'Token pools'})).toBeVisible();

  // 3. Filtering and calculations: a threshold filter on liquidity, a turnover ratio and a count.
  await page.locator('[data-lib="node:filter_compare"]').click();
  await expect(page.locator('[data-flow-node="filterCompare1"]')).toBeVisible();
  await expect(props.locator('[data-path="graph.0.inputs.rows"]')).toHaveValue('pools1');
  await props.locator('[data-path="graph.0.config.field"]').selectOption('liquidity');
  await page.locator('[data-lib="node:liquidity_ratio"]').click();
  await expect(props.locator('[data-path="graph.1.inputs.rows"]')).toHaveValue('filterCompare1');
  await props.locator('[data-path="graph.1.config.numerator"]').selectOption('volume');
  await props.locator('[data-path="graph.1.config.denominator"]').selectOption('liquidity');
  await page.locator('[data-lib="node:aggregate"]').click();
  await expect(props.locator('[data-path="graph.2.inputs.rows"]')).toHaveValue('liquidityRatio1');
  // The graph shows typed connections between the nodes.
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);

  // 4. An interactive slider, dragged onto the design canvas.
  await page.getByRole('tab', {name: 'Design'}).click();
  await expect(page.locator('#canvas [data-cid="root"]')).toBeVisible();
  await page.locator('[data-lib="comp:slider"]').dragTo(page.locator('#canvas [data-cid="root"]'));
  await expect(page.locator('#canvas [data-cid="slider1"] input[type="range"]')).toBeVisible();

  // 5. Connect the slider to the filter threshold; its range is fitted to the pools' liquidity.
  await props.getByLabel('Drives calculation input').selectOption('filterCompare1|threshold');
  await expect(page.locator('#status')).toContainText('Connected to filterCompare1.threshold');
  await expect(page.locator('#canvas [data-cid="slider1"] input')).toHaveAttribute('max', '900000');

  // 6. A chart and a table bound to the calculated rows; a metric bound to the count.
  await page.locator('[data-lib="comp:bar"]').dragTo(page.locator('#canvas [data-cid="slider1"]'), {targetPosition: {x: 10, y: 40}});
  await expect(props.getByRole('heading', {name: /Bar chart/})).toBeVisible();
  await props.locator('select[data-path$=".value"]').selectOption('turnover');
  await page.locator('[data-lib="comp:table"]').click();
  await page.locator('[data-lib="comp:metric"]').click();
  await expect(page.locator('#canvas [data-cid="metric1"] .metric')).toHaveText('6');
  await expect(page.locator('#canvas [data-cid="table1"] tbody tr')).toHaveCount(6);
  await expect(page.locator('#canvas [data-cid="bar1"] .chartrow')).toHaveCount(6);

  // 7. Customize: name, metric title and style, chart width, table columns.
  const name = page.getByLabel('Application name');
  await name.fill('Liquid Solana pools');
  await page.locator('#canvas [data-cid="metric1"]').click();
  await props.locator('[data-path$=".title"]').fill('Pools above the threshold');
  await props.locator('[data-path$=".title"]').press('Tab');
  await props.locator('summary', {hasText: 'Colours'}).click();
  await props.getByLabel('Value colour').selectOption('accent');
  await props.locator('summary', {hasText: 'Typography'}).click();
  await props.getByLabel('Text size').selectOption('xl');
  await expect(page.locator('#canvas [data-cid="metric1"]')).toHaveClass(/st-tone-accent/);
  await expect(page.locator('#canvas [data-cid="metric1"]')).toHaveClass(/st-t-xl/);
  await expect(page.locator('#canvas [data-cid="metric1"] h3')).toHaveText('Pools above the threshold');
  await page.locator('#canvas [data-cid="bar1"]').click();
  await props.getByLabel('Width in grid').selectOption('1');
  await expect(page.locator('#canvas [data-cid="bar1"]')).toHaveClass(/span-1/);
  await page.locator('#canvas [data-cid="table1"]').click();
  for (const col of ['Market', 'Pool liquidity', '24h volume ÷ Pool liquidity']) await props.getByRole('checkbox', {name: col, exact: true}).check();
  await expect(page.locator('#canvas [data-cid="table1"] thead th')).toHaveCount(3);
  // The hierarchy reflects the tree and can reorder it.
  await page.locator('[data-tree="metric1"]').click();
  for (let i = 0; i < 3; i++) await page.getByRole('button', {name: 'Move up'}).click();
  await expect(page.locator('#canvas [data-cid]').nth(1)).toHaveAttribute('data-cid', 'metric1');
  await expect(page.locator('#problems, #diagnostics').first()).toContainText('No problems');

  // 8. Preview at desktop and mobile widths.
  await page.getByRole('tab', {name: 'Preview'}).click();
  await expect(page.locator('#library')).toBeHidden();
  await page.getByLabel('Viewport').selectOption('mobile');
  await expect(page.locator('#device')).toHaveCSS('width', '390px');
  const narrow = await page.locator('#canvas .appgrid').first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  expect(narrow, 'one column on a phone-sized viewport').toBe(1);
  await page.getByLabel('Viewport').selectOption('desktop');

  // 9. Change the input and verify the runtime: only dependent nodes recompute.
  const slider = page.locator('#canvas [data-cid="slider1"] input');
  await slider.fill('300000');
  await expect(page.locator('#canvas [data-cid="slider1"] output')).toHaveText('300,000');
  await expect(page.locator('#canvas [data-cid="metric1"] .metric')).toHaveText('2');
  await expect(page.locator('#canvas [data-cid="table1"] tbody tr')).toHaveCount(2);
  await expect(page.locator('#canvas [data-cid="bar1"] .chartrow')).toHaveCount(2);
  await page.getByRole('button', {name: 'Inspect results', exact: true}).click();
  await page.getByRole('tab', {name: 'Debugger'}).click();
  await expect(page.locator('.passes li').first()).toContainText('set $threshold1');
  await expect(page.locator('.passes li').first()).not.toContainText('pools1');
  await slider.fill('500000');
  await expect(page.locator('#canvas [data-cid="metric1"] .metric')).toHaveText('1');
  await page.getByRole('tab', {name: 'Data inspector'}).click();
  await page.locator('#data-node').selectOption('pools1');
  await expect(page.locator('#panel-body')).toContainText('Synthetic fixture');

  // 10. Publish (the checklist validates on the server first).
  const href = await publishApp(page);

  // 11. A separate browser session (no shared storage or cookies) opens the public application.
  const visitor = await browser.newContext();
  try {
    const pub = await visitor.newPage();
    const errors: string[] = [];
    pub.on('pageerror', e => errors.push(e.message));
    await pub.goto(href);
    await expect(pub.getByRole('heading', {level: 1})).toHaveText('Liquid Solana pools');
    const app = pub.locator('#experience');
    await expect(app.locator('[data-cid="metric1"] h3')).toHaveText('Pools above the threshold');
    await expect(app.locator('[data-cid="metric1"]')).toHaveClass(/st-tone-accent/);
    await expect(app.locator('[data-cid="metric1"] .metric')).toHaveText('6');
    await app.locator('[data-cid="slider1"] input').fill('450000');
    await expect(app.locator('[data-cid="metric1"] .metric')).toHaveText('1');
    await expect(app.locator('[data-cid="table1"] tbody tr')).toHaveCount(1);
    await expect(app.locator('[data-cid="table1"] tbody')).toContainText('DEMO / SOL');

    // 12. Remix: the visitor signs in with their own wallet (a second creator) and remixes the app.
    const slug = href.split('/').pop()!;
    const before = await (await pub.request.get(`/api/apps/${slug}`)).json() as {version: {number: number; summary: {contentHash: string}}};
    await signIn(pub);
    await pub.goto(href);
    await pub.getByRole('button', {name: 'Remix in Studio'}).click();
    await expect(pub).toHaveURL(/studio\?project=/);
    await expect(pub.getByLabel('Application name')).toHaveValue('Liquid Solana pools remix');

    // 13. Modify the remix: a new title for the metric and a stricter default threshold.
    await pub.getByRole('tab', {name: 'Design'}).click();
    await pub.locator('#canvas [data-cid="metric1"]').click();
    const remixProps = pub.locator('#props');
    await remixProps.locator('[data-path$=".title"]').fill('Deep pools only');
    await remixProps.locator('[data-path$=".title"]').press('Tab');
    await expect(pub.locator('#canvas [data-cid="metric1"] h3')).toHaveText('Deep pools only');
    const remixHref = await publishApp(pub);
    await pub.goto(remixHref);
    await expect(pub.locator('.app-head')).toContainText('remix of Liquid Solana pools v1');
    await expect(pub.locator('#experience [data-cid="metric1"] h3')).toHaveText('Deep pools only');

    // 14. The original is unchanged: same version, same content hash, same rendered application.
    const after = await (await pub.request.get(`/api/apps/${slug}`)).json() as typeof before;
    expect(after.version.number).toBe(before.version.number);
    expect(after.version.summary.contentHash).toBe(before.version.summary.contentHash);
    await pub.goto(href);
    await expect(pub.getByRole('heading', {level: 1})).toHaveText('Liquid Solana pools');
    await expect(pub.locator('#experience [data-cid="metric1"] h3')).toHaveText('Pools above the threshold');
    await expect(pub.locator('#experience [data-cid="metric1"] .metric')).toHaveText('6');
    // 15. Provenance: every value says where it came from (here a labelled synthetic fixture, never CoinGecko).
    await expect(pub.getByTestId('attribution')).toContainText('not CoinGecko data');
    await pub.getByTestId('data-sources').locator('summary').click();
    await expect(pub.getByTestId('data-sources')).toContainText(/Synthetic/);
    expect(errors).toEqual([]);
  } finally { await visitor.close(); }
});
