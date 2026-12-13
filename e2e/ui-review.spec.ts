import {test, expect, noHorizontalOverflow, a11yFindings} from './fixtures.ts';

test('first-use path fits the graph, hides empty groups and opens a recommended template', async ({page}) => {
  await page.route('**/api/discover', async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({json: {...data, total: 0}});
  });
  await page.route('**/api/marketplace?*', route => route.fulfill({json: {items: [], hasMore: false}}));
  for (const width of [1280, 390]) {
    await page.setViewportSize({width, height: 900});
    await page.goto('/foundry/examples');
    await expect(page.locator('.community-invite')).toBeVisible();
    await expect(page.locator('#marketplace')).toBeHidden();
    await expect(page.locator('.categories')).toHaveCount(0);
    await noHorizontalOverflow(page);
    await expect(page.locator('#signal-experience table')).toBeVisible();
    await page.getByRole('tab', {name: 'Compare', exact: true}).click();
    await expect(page.locator('#signal-experience select')).toHaveCount(3);
    await page.locator('.nav-more summary').click();
    await expect(page.getByRole('link', {name: 'Solana Network and account inspector'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.nav-more')).not.toHaveAttribute('open');
    await page.screenshot({path: `test-results/ui-review/home-${width}.png`, fullPage: true});
    if (width === 1280) expect(await a11yFindings(page)).toEqual([]);
    await page.goto('/foundry/studio');
    await expect(page.locator('.template-card')).toHaveCount(12);
    await expect(page.getByText('Recommended for your first app', {exact: true})).toBeVisible();
    await noHorizontalOverflow(page);
    await page.screenshot({path: `test-results/ui-review/templates-${width}.png`, fullPage: true});
    await page.locator('#all-templates > summary').click();
    await page.getByRole('link', {name: 'Use Trend Lab template', exact: true}).click();
    await expect(page.getByLabel('Application name')).toHaveValue('Trend Lab');
  }
});

test('failed data refresh preserves viewer controls and offers explicit synthetic recovery', async ({page}) => {
  await page.goto('/foundry/play/3');
  await expect(page.locator('#status')).toContainText('Synthetic');
  const slider = page.getByLabel('Minimum liquidity (USD)');
  await slider.fill('780000');
  let fail = true;
  await page.route('**/api/market/**', async route => {
    if (fail && !route.request().url().includes('/catalog')) await route.fulfill({status: 503, json: {error: {message: 'Provider temporarily unavailable'}}});
    else await route.continue();
  });
  await page.route('**/api/market?*', async route => {
    if (fail) await route.fulfill({status: 503, json: {error: {message: 'Provider temporarily unavailable'}}});
    else await route.continue();
  });
  await page.getByRole('button', {name: 'Reload data', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Retry', exact: true})).toBeVisible();
  await expect(slider).toHaveValue('780000');
  fail = false;
  await page.getByRole('button', {name: 'Retry', exact: true}).click();
  await expect(page.locator('#status')).toContainText('Synthetic');
  await expect(slider).toHaveValue('780000');
  await page.locator('#mode').selectOption('live');
  await expect(page.getByRole('button', {name: 'Use synthetic data'})).toBeVisible();
  await page.getByRole('button', {name: 'Use synthetic data'}).click();
  await expect(page.locator('#mode')).toHaveValue('demo');
  await expect(slider).toHaveValue('780000');
  await expect(page.locator('#scenario')).toBeEnabled();
  await expect(page.locator('#status')).toContainText('Synthetic');
});

test('landing introduces the product and leads into examples and Studio without signing in', async ({page}) => {
  for(const width of [1440,834,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto('/foundry');
    await expect(page.locator('#landing-demo-status')).toContainText('Synthetic pool data');
    await expect(page.getByRole('heading',{level:1})).toContainText('Build your own');
    await expect(page.getByText('No wallet needed to explore or build.',{exact:true})).toBeVisible();
    await expect(page.locator('#landing-demo table tbody tr')).toHaveCount(5);
    await noHorizontalOverflow(page);
    if(width===1440) expect(await a11yFindings(page)).toEqual([]);
    await page.screenshot({path:`.impeccable/review/landing-${width}.png`,fullPage:true,animations:'disabled'});
    const slider = page.locator('#landing-demo input[type=range]');
    await slider.fill('1000000');
    await slider.dispatchEvent('input');
    await expect(page.locator('#landing-demo [data-cid=matchingText]')).toContainText('0 pools');
  }
  await page.getByRole('link',{name:'Try an example',exact:false}).click();
  await expect(page).toHaveURL(/\/foundry\/examples$/);
  await expect(page.locator('#signal-status')).toContainText('change a control');
  await page.goto('/foundry');
  await page.getByRole('link',{name:'Start building',exact:true}).click();
  await expect(page.locator('.starter-choice')).toHaveCount(3);
  await page.goto('/foundry/examples?app=compare');
  await expect(page.getByRole('tab',{name:'Compare',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('#signal-experience select')).toHaveCount(3);
});
