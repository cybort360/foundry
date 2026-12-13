// Layout and keyboard checks at phone and desktop widths.
import {test, expect, noHorizontalOverflow} from './fixtures.ts';

for (const viewport of [{width: 375, height: 812}, {width: 1280, height: 800}]) {
  test(`no horizontal overflow at ${viewport.width}px`, async ({page}) => {
    await page.setViewportSize(viewport);
    for (const url of ['/', '/foundry/studio', '/foundry/studio?template=3', '/foundry/play/1', '/foundry/play/3', '/foundry/me', '/foundry/explorer']) {
      await page.goto(url);
      await expect(page.locator('#main')).not.toBeEmpty();
      await page.waitForLoadState('networkidle');
      await noHorizontalOverflow(page);
    }
  });
}

test('keyboard: skip link, labelled controls, studio shortcuts and focusable design components', async ({page, browserName, isMobile}) => {
  // iOS Safari does not move focus to links with Tab unless the user enables "Press Tab to highlight
  // each item"; a hardware-keyboard walk-through is covered by the desktop and Android projects.
  test.skip(browserName === 'webkit' && isMobile, 'iOS Safari keyboard focus skips links by platform default');
  await page.goto('/foundry/studio?template=3');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', {name: 'Skip to content'})).toBeFocused();
  for (const control of await page.locator('#props select, #props input, #props textarea, .ws-top select, .ws-top input').all()) {
    const labelled = await control.evaluate(el => !!(el.closest('label') || el.getAttribute('aria-label') || (el.id && document.querySelector(`label[for="${el.id}"]`))));
    expect(labelled, await control.evaluate(el => el.outerHTML.slice(0, 120))).toBe(true);
  }
  await page.getByRole('tab', {name: 'Design'}).click();
  const first = page.locator('#canvas [data-cid][tabindex="0"]').nth(1);
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#props h3').first()).not.toHaveText('Application');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByRole('button', {name: 'Undo'})).toBeVisible();
});
