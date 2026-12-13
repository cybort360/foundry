// Solana integration over real HTTP against simulated clusters that check real ed25519 signatures
// and decode the exact transactions the server builds: Sign-In With Solana challenges (invalid
// signatures, expiry, replay, wrong network, wrong purpose), wallet linking, on-chain publication
// attestations, and verified devnet payments with idempotency, cancellation and reconciliation.
// Runs on the JSON store and, when TEST_DATABASE_URL is set, on PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {createSignInMessageText} from '@solana/wallet-standard-util';
import {originals} from '../../src/core/app/templates.ts';
import {attestationMemo, paymentMemo} from '../../src/core/solana/network.ts';
import {createAuthService} from '../../src/server/auth/service.ts';
import {loadConfig, ConfigError} from '../../src/server/config.ts';
import {createJsonStore} from '../../src/server/persistence/json-store.ts';
import {createPostgresStore} from '../../src/server/persistence/postgres/store.ts';
import {makeSolanaRpc} from '../../src/server/providers/solana-rpc.ts';
import {createFakeCluster, fakeSignature} from '../solana-fake.ts';
import {ROOT, TEST_DATABASE_URL, json, startHarness, testWallet, type Harness, type TestWallet} from '../helpers.ts';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;
const radar = structuredClone(originals[3]) as Record<string, unknown> & {title: string};

async function call(f: Fetch, p: string, init?: RequestInit, expect = 200) {
  const r = await f(p, init);
  const body = await r.json();
  assert.equal(r.status, expect, `${init?.method ?? 'GET'} ${p} → ${r.status} ${JSON.stringify(body).slice(0, 400)}`);
  return body;
}
const failed = (body: {details?: {name: string; ok: boolean}[]}) => (body.details ?? []).filter(c => !c.ok).map(c => c.name);

/** Signs in through the Wallet Standard `solana:signIn` path: the wallet builds the message itself. */
async function walletStandardSignIn(h: Harness, w: TestWallet, edit: (text: string) => string = t => t) {
  const c = h.client();
  const ch = await call(c, '/api/auth/challenge', json({wallet: w.address}));
  const signedMessage = edit(createSignInMessageText(ch.input));
  return {c, res: await c('/api/auth/verify', json({wallet: w.address, nonce: ch.nonce, signature: w.sign(signedMessage), signedMessage}))};
}

async function publish(h: Harness, f: Fetch, title: string) {
  const {project} = await call(f, '/api/projects', json({spec: {...radar, title}}), 201);
  const pub = await call(f, `/api/projects/${project.id}/publish`, json({category: 'solana', license: 'CC-BY-4.0'}), 201);
  const detail = await call(h.client(), `/api/apps/${pub.application.slug}`);
  return {slug: pub.application.slug as string, appId: detail.application.id as string, publicationId: detail.provenance.publicationId as string, hash: detail.provenance.contentHash as string};
}

// ── Identity ────────────────────────────────────────────────────────────────

async function identity(h: Harness) {
  const [adaW, benW, extraW, otherW] = [testWallet(), testWallet(), testWallet(), testWallet()];
  const anon = h.client();

  // Challenges carry Wallet Standard sign-in input bound to the domain, chain and expiry.
  const ch = await call(anon, '/api/auth/challenge', json({wallet: adaW.address}));
  assert.equal(ch.input.address, adaW.address);
  assert.equal(ch.input.chainId, 'mainnet');
  assert.match(ch.message, /^127\.0\.0\.1:\d+ wants you to sign in with your Solana account:/);
  assert.equal(ch.message, createSignInMessageText(ch.input), 'the message is exactly the SIWS text a wallet builds');

  // Invalid signature: another key signs the challenge. The challenge is burned by the attempt.
  const bad = await anon('/api/auth/verify', json({wallet: adaW.address, nonce: ch.nonce, signature: otherW.sign(ch.message)}));
  assert.equal(bad.status, 401);
  assert.match((await bad.json()).error, /Signature does not match/);
  await call(anon, '/api/auth/verify', json({wallet: adaW.address, nonce: ch.nonce, signature: adaW.sign(ch.message)}), 401);
  // Malformed signature and a challenge used by a different wallet.
  const ch2 = await call(anon, '/api/auth/challenge', json({wallet: adaW.address}));
  await call(anon, '/api/auth/verify', json({wallet: adaW.address, nonce: ch2.nonce, signature: 'not-a-signature'}), 401);
  const ch3 = await call(anon, '/api/auth/challenge', json({wallet: adaW.address}));
  await call(anon, '/api/auth/verify', json({wallet: benW.address, nonce: ch3.nonce, signature: benW.sign(ch3.message)}), 401);

  // Replay: a valid signature works exactly once.
  const ch4 = await call(anon, '/api/auth/challenge', json({wallet: adaW.address}));
  const signed = {wallet: adaW.address, nonce: ch4.nonce, signature: adaW.sign(ch4.message)};
  await call(h.client(), '/api/auth/verify', json(signed));
  const replay = await call(h.client(), '/api/auth/verify', json(signed), 401);
  assert.match(replay.error, /invalid, expired or already used/);

  // Wallet Standard `solana:signIn`: the wallet-built message is accepted when every field matches…
  const ok = await walletStandardSignIn(h, benW);
  assert.equal(ok.res.status, 200);
  // …and rejected for the wrong network, another domain or a changed expiry.
  for (const [edit, reason] of [
    [(t: string) => t.replace('Chain ID: mainnet', 'Chain ID: devnet'), /Wrong network/],
    [(t: string) => t.replace(/^127\.0\.0\.1:\d+/, 'evil.example'), /different domain/],
    [(t: string) => t.replace(/Expiration Time: .*/, 'Expiration Time: 2099-01-01T00:00:00.000Z'), /different expirationTime/],
  ] as const) {
    const r = await walletStandardSignIn(h, benW, edit);
    assert.equal(r.res.status, 401);
    assert.match((await r.res.json()).error, reason);
  }

  // ── Linking a second wallet ──
  const ada = await h.signIn(adaW), ben = ok.c;
  const adaId = (await call(ada, '/api/me')).creator.id;
  await call(anon, '/api/auth/link/challenge', json({wallet: extraW.address}), 401);
  // A sign-in challenge cannot be used to link, and a link challenge cannot sign in.
  const signinCh = await call(ada, '/api/auth/challenge', json({wallet: extraW.address}));
  assert.match((await call(ada, '/api/auth/link', json({wallet: extraW.address, nonce: signinCh.nonce, signature: extraW.sign(signinCh.message)}), 401)).error, /different purpose/);
  const linkForSignin = await call(ada, '/api/auth/link/challenge', json({wallet: extraW.address}));
  assert.match(linkForSignin.message, new RegExp(`Link this wallet to FOUNDRY account ${adaId}`));
  assert.match((await call(anon, '/api/auth/verify', json({wallet: extraW.address, nonce: linkForSignin.nonce, signature: extraW.sign(linkForSignin.message)}), 401)).error, /different purpose/);
  // Unauthorized account linking: Ben cannot redeem a link challenge issued to Ada's account.
  const adasCh = await call(ada, '/api/auth/link/challenge', json({wallet: extraW.address}));
  assert.match((await call(ben, '/api/auth/link', json({wallet: extraW.address, nonce: adasCh.nonce, signature: extraW.sign(adasCh.message)}), 401)).error, /different account/);
  // Linking needs the new wallet's own signature.
  const ch5 = await call(ada, '/api/auth/link/challenge', json({wallet: extraW.address}));
  await call(ada, '/api/auth/link', json({wallet: extraW.address, nonce: ch5.nonce, signature: adaW.sign(ch5.message)}), 401);
  const ch6 = await call(ada, '/api/auth/link/challenge', json({wallet: extraW.address}));
  await call(ada, '/api/auth/link', json({wallet: extraW.address, nonce: ch6.nonce, signature: extraW.sign(ch6.message)}), 201);
  assert.deepEqual((await call(ada, '/api/auth/wallets')).map((w: {wallet: string; primary: boolean}) => [w.wallet, w.primary]), [[adaW.address, true], [extraW.address, false]]);
  // The linked wallet signs in to the same account; it cannot be moved to another account.
  const viaLinked = await h.signIn(extraW);
  assert.equal((await call(viaLinked, '/api/me')).creator.id, adaId);
  await call(ben, '/api/auth/link/challenge', json({wallet: extraW.address}), 409);
  await call(ben, '/api/auth/link/challenge', json({wallet: adaW.address}), 409);
  await call(ada, '/api/auth/link/challenge', json({wallet: benW.address}), 409);
  await call(ben, `/api/auth/wallets/${extraW.address}`, {method: 'DELETE'}, 404);
  return {adaW, benW, extraW};
}

test('sign-in challenges expire after five minutes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foundry-auth-'));
  const store = createJsonStore(dir);
  await store.init();
  let t = Date.parse('2026-12-10T12:00:00Z');
  const auth = createAuthService(store, {sessionTtlMs: 3_600_000, adminWallets: new Set(), now: () => new Date(t)});
  const w = testWallet();
  const ch = await auth.challenge(w.address, 'https://foundry.example');
  t += 5 * 60_000 + 1;
  await assert.rejects(auth.verify({wallet: w.address, nonce: ch.nonce, signature: w.sign(ch.message)}), /invalid, expired or already used/);
  const ch2 = await auth.challenge(w.address, 'https://foundry.example');
  t += 4 * 60_000;
  assert.equal((await auth.verify({wallet: w.address, nonce: ch2.nonce, signature: w.sign(ch2.message)})).creator.wallet, w.address);
  await store.close();
});

// ── Attestations ────────────────────────────────────────────────────────────

async function attestations(h: Harness, w: {adaW: TestWallet; benW: TestWallet; extraW: TestWallet}) {
  const ada = await h.signIn(w.adaW), ben = await h.signIn(w.benW), anon = h.client();
  const app = await publish(h, ada, 'Attested Radar');
  const base = `/api/publications/${app.publicationId}`;

  await call(anon, `${base}/onchain-attestation/prepare`, json({wallet: w.adaW.address}), 401);
  await call(ben, `${base}/onchain-attestation/prepare`, json({wallet: w.benW.address}), 403);
  await call(ada, `${base}/onchain-attestation/prepare`, json({wallet: w.benW.address}), 400);

  // The creator signs with a linked wallet; the memo carries only identifiers and the hash.
  const prep = await call(ada, `${base}/onchain-attestation/prepare`, json({wallet: w.extraW.address}));
  assert.equal(prep.network, 'devnet');
  assert.equal(prep.memo, `foundry:attest:v1 pub=${app.publicationId} hash=${app.hash} app=${app.slug}@1 creator=${w.extraW.address}`);
  assert.match(prep.disclaimer, /does not prove that any market data is accurate/);
  const sig = h.devnet.submit(prep.transaction, w.extraW);
  const rec = await call(ada, `${base}/onchain-attestation`, json({signature: sig}), 201);
  assert.equal(rec.wallet, w.extraW.address);
  assert.equal(rec.explorerUrl, `https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  // Idempotent for the same transaction; a second, different attestation is refused.
  await call(ada, `${base}/onchain-attestation`, json({signature: sig}), 201);
  await call(ada, `${base}/onchain-attestation/prepare`, json({wallet: w.adaW.address}), 409);

  // Anyone can read the record and have the server re-verify it from devnet.
  const prov = await call(anon, `${base}/provenance`);
  assert.equal(prov.hashMatches, true);
  assert.equal(prov.recomputedHash, app.hash);
  assert.equal(prov.onchain.length, 1);
  const verified = await call(anon, `${base}/provenance/verify`);
  assert.equal(verified.attestations[0].valid, true, JSON.stringify(verified.attestations[0].checks));
  // The public inspector decodes the attestation from the transaction.
  const inspected = await call(anon, `/api/solana/inspect/${sig}?network=devnet`);
  assert.equal(inspected.attestation.publication, app.publicationId);
  assert.equal(inspected.signers[0], w.extraW.address);

  // ── Invalid attestations (each against a fresh publication) ──
  const other = await publish(h, ada, 'Second Radar');
  const ob = `/api/publications/${other.publicationId}/onchain-attestation`;
  const memo = (o: Partial<{publication: string; contentHash: string; creator: string; version: number}> = {}) =>
    attestationMemo({publication: other.publicationId, contentHash: other.hash, app: other.slug, version: 1, creator: w.adaW.address, ...o});
  const cases: [string, Parameters<typeof h.devnet.plant>[0], string[]][] = [
    ['hash mismatch', {signers: [w.adaW.address], memos: [memo({contentHash: `sha256:${'0'.repeat(64)}`})]}, ['Specification hash']],
    ['another publication', {signers: [w.adaW.address], memos: [memo({publication: app.publicationId})]}, ['Publication']],
    ['wrong version', {signers: [w.adaW.address], memos: [memo({version: 7})]}, ['Version']],
    ['not signed by the named wallet', {signers: [w.benW.address], memos: [memo()]}, ['Signed by creator wallet']],
    ['a wallet outside the creator account', {signers: [w.benW.address], memos: [memo({creator: w.benW.address})]}, ['Creator wallet']],
    ['failed transaction', {signers: [w.adaW.address], memos: [memo()], err: {InstructionError: [0, 'Custom']}}, ['Transaction succeeded']],
    ['no memo', {signers: [w.adaW.address], memos: ['hello']}, ['Attestation memo']],
  ];
  for (const [name, plant, expected] of cases) {
    const body = await call(ada, ob, json({signature: h.devnet.plant(plant)}), 422);
    assert.deepEqual(failed(body), expected, name);
  }
  assert.deepEqual(failed(await call(ada, ob, json({signature: fakeSignature()}), 422)), ['Transaction'], 'unknown transaction');
  await call(ada, ob, json({signature: 'abc'}), 400);
  // A transaction already recorded for another publication cannot be reused.
  await call(ada, ob, json({signature: sig}), 422);
  assert.equal((await call(anon, `/api/publications/${other.publicationId}/provenance`)).onchain.length, 0);
}

// ── Payments ────────────────────────────────────────────────────────────────

async function payments(h: Harness, treasury: string, staffW: TestWallet) {
  const [sellerW, buyerW, attackerW] = [testWallet(), testWallet(), testWallet()];
  const seller = await h.signIn(sellerW), buyer = await h.signIn(buyerW), staff = await h.signIn(staffW);
  const app = await publish(h, seller, 'Premium Radar');
  await call(seller, '/api/me/profile', {method: 'PATCH', body: JSON.stringify({acceptsTips: true})});
  await call(seller, '/api/marketplace/listings', json({itemType: 'template', itemId: app.appId, priceMinor: 500}), 400);
  const listing = await call(seller, '/api/marketplace/listings', json({itemType: 'template', itemId: app.appId, priceMinor: 50_000_000}), 201);
  assert.equal(listing.currency, 'SOL');
  // Simulated purchases are not available when real devnet payments are on.
  await call(buyer, `/api/marketplace/listings/${listing.id}/purchase`, json({}), 409);

  // ── Preview ──
  await call(buyer, '/api/payments/intents', json({kind: 'purchase', listingId: listing.id, wallet: attackerW.address}), 400);
  const intent = await call(buyer, '/api/payments/intents', json({kind: 'purchase', listingId: listing.id, wallet: buyerW.address}), 201);
  assert.equal(intent.network, 'devnet');
  assert.deepEqual(intent.recipients.map((r: {role: string; wallet: string; lamports: number}) => [r.role, r.wallet, r.lamports]), [['creator', sellerW.address, 42_500_000], ['platform', treasury, 7_500_000]]);
  assert.equal(intent.totalLamports, 50_000_000);
  assert.equal(intent.platformFeeBps, 1500);
  assert.equal(intent.memo, paymentMemo(intent.id));
  // Asking again returns the same open intent (idempotent), as does an explicit idempotency key.
  assert.equal((await call(buyer, '/api/payments/intents', json({kind: 'purchase', listingId: listing.id, wallet: buyerW.address}))).id, intent.id);
  const keyed = await call(buyer, '/api/payments/intents', json({kind: 'tip', slug: app.slug, lamports: 2_000_000, wallet: buyerW.address, idempotencyKey: 'tip-key-0001'}), 201);
  assert.equal((await call(buyer, '/api/payments/intents', json({kind: 'tip', slug: app.slug, lamports: 9_000_000, wallet: buyerW.address, idempotencyKey: 'tip-key-0001'}))).id, keyed.id);
  await call(h.client(), `/api/payments/intents/${intent.id}`, undefined, 401);
  await call(seller, `/api/payments/intents/${intent.id}`, undefined, 404);

  // ── Not paid yet: confirming with an unknown signature changes nothing ──
  const ip = `/api/payments/intents/${intent.id}`;
  await call(buyer, `${ip}/confirm`, json({signature: fakeSignature()}), 409);
  // Remixing the premium template needs the purchase.
  await call(buyer, `/api/apps/${app.slug}/remix`, json({}), 403);

  // ── Pay with the server-built transaction and confirm ──
  const {transaction} = await call(buyer, `${ip}/transaction`, json({}));
  const paid = h.devnet.submit(transaction, buyerW);
  const confirmed = await call(buyer, `${ip}/confirm`, json({signature: paid}));
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.duplicate, false);
  assert.ok(confirmed.checks.every((c: {ok: boolean}) => c.ok));
  // Duplicate confirmation: same result, one record.
  const dup = await call(buyer, `${ip}/confirm`, json({signature: paid}));
  assert.equal(dup.duplicate, true);
  const mine = await call(buyer, '/api/me/payments');
  assert.equal(mine.paid.filter((p: {txSignature: string}) => p.txSignature === paid).length, 1);
  assert.equal(mine.paid[0].status, 'confirmed');
  assert.equal(mine.paid[0].creatorShareMinor + mine.paid[0].platformShareMinor, 50_000_000);
  await call(buyer, `/api/apps/${app.slug}/remix`, json({}), 201);
  await call(buyer, '/api/payments/intents', json({kind: 'purchase', listingId: listing.id, wallet: buyerW.address}), 409);
  // The same transaction cannot confirm a different payment.
  await call(buyer, `/api/payments/intents/${keyed.id}/confirm`, json({signature: paid}), 409);

  // ── Verification failures leave the intent pending ──
  const tipIntent = async (lamports: number) => call(buyer, '/api/payments/intents', json({kind: 'tip', slug: app.slug, lamports, wallet: buyerW.address}), 201);
  const tx = async (id: string) => (await call(buyer, `/api/payments/intents/${id}/transaction`, json({}))).transaction as string;
  const wrongRecipient = await tipIntent(3_000_000);
  const redirected = h.devnet.submit(await tx(wrongRecipient.id), buyerW, {tamper: o => ({...o, transfers: o.transfers!.map(t => t.to === sellerW.address ? {...t, to: attackerW.address} : t)})});
  assert.deepEqual(failed(await call(buyer, `/api/payments/intents/${wrongRecipient.id}/confirm`, json({signature: redirected}), 422)), ['Creator transfer', 'No other transfers']);
  const short = await tipIntent(4_000_000);
  const underpaid = h.devnet.submit(await tx(short.id), buyerW, {tamper: o => ({...o, transfers: o.transfers!.map(t => t.to === treasury ? {...t, lamports: t.lamports - 1} : t)})});
  assert.deepEqual(failed(await call(buyer, `/api/payments/intents/${short.id}/confirm`, json({signature: underpaid}), 422)), ['Platform transfer']);
  const reverted = await tipIntent(5_000_000);
  const failedTx = h.devnet.submit(await tx(reverted.id), buyerW, {err: {InstructionError: [0, {Custom: 1}]}});
  assert.deepEqual(failed(await call(buyer, `/api/payments/intents/${reverted.id}/confirm`, json({signature: failedTx}), 422)), ['Transaction succeeded']);
  const stranger = await tipIntent(6_000_000);
  const otherPayer = h.devnet.plant({signers: [attackerW.address], transfers: [{from: attackerW.address, to: sellerW.address, lamports: 5_700_000}, {from: attackerW.address, to: treasury, lamports: 300_000}], memos: [paymentMemo(stranger.id)]});
  assert.deepEqual(failed(await call(buyer, `/api/payments/intents/${stranger.id}/confirm`, json({signature: otherPayer}), 422)), ['Payer', 'Creator transfer', 'Platform transfer', 'No other transfers']);
  for (const i of [wrongRecipient, short, reverted, stranger]) assert.equal((await call(buyer, `/api/payments/intents/${i.id}`)).status, 'pending');

  // ── Cancelled: the wallet request was rejected, nothing was paid ──
  const cancelled = await tipIntent(7_000_000);
  assert.equal((await call(buyer, `/api/payments/intents/${cancelled.id}/cancel`, json({}))).status, 'cancelled');
  await call(buyer, `/api/payments/intents/${cancelled.id}/transaction`, json({}), 409);
  await call(buyer, `/api/payments/intents/${cancelled.id}/confirm`, json({signature: fakeSignature()}), 409);

  // ── Reconciliation finds payments the client never reported ──
  const unreported = await tipIntent(8_000_000);
  h.devnet.submit(await tx(unreported.id), buyerW);
  const lateCancel = await tipIntent(9_000_000);
  const lateTx = await tx(lateCancel.id);
  await call(buyer, `/api/payments/intents/${lateCancel.id}/cancel`, json({}));
  h.devnet.submit(lateTx, buyerW); // the wallet had already sent it
  const stale = await tipIntent(1_000_000);
  await h.store.repo.update('paymentIntents', {id: stale.id}, {expiresAt: new Date(Date.now() - 1000).toISOString()});
  await call(buyer, '/api/admin/payments/reconcile', json({}), 403);
  const {results} = await call(staff, '/api/admin/payments/reconcile', json({}));
  const statusOf = (id: string) => results.find((r: {id: string}) => r.id === id)?.status;
  assert.equal(statusOf(unreported.id), 'confirmed');
  assert.equal(statusOf(lateCancel.id), 'confirmed');
  assert.match((await call(buyer, `/api/payments/intents/${lateCancel.id}`)).failureReason, /after the intent was cancelled; honoured/);
  assert.equal(statusOf(stale.id), 'expired');
  assert.equal(statusOf(wrongRecipient.id), 'pending', 'an invalid payment is never confirmed by reconciliation');
  const received = (await call(seller, '/api/me/payments')).received;
  assert.equal(received.filter((p: {status: string}) => p.status === 'confirmed').length, 3, 'purchase + two reconciled tips');
}

async function suite(h: Harness, treasury: string, staffW: TestWallet) {
  const wallets = await identity(h);
  await attestations(h, wallets);
  await payments(h, treasury, staffW);
}

const env = (treasury: string, staff: string) => ({AUTH_RATE_PER_MINUTE: '1000', SOCIAL_RATE_PER_MINUTE: '1000', MARKETPLACE_MODE: 'devnet', PLATFORM_TREASURY_WALLET: treasury, ADMIN_WALLETS: staff, ALLOW_ANONYMOUS_PUBLISH: 'false'});

test('Solana identity, attestations and devnet payments (JSON store)', async () => {
  const treasury = testWallet().address, staff = testWallet();
  const h = await startHarness(env(treasury, staff.address));
  try { await suite(h, treasury, staff); } finally { await h.close(); }
});

test('Solana identity, attestations and devnet payments (PostgreSQL)', {skip: !TEST_DATABASE_URL && 'TEST_DATABASE_URL not set'}, async () => {
  const url = new URL(TEST_DATABASE_URL!);
  const name = `${url.pathname.slice(1)}_solana`;
  const c = new pg.Client({connectionString: TEST_DATABASE_URL});
  await c.connect();
  await c.query(`drop database if exists "${name}" with (force)`);
  await c.query(`create database "${name}"`);
  await c.end();
  url.pathname = `/${name}`;
  const store = createPostgresStore({url: url.toString()});
  await store.init();
  const treasury = testWallet().address, staff = testWallet();
  const h = await startHarness(env(treasury, staff.address), {store});
  try {
    await suite(h, treasury, staff);
    // The database refuses to give one wallet to two accounts, or to rewrite a confirmed payment.
    const {rows: [creator]} = await store.pool.query('select id, wallet_address from creators limit 1');
    await assert.rejects(store.pool.query('insert into wallet_links (wallet, creator_id, linked_at) values ($1, $2, now())', [creator.wallet_address, creator.id]), /already identifies an account/);
    await assert.rejects(store.pool.query(`update payment_records set tx_signature = 'x' where status = 'confirmed'`), /immutable/);
    await assert.rejects(store.pool.query(`update payment_intents set network = 'mainnet'`), /payment_intents_network/);
  } finally { await h.close(); await store.close(); }
});

test('wrong networks are rejected before any verification', async () => {
  const treasury = testWallet().address, staff = testWallet();
  const wrong = createFakeCluster('wrong');
  const h = await startHarness(env(treasury, staff.address), {devnetRpc: makeSolanaRpc('http://wrong', {network: 'devnet', fetcher: wrong.fetcher})});
  try {
    const aW = testWallet();
    const a = await h.signIn(aW);
    const app = await publish(h, a, 'Wrong Network Radar');
    const r = await call(a, `/api/publications/${app.publicationId}/onchain-attestation`, json({signature: fakeSignature()}), 502);
    assert.equal(r.code, 'wrong_network');
    assert.match(r.error, /is not Solana devnet/);
    await call(a, `/api/publications/${app.publicationId}/onchain-attestation/prepare`, json({wallet: aW.address}), 502);
    assert.equal(wrong.calls.includes('getTransaction'), false, 'no transaction is read from the wrong cluster');
  } finally { await h.close(); }
});

test('mainnet payments cannot be enabled, and devnet payments need a treasury address', () => {
  assert.throws(() => loadConfig({NODE_ENV: 'test', MARKETPLACE_MODE: 'mainnet'}, ROOT), (e: unknown) => e instanceof ConfigError && /security and legal review/.test(String((e as ConfigError).message ?? (e as ConfigError).issues)));
  assert.throws(() => loadConfig({NODE_ENV: 'test', MARKETPLACE_MODE: 'devnet'}, ROOT), ConfigError);
  assert.equal(loadConfig({NODE_ENV: 'test', MARKETPLACE_MODE: 'devnet', PLATFORM_TREASURY_WALLET: testWallet().address}, ROOT).marketplace.mode, 'devnet');
});

test('payments and attestations are off unless the server enables them', async () => {
  const h = await startHarness({ALLOW_ANONYMOUS_PUBLISH: 'false', SOLANA_ATTESTATIONS: 'off'});
  try {
    const aW = testWallet();
    const a = await h.signIn(aW);
    const app = await publish(h, a, 'Plain Radar');
    await call(a, `/api/publications/${app.publicationId}/onchain-attestation/prepare`, json({wallet: aW.address}), 403);
    await call(a, '/api/payments/intents', json({kind: 'tip', slug: app.slug, lamports: 1_000_000, wallet: aW.address}), 403);
    const info = await call(h.client(), '/api/solana/info');
    assert.equal(info.payments.mainnet, 'disabled pending security and legal review');
  } finally { await h.close(); }
});

test('the RPC client refuses methods that are not read-only queries', async () => {
  const rpc = makeSolanaRpc('http://fake', {network: 'devnet', fetcher: createFakeCluster('devnet').fetcher});
  for (const m of ['sendTransaction', 'requestAirdrop', 'simulateTransaction']) await assert.rejects(rpc.call(m, []), /not allowed/);
});
