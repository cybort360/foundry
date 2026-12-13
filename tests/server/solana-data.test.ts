// Solana on-chain data as programmable data sources: the catalog entries served from Solana
// JSON-RPC (mint verification, holders, accounts, transaction references, wallet holdings), their
// fixtures, and the builder nodes that read them (wallet holdings need permission and consent).
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertApp, compileSpecV3} from '../../src/core/app/compile.ts';
import {createSession} from '../../src/core/app/session.ts';
import {KNOWN_MINTS, PROGRAMS} from '../../src/core/solana/network.ts';
import {AppError} from '../../src/server/errors.ts';
import {createIngestor} from '../../src/server/market/ingestion.ts';
import {createMarketService} from '../../src/server/market/service.ts';
import {makeSolanaRpc} from '../../src/server/providers/solana-rpc.ts';
import {createFakeCluster} from '../solana-fake.ts';
import {base, runApp} from '../app/harness.ts';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WALLET = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'.replace('Es9', 'Fs9');

function chain() {
  const c = createFakeCluster('mainnet');
  c.accounts.set(USDC, {owner: PROGRAMS.token, lamports: 1_000_000, executable: false, space: 82,
    data: {program: 'spl-token', parsed: {type: 'mint', info: {decimals: 6, supply: '9000000000000000', mintAuthority: 'BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG', freezeAuthority: null, isInitialized: true}}}});
  // A system-owned account at an address someone claims is a mint.
  c.accounts.set(WALLET, {owner: PROGRAMS.system, lamports: 5_000_000_000, executable: false, space: 0, data: ['', 'base64']});
  const rpc = makeSolanaRpc('http://fake', {network: 'mainnet', fetcher: c.fetcher, cacheTtlMs: 0});
  return {c, svc: createMarketService({ingestor: createIngestor({}), rpc})};
}

test('Solana datasets are listed and available live without a CoinGecko key', () => {
  const {svc} = chain();
  const cat = svc.catalog();
  const sol = cat.entries.filter((e: {family: string}) => e.family === 'solana');
  assert.deepEqual(sol.map((e: {id: string}) => e.id), ['solana.tokens', 'solana.largest_accounts', 'solana.account', 'solana.signatures', 'solana.wallet_tokens']);
  assert.ok(sol.every((e: {availability: {live?: boolean}}) => e.availability.live));
  const none = createMarketService({ingestor: createIngestor({})}).catalog().entries.find((e: {id: string}) => e.id === 'solana.tokens')!;
  assert.equal(none.availability.live, false);
});

test('token mints are verified on chain: owner program and initialized mint state', async () => {
  const {svc, c} = chain();
  const r = await svc.dataset('solana.tokens', {mints: `${USDC},${WALLET}`}, 'live');
  const [usdc, fake] = r.data.kind === 'dataset' ? r.data.dataset.rows : [];
  assert.equal(usdc!.verified, true);
  assert.equal(usdc!.symbol, 'USDC');
  assert.equal(usdc!.supply, 9_000_000_000);
  assert.equal(usdc!.program, 'SPL Token');
  assert.equal(usdc!.freeze_authority, '');
  assert.equal(fake!.verified, false, 'a system account is not a mint');
  assert.equal(fake!.supply, null);
  assert.equal(r.provenance.provider, 'Solana JSON-RPC (mainnet-beta)');
  assert.equal(r.provenance.attribution.text, 'On-chain data read from Solana JSON-RPC');
  assert.deepEqual(c.calls, ['getMultipleAccounts']);
  // Defaults to FOUNDRY's known mints.
  const all = await svc.dataset('solana.tokens', {}, 'live');
  assert.equal(all.data.kind === 'dataset' && all.data.dataset.rows.length, KNOWN_MINTS.length);
});

test('Solana datasets validate addresses and refuse historical mode', async () => {
  const {svc} = chain();
  await assert.rejects(svc.dataset('solana.account', {address: 'not-an-address'}, 'live'), (e: unknown) => e instanceof AppError && e.status === 400);
  await assert.rejects(svc.dataset('solana.tokens', {mints: Array(21).fill(USDC).join(',')}, 'live'), (e: unknown) => e instanceof AppError && e.status === 400);
  await assert.rejects(svc.dataset('solana.account', {address: USDC}, 'historical'), /current on-chain state/);
  await assert.rejects(createMarketService({ingestor: createIngestor({})}).dataset('solana.account', {address: USDC}, 'live'), /No Solana mainnet RPC/);
});

test('accounts, transaction references and fixtures', async () => {
  const {svc, c} = chain();
  const acct = await svc.dataset('solana.account', {address: WALLET}, 'live');
  assert.deepEqual(acct.data.kind === 'dataset' && acct.data.dataset.rows[0], {id: WALLET, exists: true, sol: 5, owner: PROGRAMS.system, owner_label: 'System Program', executable: false, space: 0});
  const sig = c.plant({signers: [WALLET], memos: ['hello']});
  const sigs = await svc.dataset('solana.signatures', {address: WALLET, limit: 5}, 'live');
  const row = sigs.data.kind === 'dataset' ? sigs.data.dataset.rows[0]! : null;
  assert.equal(row?.id, sig);
  assert.equal(row?.status, 'ok');
  assert.match(String(row?.memo), /hello/);
  const fx = await svc.dataset('solana.largest_accounts', {mint: USDC}, 'fixture');
  assert.match(fx.warnings[0]!, /Synthetic development fixture/);
  assert.equal(fx.data.kind === 'dataset' && fx.data.dataset.rows.length, 20);
});

test('builder nodes read Solana data; wallet holdings need the permission and a shared address', async () => {
  const tokens = await runApp(base({sources: [{id: 't', type: 'data.solana_tokens'}], graph: [{id: 'n', type: 'aggregate', inputs: {rows: 't'}, config: {fn: 'count', field: 'id'}}],
    ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'Mints', value: 'n'}]}}));
  assert.equal(tokens.node('t')!.status, 'ok');
  assert.deepEqual(tokens.loader.requests[0], {kind: 'dataset', dataset: 'solana.tokens', params: {}});

  const holdings = (wallet: 'none' | 'address') => base({permissions: {wallet}, sources: [{id: 'h', type: 'data.wallet_holdings'}], graph: [],
    ui: {type: 'grid', id: 'root', children: [{type: 'table', id: 'tb', title: 'Holdings', rows: 'h'}]}});
  assert.throws(() => assertApp(compileSpecV3(holdings('none'))), /permissions.wallet/);
  const requests: unknown[] = [];
  const app = assertApp(compileSpecV3(holdings('address')));
  const noConsent = createSession(app, {load: async r => { requests.push(r); throw new Error('unexpected'); }, wallet: null});
  noConsent.start();
  await noConsent.settled();
  assert.equal(noConsent.node('h')!.status, 'unavailable');
  assert.match(noConsent.node('h')!.error!, /share a wallet address/);
  assert.equal(requests.length, 0, 'nothing is requested before the viewer shares an address');
  const shared = await runApp(holdings('address'), {wallet: USDC});
  assert.deepEqual(shared.loader.requests[0], {kind: 'dataset', dataset: 'solana.wallet_tokens', params: {owner: USDC}});
});
