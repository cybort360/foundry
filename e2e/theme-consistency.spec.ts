import {test, expect, signIn, publishApp, a11yFindings} from './fixtures.ts';
import type {Page} from '@playwright/test';

const appearance = (page: Page, selector: string) => page.locator(selector).evaluate(el => {
  const cs = getComputedStyle(el);
  return Object.fromEntries(['--bg', '--surface', '--text', '--accent', '--accent-strong', '--focus'].map(name => [name, cs.getPropertyValue(name).trim()]).concat([['font', cs.fontFamily]]));
});

test('Studio design and preview match saved and published apps for every accent and surface', async ({page, context}) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.goto('/foundry/studio?template=0');
  await page.getByRole('tab', {name: 'Design', exact: true}).click();
  const viewer = await context.newPage();
  try {
    for (const surface of ['paper', 'graphite']) {
      for (const accent of ['amber', 'violet', 'mint', 'blue']) {
        await page.locator('#props [data-path="theme"]').selectOption(accent);
        const surfaceSelect = page.locator('#props [data-path="layout.surface"]');
        if (!await surfaceSelect.isVisible()) await page.locator('#props summary', {hasText: 'Layout'}).click();
        await surfaceSelect.selectOption(surface);
        await expect(page.locator('#device')).toHaveAttribute('data-theme', accent);
        await expect(page.locator('#device')).toHaveAttribute('data-surface', surface);
        await expect(page.locator('#save-state')).toHaveText('Saved');
        const design = await appearance(page, '#device');
        const href = (await page.locator('#private-preview').getAttribute('href'))!;
        await viewer.goto(href);
        await expect(viewer.locator('#status')).toHaveText('Ready');
        expect(await appearance(viewer, '#experience'), `${surface}/${accent}: saved preview`).toEqual(design);
        expect(await a11yFindings(viewer), `${surface}/${accent}: accessibility`).toEqual([]);
        await page.getByRole('tab', {name: 'Preview', exact: true}).click();
        expect(await appearance(page, '#device'), `${surface}/${accent}: Studio preview`).toEqual(design);
        await page.getByRole('tab', {name: 'Design', exact: true}).click();
      }
    }
    const expected = await appearance(page, '#device');
    const href = await publishApp(page);
    await viewer.goto(href);
    await expect(viewer.locator('#status')).toHaveText('Ready');
    expect(await appearance(viewer, '#experience'), 'Published version matches Studio').toEqual(expected);
  } finally {
    await viewer.close();
  }
});
