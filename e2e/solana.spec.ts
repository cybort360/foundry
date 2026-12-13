// The complete Solana workflow in a real browser, against the server running with devnet payments
// and simulated Solana clusters (e2e/fake-rpc.ts): a creator signs in through the Wallet Standard,
// builds an application on genuine on-chain token data, publishes an immutable version, records
// its provenance on devnet and verifies it; a second user tips the creator after a transparent
// preview; a declined wallet request changes nothing; a second wallet is linked to an account.
import {test, expect, installWallet, freshKey} from './fixtures.ts';
import {DEVNET_PORT} from '../playwright.config.ts';
import {TREASURY} from './keys.ts';

test.use({baseURL: `http://127.0.0.1:${DEVNET_PORT}`});

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const spec = (title: string) => ({type: 'foundry', version: 3, title, description: 'Verifies well-known SPL token mints on Solana mainnet and shows their supply.', author: 'E2E creator', theme: 'mint',
  sources: [{id: 'mints', type: 'data.solana_tokens', config: {}}], inputs: [],
  graph: [{id: 'genuine', type: 'filter', inputs: {rows: 'mints'}, config: {where: 'verified'}}, {id: 'n', type: 'aggregate', inputs: {rows: 'genuine'}, config: {fn: 'count', field: 'id'}}],
  ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'Verified mints', value: 'n'}, {type: 'table', id: 't', title: 'Mints', rows: 'mints', columns: ['symbol', 'id', 'supply', 'verified'], linkField: 'id', linkTo: 'solana-token'}]}});

async function signIn(page: import('@playwright/test').Page, wallet: Awaited<ReturnType<typeof installWallet>>) {
  await page.goto('/foundry');
  await page.getByRole('button', {name: 'Sign in with Solana'}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  // The Wallet Standard `solana:signIn` path: the wallet built and signed a SIWS message.
  expect(wallet.signed.at(-1)).toMatch(/wants you to sign in with your Solana account:\n[1-9A-HJ-NP-Za-km-z]{32,44}\n\nSign in to FOUNDRY\.[\s\S]*Chain ID: mainnet\nNonce: [0-9a-f]{32}/);
}

test('creator builds on Solana data, publishes, attests on devnet; a viewer tips after a preview', async ({page, browser}) => {
  const creator = await installWallet(page);
  await signIn(page, creator);

  // Solana data sources are available in the builder.
  await page.goto('/foundry/studio');
  await page.getByRole('link', {name: 'New blank application'}).click();
  for (const label of ['Solana token mints', 'Largest token accounts', 'Recent transactions', 'Viewer wallet holdings']) await expect(page.getByText(label, {exact: true}).first()).toBeAttached();

  // Build (as a server project) and publish an immutable version through Studio.
  const r = await page.request.post('/api/projects', {data: {spec: spec('Solana Mint Monitor')}});
  expect(r.status()).toBe(201);
  const {project} = await r.json();
  await page.goto(`/foundry/studio?server=${project.id}`);
  await page.getByRole('button', {name: 'Publish…'}).click();
  await expect(page.locator('#publish-checklist')).toContainText('Server validation passed');
  await page.getByRole('button', {name: 'Publish immutable version'}).click();
  const href = await page.getByRole('link', {name: 'Open public page'}).getAttribute('href');
  expect(href).toMatch(/^\/foundry\/a\/solana-mint-monitor$/);

  // The public page runs on genuine on-chain data (read through the server's RPC client).
  await page.goto(href!);
  await page.locator('#mode').selectOption('live');
  await expect(page.locator('#status')).toHaveText('Ready');
  const usdcLink = page.locator('#experience a', {hasText: 'EPjF'}).first();
  await expect(page.locator('#experience')).toContainText('USDC');
  await expect(usdcLink).toHaveAttribute('href', `https://solscan.io/token/${USDC}`);
  await expect(page.locator('#data-sources')).toContainText('Solana');

  // Record provenance on devnet: preview → wallet signs and sends the memo transaction → verified.
  const prov = page.locator('#provenance');
  await expect(prov).toContainText('Not recorded on chain');
  await prov.getByRole('button', {name: 'Record on Solana devnet…'}).click();
  const dlg = page.getByRole('dialog', {name: 'Record provenance on Solana devnet'});
  await expect(dlg).toContainText('solana:devnet');
  await expect(dlg).toContainText(`creator=${creator.address}`);
  await expect(dlg).toContainText('no market data');
  await dlg.getByRole('button', {name: 'Approve in wallet'}).click();
  await expect(prov).toContainText('Recorded on devnet');
  expect(creator.sent).toHaveLength(1);
  await prov.getByRole('button', {name: 'Verify on Solana'}).click();
  await expect(prov.locator('#verification')).toContainText('Verified');
  await expect(prov.locator('#verification')).toContainText('Specification hash');
  await expect(prov).toContainText('does not prove that any market data is accurate');

  // The inspector decodes the attestation from the public transaction.
  await page.goto(`/foundry/solana?id=${creator.sent[0]}&network=devnet`);
  await expect(page.locator('#inspect-result')).toContainText('FOUNDRY attestation');
  await expect(page.locator('#inspect-result')).toContainText('Memo Program');

  // A viewer (another account) tips with devnet SOL after a preview; declining first changes nothing.
  await page.goto(`/foundry/me`);
  await page.locator('#profile').waitFor();
  await page.request.patch('/api/me/profile', {data: {acceptsTips: true}});
  const ctx2 = await browser.newContext({baseURL: `http://127.0.0.1:${DEVNET_PORT}`});
  const viewer = await ctx2.newPage();
  const fan = await installWallet(viewer);
  await signIn(viewer, fan);
  await viewer.goto(href!);
  viewer.on('dialog', d => void d.accept('0.02'));
  fan.state.rejectSends = true;
  await viewer.getByRole('button', {name: 'Tip'}).click();
  const preview = viewer.getByRole('dialog', {name: 'Send a devnet tip'});
  await expect(preview.locator('#payment-preview')).toContainText('0.019 SOL');
  await expect(preview.locator('#payment-preview')).toContainText('0.001 SOL');
  await expect(preview.locator('#payment-preview')).toContainText(`${TREASURY.address.slice(0, 4)}…${TREASURY.address.slice(-4)}`);
  await expect(preview).toContainText('solana:devnet');
  await preview.getByRole('button', {name: 'Approve in wallet'}).click();
  await expect(viewer.getByText(/Payment cancelled: .*User rejected the request.*Nothing was charged/)).toBeVisible();
  fan.state.rejectSends = false;
  await viewer.getByRole('button', {name: 'Tip'}).click();
  await viewer.getByRole('dialog', {name: 'Send a devnet tip'}).getByRole('button', {name: 'Approve in wallet'}).click();
  await expect(viewer.getByText('Tip verified on devnet')).toBeVisible();
  const intents = await (await viewer.request.get('/api/payments/intents')).json();
  expect(intents.map((i: {status: string}) => i.status)).toEqual(['confirmed', 'cancelled']);
  await ctx2.close();
});

test('linking a second wallet to an account; it signs in to the same account', async ({page}) => {
  const wallet = await installWallet(page);
  await signIn(page, wallet);
  await page.goto('/foundry/me');
  const second = freshKey();
  wallet.use(second);
  await page.getByRole('button', {name: 'Link another wallet…'}).click();
  await expect(page.locator('#wallets')).toContainText(second.address);
  expect(wallet.signed.at(-1)).toMatch(/Link this wallet to FOUNDRY account [0-9a-f-]{36}/);
  const me = await (await page.request.get('/api/me')).json();
  await page.request.post('/api/auth/logout');
  await signIn(page, wallet); // now signing with the linked wallet
  expect((await (await page.request.get('/api/me')).json()).creator.id).toBe(me.creator.id);
});
