// Market Explorer and data provenance, against a server with no CoinGecko key (fixtures only).
import {test, expect, installWallet} from './fixtures.ts';

test('explorer: modes are labelled, live is Solana-only without a key, fixtures are never called CoinGecko data', async ({page}) => {
  await page.goto('/foundry/explorer');
  await expect(page.getByRole('heading', {name: 'Explore market data'})).toBeVisible();
  await expect(page.getByText('No API key: fixtures only')).toBeVisible();
  await expect(page.getByRole('radio', {name: /Synthetic development fixtures/})).toBeChecked();
  // Live mode stays available for Solana (no key needed); CoinGecko datasets explain why they cannot load live.
  await page.getByRole('radio', {name: /Live Solana data/}).check();
  await expect(page.locator('#dataset .notice')).toContainText(/key|plan/i);
  await expect(page.locator('#load')).toBeDisabled();
  await page.getByRole('button', {name: /Solana token mints/}).click();
  await page.locator('#load').click();
  await expect(page.locator('#preview-out')).toContainText('Solana JSON-RPC (mainnet-beta)');
  await expect(page.locator('#preview-out a[href="https://explorer.solana.com/address/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]')).toBeVisible();
  await page.getByRole('radio', {name: /Synthetic development fixtures/}).check();
  await page.getByRole('button', {name: /Price and market overview|Coin markets/}).first().click();
  await page.getByRole('button', {name: 'Preview data'}).click();
  const out = page.locator('#preview-out');
  await expect(out.getByText('synthetic fixture', {exact: false}).first()).toBeVisible();
  await expect(out.locator('.attribution')).toHaveText('Synthetic development fixture — not CoinGecko data');
  await expect(out.locator('table tbody tr')).not.toHaveCount(0);
  await expect(page.locator('details', {hasText: 'Schema'}).getByText('24h high-low range (proxy)')).toBeAttached();
});

test('explorer: search, inspect a series schema, and resolve a realized-volatility Market Object', async ({page}) => {
  await page.goto('/foundry/explorer');
  await page.getByLabel('Search assets').fill('sol');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect(page.locator('#search-status')).toContainText('from synthetic fixtures');
  await page.locator('#search-results [data-asset="solana"]').click();
  await expect(page.locator('#dataset h2')).toHaveText('Coin price history');
  await expect(page.locator('#param-id')).toHaveValue('solana');
  await page.locator('#param-days').fill('30');
  await page.getByRole('button', {name: 'Preview data'}).click();
  await expect(page.locator('#preview-out .linechart').first()).toBeVisible();

  const form = page.locator('#object-form');
  await form.getByLabel('Title').fill('SOL 30d realized vol');
  await form.getByLabel('Transformation').selectOption('realized_volatility');
  await form.getByRole('button', {name: 'Resolve object'}).click();
  const card = page.getByTestId('market-object');
  await expect(card.locator('h3')).toHaveText('SOL 30d realized vol');
  for (const label of ['Object id', 'Provider', 'Endpoint', 'Asset / market', 'Metric', 'Unit', 'Data type', 'Observation window', 'Refresh policy', 'Timestamp', 'Freshness', 'Methodology', 'Missing values', 'Provider failure', 'Attribution']) {
    await expect(card.locator('dt').getByText(label, {exact: true})).toHaveCount(1);
  }
  await expect(card).toContainText('sample standard deviation');
  await expect(card).toContainText('not the 24 h high–low range');
  await expect(card.locator('.metric')).toHaveText(/%$/);
});

test('explorer: invalid parameters and unsupported transforms are explained', async ({page}) => {
  await page.goto('/foundry/explorer');
  await page.locator('#param-ids').fill('Not A Coin');
  await page.getByRole('button', {name: 'Preview data'}).click();
  await expect(page.locator('#preview-out [role=alert]')).toContainText('CoinGecko coin id');
});

test('explorer: signed-in creators save, re-resolve and delete Market Objects', async ({page}) => {
  await installWallet(page);
  await page.goto('/foundry');
  await page.getByRole('button', {name: 'Sign in with Solana'}).click();
  await expect(page.locator('#account-link')).toContainText('Creator');
  await page.goto('/foundry/explorer');
  await page.getByRole('button', {name: 'Preview data'}).click();
  const form = page.locator('#object-form');
  await form.getByLabel('Title').fill('Average price');
  await form.getByLabel('Transformation').selectOption('aggregate');
  await form.getByRole('button', {name: 'Save to my objects'}).click();
  const saved = page.locator('#saved');
  await expect(saved).toContainText('Average price');
  await saved.getByRole('button', {name: 'Resolve'}).click();
  await expect(page.getByTestId('market-object').locator('h3')).toHaveText('Average price');
  page.once('dialog', d => void d.accept());
  await saved.getByRole('button', {name: 'Delete'}).click();
  await expect(saved).toContainText('No saved objects yet.');
});

test('published apps show attribution and an expandable data-sources panel', async ({page}) => {
  await page.goto('/foundry/play/0');
  await expect(page.getByTestId('attribution')).toBeVisible();
  // CoinGecko API Terms 4.3: legible, at least 10pt (13.33 CSS px). The live wording is unit-tested.
  const px = await page.getByTestId('attribution').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(px).toBeGreaterThanOrEqual(40 / 3);
  const sources = page.getByTestId('data-sources');
  await sources.locator('summary').click();
  await expect(sources).toContainText('Calculation');
  await expect(sources).toContainText(/retrieved|Synthetic/i);
});
