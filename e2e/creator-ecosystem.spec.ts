// The creator ecosystem in real browsers with several accounts: a creator publishes and revises an
// application, another creator favourites, reviews, comments on and remixes it, the original creator
// sees the remix family and recorded usage, rolls back, compares versions and unpublishes; an
// anonymous visitor is locked out of unpublished versions; staff handle a report.
import {test, expect, publishApp, signIn} from './fixtures.ts';
import {STAFF} from './keys.ts';

test('build → publish → discover → remix → improve → moderate, across accounts', async ({browser}) => {
  test.setTimeout(180_000);
  const title = `Creator loop ${Date.now().toString(36)}`;
  const [adaCtx, benCtx, anonCtx, staffCtx] = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext(), browser.newContext()]);
  try {
    const ada = await adaCtx.newPage(), ben = await benCtx.newPage(), anon = await anonCtx.newPage(), staff = await staffCtx.newPage();
    for (const p of [ada, ben, staff]) p.on('dialog', d => void d.accept());

    // ── Ada builds and publishes v1 with publication settings ──
    await signIn(ada);
    await ada.goto('/foundry/studio?template=3'); // Radar
    await ada.getByLabel('Application name').fill(title);
    await ada.getByRole('button', {name: 'Publish…'}).click();
    await ada.locator('#publish-settings select[name="category"]').selectOption('solana');
    await ada.locator('#publish-settings input[name="notes"]').fill('First release');
    await expect(ada.locator('#publish-checklist')).toContainText('Server validation passed');
    await ada.getByRole('button', {name: 'Publish immutable version'}).click();
    const href = (await ada.getByRole('link', {name: 'Open public page'}).getAttribute('href'))!;
    await ada.getByRole('button', {name: 'Close'}).click();
    const slug = href.split('/').pop()!;

    // ── v2: a description change, published from the same project ──
    await ada.getByRole('tab', {name: 'Design'}).click();
    await ada.locator('#props [data-path="description"]').fill('Liquid Solana pools, updated.');
    await ada.locator('#props [data-path="description"]').press('Tab');
    await publishApp(ada);

    // ── Ben discovers it, favourites, reviews, comments and remixes it ──
    await signIn(ben);
    await ben.goto(`/foundry/apps?q=${encodeURIComponent(title)}`);
    await expect(ben.locator('.app-card')).toHaveCount(1);
    await ben.locator('.app-card h3 a').click();
    await expect(ben).toHaveURL(new RegExp(`/foundry/a/${slug}$`));
    await expect(ben.locator('.app-head')).toContainText('LATEST VERSION');
    await expect(ben.locator('#versions li')).toHaveCount(2);
    await expect(ben.locator('#status')).toHaveText('Ready');
    await ben.getByRole('button', {name: 'Favourite'}).click();
    await expect(ben.locator('#fav-count')).toHaveText('1');
    await ben.locator('#rate input[value="4"]').check();
    await ben.locator('#rate textarea').fill('Clear and useful.');
    await ben.getByRole('button', {name: 'Submit review'}).click();
    await expect(ben.locator('#review-list')).toContainText('Clear and useful.');
    await ben.locator('#comment-form textarea').fill('Could it show fees too?');
    await ben.getByRole('button', {name: 'Post comment'}).click();
    await expect(ben.locator('#comment-list')).toContainText('Could it show fees too?');
    // Ownership is enforced by the server, not only by hidden buttons.
    const denied = await ben.request.patch(`/api/apps/${slug}`, {data: {visibility: 'unlisted'}});
    expect(denied.status()).toBe(404);
    await ben.getByRole('button', {name: 'Remix in Studio'}).click();
    await expect(ben).toHaveURL(/studio\?project=/);
    await expect(ben.getByLabel('Application name')).toHaveValue(`${title} remix`);
    const remixHref = await publishApp(ben);
    await ben.goto(remixHref);
    await expect(ben.locator('.app-head')).toContainText(`remix of ${title} v2`);

    // ── Ada sees the family, compares versions and rolls back ──
    await ada.goto(href);
    await expect(ada.locator('#family')).toContainText(`${title} remix`);
    await ada.locator('#compare-form select[name="from"]').selectOption('1');
    await ada.locator('#compare-form select[name="to"]').selectOption('2');
    await ada.getByRole('button', {name: 'Show changes'}).click();
    await expect(ada.locator('#comparison')).toContainText('description');
    await ada.getByRole('button', {name: 'Roll back to v1'}).click();
    await expect(ada).toHaveURL(new RegExp(`/foundry/a/${slug}/v/3$`));
    await expect(ada.locator('.app-head')).toContainText('restores v1');
    await expect(ada.locator('#versions li')).toHaveCount(3);

    // ── Dashboard shows recorded activity from other people only ──
    await ada.goto('/foundry/dashboard');
    const row = ada.locator('#app-table tr', {hasText: title}).filter({hasNotText: 'remix'});
    await expect(row.locator('td').nth(3)).toHaveText('1'); // Ben's single view
    await expect(row.locator('td').nth(6)).toHaveText('1'); // ♥
    await expect(row.locator('td').nth(7)).toHaveText('1'); // remixes
    await expect(row.locator('td').nth(8)).toHaveText('4 (1)');

    // ── Unpublishing hides the app and every version link from visitors ──
    await ada.goto(href);
    await ada.getByRole('button', {name: 'Unpublish'}).click();
    await expect(ada.locator('.notice').first()).toContainText('Unpublished');
    await anon.goto(href);
    await expect(anon.locator('.notice.error')).toContainText('unpublished by its creator');
    await anon.goto(`${href}/v/1`);
    await expect(anon.locator('.notice.error')).toContainText('unpublished by its creator');
    await ada.getByRole('button', {name: 'Republish'}).click();
    await anon.goto(`${href}/v/1`);
    await expect(anon.locator('.app-head h1')).toHaveText(title);
    await expect(anon.locator('#status')).toHaveText('Ready');

    // ── A report reaches the staff queue ──
    await ben.goto(href);
    await ben.getByRole('button', {name: 'Report'}).first().click();
    await ben.locator('dialog select[name="reason"]').selectOption('misleading');
    await ben.getByRole('button', {name: 'Send report'}).click();
    await expect(ben.locator('.toast')).toContainText('Report sent');
    await signIn(staff, STAFF);
    await staff.goto('/foundry/admin');
    const report = staff.locator('#reports li', {hasText: title});
    await expect(report).toContainText('misleading');
    await report.getByRole('button', {name: 'Dismiss'}).click();
    await expect(staff.locator('#reports li', {hasText: title})).toHaveCount(0);

    // ── The marketplace is a labelled devnet demonstration ──
    await anon.goto('/foundry/marketplace');
    await expect(anon.locator('#market-mode')).toContainText('No wallet is charged and no funds move');
  } finally {
    await Promise.all([adaCtx.close(), benCtx.close(), anonCtx.close(), staffCtx.close()]);
  }
});
