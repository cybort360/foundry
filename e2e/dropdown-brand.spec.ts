import {test, expect, noHorizontalOverflow} from './fixtures.ts';

test('logo loads and dropdowns retain their surrounding theme while open', async ({page, isMobile}) => {
  const mark = await page.request.get('/brand/foundry-mark.svg');
  expect(mark.status()).toBe(200);
  expect(mark.headers()['content-type']).toBe('image/svg+xml');
  await page.goto('/foundry');
  await expect(page.locator('.brand svg.brand-mark')).toBeVisible();
  await expect(page.locator('.foot-brand svg.brand-mark')).toBeVisible();
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/brand/foundry-mark.svg');
  await page.locator('.brand').screenshot({path: 'test-results/dropdowns/logo.png'});
  const customizable = await page.evaluate(() => CSS.supports('appearance', 'base-select'));
  const scenes = [
    {name: 'graph', url: '/foundry/examples', selector: '#signal-experience select:first-of-type', scheme: 'dark'},
    {name: 'catalog', url: '/foundry/apps', selector: 'select[name="sort"]', scheme: 'dark'},
    {name: 'studio', url: '/foundry/studio?template=0', selector: '#data-mode', scheme: 'dark'},
    {name: 'application', url: '/foundry/play/0', selector: '#mode', scheme: 'dark'},
  ];
  for (const scene of scenes) {
    await page.goto(scene.url);
    if (scene.name === 'graph') await page.getByRole('tab', {name: 'Compare', exact: true}).click();
    if (scene.name === 'catalog' && !await page.locator(scene.selector).isVisible()) await page.locator('.filter-disclosure > summary').click();
    const select = page.locator(scene.selector).first();
    await expect(select).toBeVisible();
    expect(await select.evaluate(el => getComputedStyle(el).colorScheme)).toBe(scene.scheme);
    const previous = await select.inputValue();
    await select.click();
    if (customizable) {
      expect(await select.evaluate(el => el.matches(':open'))).toBe(true);
      const colors = await select.evaluate(el => {
        const picker = getComputedStyle(el, '::picker(select)'), control = getComputedStyle(el);
        const option = el.querySelector('option:not(:checked)')!;
        return {menuText: picker.color, controlText: control.color, menuSurface: picker.backgroundColor, optionSurface: getComputedStyle(option).backgroundColor};
      });
      expect(colors.menuText).toBe(colors.controlText);
      expect(colors.menuSurface).toBe(colors.optionSurface);
      await page.screenshot({path: `test-results/dropdowns/${scene.name}.png`});
    }
    await page.keyboard.press('Escape');
    await expect(select).toHaveValue(previous);
    if (!isMobile) {
      await select.click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Enter');
      const firstValue = await select.locator('option').first().getAttribute('value');
      if (firstValue !== null) await expect(select).toHaveValue(firstValue);
    }
    await noHorizontalOverflow(page);
  }
  await page.goto('/foundry/studio?template=0');
  await page.getByRole('tab', {name: 'Preview', exact: true}).click();
  const previewSelect = page.locator('#canvas select').first();
  await expect(previewSelect).toBeVisible();
  expect(await previewSelect.evaluate(el => getComputedStyle(el).colorScheme)).toBe('light');
  await previewSelect.click();
  if (customizable) await page.screenshot({path: 'test-results/dropdowns/studio-light-preview.png'});
  await page.keyboard.press('Escape');
});

test('sortable table indicators use shared Hugeicons and retain accessible sort state', async ({page}) => {
  await page.goto('/foundry/play/1');
  const column = page.locator('#experience th:has(button.sorter)').first();
  const sorter = column.locator('button.sorter');
  await expect(sorter).toBeVisible();
  await sorter.click();
  await expect(column).toHaveAttribute('aria-sort', 'descending');
  await expect(sorter.locator('svg.icon')).toHaveCount(1);
  await expect(sorter.locator('svg.icon')).toHaveAttribute('aria-hidden', 'true');
  await sorter.click();
  await expect(column).toHaveAttribute('aria-sort', 'ascending');
  await expect(sorter.locator('svg.icon')).toHaveCount(1);
  await expect(sorter).not.toContainText(/[▲▼]/);
});
