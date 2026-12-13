// First-party application ecosystem: the flagship apps are ordinary Studio projects. Each is
// published through the same Studio flow as a creator's app and works on its own in a separate
// browser session; editing a template's graph changes the published app; missing data is explicit.
import {test, expect, publishApp as publish, signIn} from './fixtures.ts';
import type {Browser, Page} from '@playwright/test';

async function visit(browser: Browser, href: string, check: (p: Page) => Promise<void>) {
  const visitor = await browser.newContext();
  try {
    const p = await visitor.newPage();
    const errors: string[] = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(href);
    await check(p);
    expect(errors).toEqual([]);
  } finally { await visitor.close(); }
}

for (const [index, title, probe] of [[0, 'Pulse', 'trackedCard'], [1, 'Scout', 'matchingCard'], [2, 'Compare', 'endACard']] as const) {
  test(`${title} is published from Studio and works in a separate browser session`, async ({page, browser}) => {
    test.setTimeout(60_000);
    await signIn(page);
    await page.goto(`/foundry/studio?template=${index}`);
    await expect(page.getByLabel('Application name')).toHaveValue(title);
    await expect(page.locator('[data-flow-node]').first()).toBeVisible(); // its graph is open for editing
    const href = await publish(page);
    await visit(browser, href, async p => {
      await expect(p.getByRole('heading', {level: 1})).toHaveText(title);
      const app = p.locator('#experience');
      await expect(app.locator(`[data-cid="${probe}"] .metric`)).not.toBeEmpty();
      await expect(app.locator('[data-status]')).toHaveCount(0);
      await expect(app.locator('[data-cid="method"]')).toContainText('Customize in Studio');
      await expect(p.getByRole('button', {name: 'Remix in Studio'})).toBeEnabled();
    });
  });
}

test('changing a template\'s graph in Studio changes the published application', async ({page, browser}) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.goto('/foundry/studio?template=11'); // Execution
  await page.getByRole('tab', {name: 'Preview'}).click();
  const best = page.locator('#canvas [data-cid="bestCard"] .metric');
  await expect(best).not.toBeEmpty();
  const before = await best.textContent();

  // Swap the impact model: the whole pool's reserves instead of half absorb the trade.
  await page.getByRole('tab', {name: 'Logic'}).click();
  await page.locator('[data-flow-node="impact"]').click();
  const expr = page.locator('#props [data-path="graph.1.config.expr"]');
  await expect(expr).toHaveValue('round(ratio($size, liquidity / 2 + $size) * 100, 3)');
  await expr.fill('round(ratio($size, liquidity + $size) * 100, 3)');
  await expr.press('Tab');
  await page.getByRole('tab', {name: 'Preview'}).click();
  await expect(best).not.toHaveText(before!);
  const after = (await best.textContent())!;
  expect(parseFloat(after)).toBeLessThan(parseFloat(before!));

  const href = await publish(page);
  await visit(browser, href, async p => {
    await expect(p.locator('#experience [data-cid="bestCard"] .metric')).toHaveText(after);
  });
});

test('limited and missing data are stated, never filled in', async ({page}) => {
  await page.goto('/foundry/play/6'); // Graveyard
  await expect(page.locator('#experience [data-cid="demoSection"]')).toContainText('SYNTHETIC DEMONSTRATION COHORT, NOT MARKET DATA');
  await expect(page.locator('#experience')).toContainText('Inactivity is not evidence of fraud');
  await page.goto('/foundry/play/7'); // Parity: no reference price until the viewer enters one
  await expect(page.locator('#experience')).toContainText('not a guaranteed arbitrage');
  await expect(page.locator('#experience [data-cid="goldTable"]')).toContainText('—');
  for (const index of [1, 2]) {
    await page.goto(`/foundry/play/${index}`);
    await expect(page.locator('#experience .metric').first()).toBeVisible();
    await page.locator('#mode').selectOption('live');
    await expect(page.locator('#status')).toHaveClass(/error/);
    await expect(page.locator('#experience .metric')).toHaveCount(0);
  }
});
