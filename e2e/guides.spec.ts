import {test, expect, noHorizontalOverflow, a11yFindings} from './fixtures.ts';

test('Docs, How it works and FAQ share the theme and remain readable at three widths', async ({page}) => {
  for(const width of [1440,834,390]) {
    await page.setViewportSize({width,height:900});
    for(const route of ['docs','how-it-works','faq']) {
      await page.goto(`/foundry/${route}`);
      await expect(page.locator('main h1')).toBeVisible();
      await expect(page.locator('.guide-links')).toBeVisible();
      expect(await page.locator('body').evaluate(el=>getComputedStyle(el).colorScheme)).toBe('dark');
      await noHorizontalOverflow(page);
      if(width===1440) expect(await a11yFindings(page)).toEqual([]);
      await page.screenshot({path:`.impeccable/review/guide-${route}-${width}.png`,fullPage:true,animations:'disabled'});
    }
  }
  await page.goto('/foundry/docs');
  await page.locator('.docs-contents a[href="#saving"]').click();
  await expect(page).toHaveURL(/docs#saving$/);
  await expect(page.locator('#saving')).toBeInViewport();
  await page.goto('/foundry/how-it-works');
  await page.getByRole('link',{name:'Choose a starter',exact:false}).click();
  await expect(page.locator('.starter-choice')).toHaveCount(3);
});

test('FAQ answers start collapsed, toggle by keyboard, and open through direct links', async ({page}) => {
  await page.goto('/foundry/faq');
  await expect(page.locator('.faq-item')).toHaveCount(10);
  await expect(page.locator('.faq-item[open]')).toHaveCount(0);
  const wallet = page.locator('#faq-wallet');
  await wallet.locator('summary').press('Enter');
  await expect(wallet).toHaveAttribute('open','');
  await expect(wallet.locator('.faq-answer')).toBeVisible();
  await wallet.locator('summary').press('Space');
  await expect(wallet).not.toHaveAttribute('open');
  await expect(wallet.locator('.faq-answer')).toBeHidden();
  await page.goto('/foundry/faq#faq-switch-wallet');
  const switching = page.locator('#faq-switch-wallet');
  await expect(switching).toHaveAttribute('open','');
  await expect(switching.locator('.faq-answer')).toContainText('Switch wallet');
  await switching.locator('summary').click();
  await expect(switching).not.toHaveAttribute('open');
  await page.goto('/foundry');
  await expect(page.locator('.landing-faq .faq-item')).toHaveCount(5);
  await expect(page.locator('.landing-faq .faq-item[open]')).toHaveCount(0);
  await page.locator('#faq-data > summary').click();
  await expect(page.locator('#faq-data .faq-answer')).toContainText('synthetic fixtures');
  await page.getByRole('link',{name:'Read all FAQs'}).click();
  await expect(page).toHaveURL(/\/foundry\/faq$/);
});
