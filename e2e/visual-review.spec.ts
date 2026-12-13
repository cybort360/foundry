// Visual review: drives real flows (sign in, publish two versions, remix, record usage) and captures
// every surface at desktop, tablet and phone widths into test-results/screens/ for inspection. It also
// asserts layout invariants that screenshots alone would miss: no horizontal page overflow, a visible
// keyboard focus ring, and the Studio's small-screen notice.
import {test, expect, publishApp, signIn, noHorizontalOverflow, a11yFindings} from './fixtures.ts';
import type {Page} from '@playwright/test';
import {STAFF} from './keys.ts';

const SIZES = [{name: 'desktop', width: 1440, height: 900}, {name: 'tablet', width: 834, height: 1112}, {name: 'phone', width: 390, height: 844}] as const;

const shot = (page: Page, name: string) => page.screenshot({path: `test-results/screens/${name}.png`, fullPage: true});
const readableMetrics = async (page: Page) => {
  const clipped = await page.locator('.app3 .metric').evaluateAll(elements => elements.filter(el => el.getBoundingClientRect().width > 0 && el.scrollWidth > el.clientWidth + 1).map(el => el.textContent));
  expect(clipped, 'Financial values stay inside their metric cards').toEqual([]);
};

test('visual review of every surface at three widths', async ({browser}) => {
  test.setTimeout(240_000);
  const adaCtx = await browser.newContext(), benCtx = await browser.newContext(), staffCtx = await browser.newContext();
  try {
    const ada = await adaCtx.newPage(), ben = await benCtx.newPage();
    for (const p of [ada, ben]) p.on('dialog', d => void d.accept());
    await signIn(ada);
    const title = `Visual review ${Date.now().toString(36)}`;
    await ada.goto('/foundry/studio?template=2'); // Compare
    await ada.getByLabel('Application name').fill(title);
    const href = await publishApp(ada);
    await ada.getByRole('button', {name: 'Close'}).click();
    await ada.getByRole('tab', {name: 'Design'}).click();
    await ada.locator('#props [data-path="description"]').fill('Cross-market comparison, revised with a narrower default window.');
    await ada.locator('#props [data-path="description"]').press('Tab');
    await publishApp(ada);
    await signIn(ben);
    await ben.goto(href);
    await expect(ben.locator('#status')).toHaveText('Ready');
    await ben.getByRole('button', {name: 'Remix in Studio'}).click();
    await expect(ben).toHaveURL(/studio\?project=/);
    const remixHref = await publishApp(ben);
    const privatePreviewHref = (await ben.locator('#private-preview').getAttribute('href'))!;
    await ada.goto('/foundry/dashboard');
    await ada.getByLabel('Collection title', {exact: true}).fill(title);
    await ada.getByRole('button', {name: 'Create collection', exact: true}).click();
    const collections = ada.locator('a[href^="/foundry/collections/"]', {hasText: title});
    await expect(collections).toHaveCount(1);
    const collectionHref = (await collections.getAttribute('href'))!;
    const profile = await (await ada.request.get('/api/me/profile')).json();
    const session = await (await ada.request.get('/api/me')).json();
    const staff = await staffCtx.newPage();
    await signIn(staff, STAFF);

    const pages: [string, Page, string][] = [
      ['landing', ada, '/foundry'], ['docs', ada, '/foundry/docs'], ['how-it-works', ada, '/foundry/how-it-works'], ['faq', ada, '/foundry/faq'], ['examples', ada, '/foundry/examples'], ['apps', ada, '/foundry/apps'], ['app', ben, href], ['remix', ben, remixHref],
      ['dashboard', ada, '/foundry/dashboard'], ['explorer', ada, '/foundry/explorer'], ['marketplace', ada, '/foundry/marketplace'],
      ['account', ada, '/foundry/me'], ['inspector', ada, '/foundry/solana'], ['player', ada, '/foundry/play/0'],
      ['studio-launcher', ada, '/foundry/studio'], ['private-preview', ben, privatePreviewHref],
      ['creator', ada, `/foundry/c/${session.creator.id}`], ['public-profile', ada, `/foundry/u/${profile.handle}`],
      ['collection', ada, collectionHref], ['moderation', staff, '/foundry/admin'],
    ];
    for (const size of SIZES) {
      for (const [name, page, url] of pages) {
        await page.setViewportSize(size);
        await page.goto(url);
        await page.waitForLoadState('networkidle');
        if (name === 'app' || name === 'remix' || name === 'player') await expect(page.locator('#status')).toHaveText(/Ready|Synthetic/);
        const shell = await page.locator('body').evaluate(el => { const css = getComputedStyle(el); return {scheme: css.colorScheme, background: css.backgroundColor, font: css.fontFamily}; });
        expect(shell.scheme, `${name}: dark platform shell`).toBe('dark');
        expect(shell.background, `${name}: shared graphite`).toBe('rgb(23, 24, 27)');
        expect(shell.font, `${name}: shared typography`).toContain('Schibsted Grotesk');
        await noHorizontalOverflow(page);
        await readableMetrics(page);
        await shot(page, `${size.name}-${name}`);
        if (size.name === 'desktop') expect(await a11yFindings(page), `${name}: accessibility`).toEqual([]);
      }
      await ada.setViewportSize(size);
      await ada.goto('/foundry/studio?template=2');
      await expect(ada.getByLabel('Application name')).toBeVisible();
      await expect(ada.locator('.ws-mobile')).toBeVisible({visible: size.width < 900});
      await ada.screenshot({path: `test-results/screens/${size.name}-studio-logic.png`});
      await ada.getByRole('tab', {name: 'Design'}).click();
      await readableMetrics(ada);
      await ada.screenshot({path: `test-results/screens/${size.name}-studio-design.png`});
      if (size.name === 'desktop') expect(await a11yFindings(ada), 'studio: accessibility').toEqual([]);
      await ada.getByRole('tab', {name: 'Preview', exact: true}).click();
      await readableMetrics(ada);
      await ada.screenshot({path: `test-results/screens/${size.name}-studio-preview.png`});
    }

    // Version comparison (v1 → v2) and the drawn remix lineage, on desktop.
    await ada.setViewportSize(SIZES[0]);
    await ada.goto(href);
    await ada.getByRole('button', {name: 'Show changes'}).click();
    await expect(ada.locator('#comparison')).not.toBeEmpty();
    await ada.locator('#versions').screenshot({path: 'test-results/screens/desktop-compare.png'});
    await ben.setViewportSize(SIZES[0]);
    await ben.goto(remixHref);
    await expect(ben.locator('#family .family-node.current')).toBeVisible();
    await ben.locator('#family').screenshot({path: 'test-results/screens/desktop-family.png'});

    // Keyboard: the first Tab reaches the skip link, the next ones the masthead, each with a visible focus ring.
    await ada.setViewportSize(SIZES[0]);
    await ada.goto('/foundry');
    await ada.keyboard.press('Tab');
    await expect(ada.locator('.skip')).toBeFocused();
    await ada.keyboard.press('Tab');
    const ring = await ada.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
    expect(ring).not.toBe('none');
  } finally {
    await adaCtx.close(); await benCtx.close(); await staffCtx.close();
  }
});
