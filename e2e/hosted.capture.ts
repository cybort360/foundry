import {test, expect, noHorizontalOverflow, signIn, publishApp} from './fixtures.ts';

test('hosted PostgreSQL release: pages, FAQ, wallet session, draft, publish and separate visitor', async ({page, browser}) => {
  const health = await page.request.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json()).toMatchObject({status: 'ok', storage: {driver: 'postgres', healthy: true}, liveConfigured: process.env.FOUNDRY_VERIFY_LIVE === '1'});
  const config = await (await page.request.get('/api/config')).json();
  expect(config).toMatchObject({anonymousPublish: false, marketplace: 'off', storage: 'postgres'});
  for (const width of [1440, 390]) {
    await page.setViewportSize({width, height: 900});
    for (const route of ['', '/docs', '/how-it-works', '/faq', '/studio']) {
      const response = await page.goto(`/foundry${route}`);
      expect(response?.status()).toBe(200);
      await expect(page.locator('main h1')).toBeVisible();
      await noHorizontalOverflow(page);
    }
    await page.goto('/foundry/faq');
    await page.locator('#faq-wallet summary').click();
    await expect(page.locator('#faq-wallet')).toHaveAttribute('open', '');
    await page.locator('#faq-wallet summary').press('Enter');
    await expect(page.locator('#faq-wallet')).not.toHaveAttribute('open');
    await page.screenshot({path: `test-results/hosted/faq-${width}.png`, fullPage: true});
  }
  await page.setViewportSize({width: 1440, height: 1000});
  const wallet = await signIn(page);
  let authenticated = true;
  let visitor: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    const cookie = (await page.context().cookies()).find(c => c.name === 'foundry_session');
    expect(cookie).toMatchObject({secure: true, httpOnly: true, sameSite: 'Lax'});
    await page.goto('/foundry/studio?starter=scout');
    const title = `Deployment verification ${Date.now()}`;
    await page.getByLabel('Application name').fill(title);
    const slider = page.locator('#canvas input[type=range]').first();
    await expect(slider).toBeVisible();
    await slider.fill('300000');
    await expect(slider).toHaveValue('300000');
    await page.locator('.ws-actions > summary').click();
    await page.getByRole('button', {name: 'Save to account', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Saved to account', exact: true})).toBeVisible();
    const drafts = await page.request.get('/api/drafts');
    expect(drafts.status()).toBe(200);
    expect(JSON.stringify(await drafts.json())).toContain(title);
    await page.locator('.ws-actions > summary').click();
    const href = await publishApp(page);
    visitor = await browser.newContext({baseURL: process.env.FOUNDRY_VERIFY_URL});
    const publicPage = await visitor.newPage();
    expect((await publicPage.goto(href))?.status()).toBe(200);
    await expect(publicPage.getByRole('heading', {level: 1})).toHaveText(title);
    const publicSlider = publicPage.locator('#experience input[type=range]').first();
    await expect(publicSlider).toBeVisible();
    await publicSlider.fill('500000');
    await expect(publicSlider).toHaveValue('500000');
    await expect(publicPage.locator('#experience table tbody tr').first()).toBeVisible();
    await publicPage.screenshot({path: 'test-results/hosted/published-app.png', fullPage: true});
    const deletion = await page.request.post('/api/me/delete', {data: {confirm: wallet.address}});
    expect(deletion.status()).toBe(200);
    authenticated = false;
    const after = await publicPage.request.get(href.replace('/foundry/a/', '/api/apps/'));
    expect(after.status()).toBe(404);
  } finally {
    if (authenticated) {
      const cleanup = await page.request.post('/api/me/delete', {data: {confirm: wallet.address}});
      expect(cleanup.status(), 'remove only the generated verification account').toBe(200);
    }
    await visitor?.close();
  }
});

test('hosted live data: coin and pool snapshots plus Explorer preview', async ({page}) => {
  test.skip(process.env.FOUNDRY_VERIFY_LIVE !== '1', 'Requires an explicitly enabled live deployment.');
  for (const source of ['coins', 'pools']) {
    const response = await page.request.get(`/api/market?source=${source}&mode=live`);
    expect(response.status(), `live ${source} request`).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({source, mode: 'live', provider: 'CoinGecko'});
    expect(result.rows.length).toBeGreaterThan(0);
    expect(Number.isFinite(Date.parse(result.asOf))).toBe(true);
  }
  await page.goto('/foundry/explorer');
  await expect(page.getByText('CoinGecko analyst plan', {exact: true})).toBeVisible();
  await page.locator('input[name=mode][value=live]').check();
  await page.locator('#param-ids').fill('bitcoin,solana');
  await page.getByRole('button', {name: 'Preview data', exact: true}).click();
  await expect(page.locator('#preview-out table tbody tr')).toHaveCount(2);
  await expect(page.locator('#preview-out')).toContainText('CoinGecko');
  await expect(page.locator('#preview-out')).not.toContainText('Synthetic development fixture');
  await page.screenshot({path: 'test-results/hosted/live-explorer.png', fullPage: true});
});
