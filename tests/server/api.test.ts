import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {apps, graphApps} from '../../src/core/templates.ts';
import {verifyWalletSignature} from '../../src/server/auth/solana-signature.ts';
import {startHarness, testWallet, json, type Harness} from '../helpers.ts';

let h: Harness;
before(async () => { h = await startHarness({ADMIN_WALLETS: ''}); });
after(async () => { await h.close(); });

test('wallet sign-in: challenge → signature → HttpOnly session; replay and forgery rejected', async () => {
  const w = testWallet();
  const c = h.client();
  const ch = await (await c('/api/auth/challenge', json({wallet: w.address}))).json();
  assert.match(ch.message, new RegExp(`^127\\.0\\.0\\.1:\\d+ wants you to sign in with your Solana account:\\n${w.address}\\n`));
  assert.match(ch.message, /will not trigger a blockchain transaction/);
  const forged = await c('/api/auth/verify', json({wallet: w.address, nonce: ch.nonce, signature: testWallet().sign(ch.message)}));
  assert.equal(forged.status, 401);
  const replay = await c('/api/auth/verify', json({wallet: w.address, nonce: ch.nonce, signature: w.sign(ch.message)}));
  assert.equal(replay.status, 401, 'a challenge is consumed by the first attempt, even a failed one');
  const ch2 = await (await c('/api/auth/challenge', json({wallet: w.address}))).json();
  const okRes = await c('/api/auth/verify', json({wallet: w.address, nonce: ch2.nonce, signature: w.sign(ch2.message)}));
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get('set-cookie')!, /^foundry_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
  const me = await (await c('/api/me')).json();
  assert.equal(me.creator.wallet, w.address);
  assert.match(me.creator.displayName, /^Creator /);
  assert.equal((await c('/api/auth/challenge', json({wallet: 'not-a-wallet'}))).status, 400);
  await c('/api/auth/logout', json({}));
  assert.equal((await (await c('/api/me')).json()).creator, null);
});

test('publishing v2 graphs: validation, semantic errors, verified creator, content hash', async () => {
  const anon = h.client();
  const bad = await anon('/api/publications', json({spec: {...graphApps[0], nodes: [...graphApps[0]!.nodes, {id: 'x', op: 'filter', input: 'ghost', where: 'true'}]}}));
  assert.equal(bad.status, 400);
  const badBody = await bad.json();
  assert.equal(badBody.code, 'validation_failed');
  assert.match(badBody.error, /nodes\.6\.input: Unknown input node "ghost"/);
  assert.ok(Array.isArray(badBody.details));

  const w = testWallet();
  const c = await h.signIn(w);
  const res = await c('/api/publications', json({spec: graphApps[0]}));
  assert.equal(res.status, 201);
  const p = await res.json();
  assert.equal(p.specVersion, 2);
  assert.match(p.contentHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(p.creator.wallet, w.address);
  assert.deepEqual(p.sources, ['pools']);
  const again = await (await c('/api/publications', json({spec: graphApps[0]}))).json();
  assert.equal(again.contentHash, p.contentHash, 'identical specs share a content address');
  assert.notEqual(again.id, p.id, 'but each publish is its own immutable version');
});

test('remix lineage, diff against parent and marketplace ranking', async () => {
  const c = await h.signIn(testWallet());
  const root = await (await c('/api/publications', json({spec: apps[1]}))).json();
  const childSpec = {...graphApps[0]!, title: 'Radar remix', inputs: [{...graphApps[0]!.inputs[0]!, default: 50000}]};
  const child = await (await c('/api/publications', json({spec: childSpec, parent: root.id}))).json();
  const grandchild = await (await c('/api/publications', json({spec: {...childSpec, title: 'Deeper'}, parent: child.id}))).json();
  const lineage = await (await c(`/api/publications/${grandchild.id}/lineage`)).json();
  assert.deepEqual(lineage.ancestors.map((a: {id: string}) => a.id), [child.id, root.id]);
  assert.deepEqual((await (await c(`/api/publications/${root.id}/lineage`)).json()).children.map((x: {id: string}) => x.id), [child.id]);
  const diff = await (await c(`/api/publications/${grandchild.id}/diff`)).json();
  assert.equal(diff.base, child.id);
  assert.deepEqual(diff.changes, [{path: 'title', change: 'changed', before: 'Radar remix', after: 'Deeper'}]);
  const v1diff = await (await c(`/api/publications/${child.id}/diff`)).json();
  assert.ok(v1diff.changes.length > 0, 'v1 parent diffed against v2 child through the upgraded graph');

  const ranked = await (await c('/api/marketplace?sort=remixed&limit=60')).json();
  assert.equal(ranked.items[0].remixCount >= 1, true);
  const search = await (await c('/api/marketplace?q=deeper')).json();
  assert.deepEqual(search.items.map((x: {id: string}) => x.id), [grandchild.id]);
  const coinsOnly = await (await c('/api/marketplace?source=coins&limit=60')).json();
  assert.ok(coinsOnly.items.every((x: {sources: string[]}) => x.sources.includes('coins')));
  const paged = await (await c('/api/marketplace?limit=1')).json();
  assert.equal(paged.items.length, 1);
  assert.equal(paged.hasMore, true);
});

test('attestation: creator signs the exact content hash once; others cannot', async () => {
  const w = testWallet();
  const c = await h.signIn(w);
  const p = await (await c('/api/publications', json({spec: apps[0]}))).json();
  const {message} = await (await c(`/api/publications/${p.id}/attestation-message`)).json();
  assert.match(message, new RegExp(`Content: ${p.contentHash}`));
  assert.equal((await c(`/api/publications/${p.id}/attestation`, json({signature: testWallet().sign(message)}))).status, 400);
  const signed = await (await c(`/api/publications/${p.id}/attestation`, json({signature: w.sign(message)}))).json();
  assert.equal(signed.attestation.wallet, w.address);
  assert.equal(verifyWalletSignature(w.address, signed.attestation.message, signed.attestation.signature), true, 'anyone can verify offline');
  assert.equal((await c(`/api/publications/${p.id}/attestation`, json({signature: w.sign(message)}))).status, 403, 'only once');
  const stranger = await h.signIn(testWallet());
  assert.equal((await stranger(`/api/publications/${p.id}/attestation-message`)).status, 403);
  assert.equal((await h.client()(`/api/publications/${p.id}/attestation-message`)).status, 401);
});

test('moderation: owners unlist, admins remove; removed versions disappear from public reads', async () => {
  const adminWallet = testWallet();
  const h2 = await startHarness({ADMIN_WALLETS: adminWallet.address});
  try {
    const owner = await h2.signIn(testWallet());
    const p = await (await owner('/api/publications', json({spec: apps[2]}))).json();
    assert.equal((await owner(`/api/publications/${p.id}/status`, json({status: 'unlisted'}))).status, 200);
    assert.equal((await (await h2.client()('/api/marketplace')).json()).items.length, 0, 'unlisted hidden from marketplace');
    assert.equal((await h2.client()(`/api/publications/${p.id}`)).status, 200, 'but reachable by link');
    assert.equal((await owner(`/api/publications/${p.id}/status`, json({status: 'removed'}))).status, 403);
    const admin = await h2.signIn(adminWallet);
    assert.equal((await (await admin('/api/me')).json()).creator.role, 'admin');
    assert.equal((await admin(`/api/publications/${p.id}/status`, json({status: 'removed', reason: 'spam'}))).status, 200);
    const pub = await h2.client()(`/api/publications/${p.id}`);
    assert.equal(pub.status, 404);
    assert.match((await pub.json()).error, /removed by moderation/);
    assert.equal((await h2.client()('/api/publications', json({spec: apps[0], parent: p.id}))).status, 400, 'cannot remix removed');
    const audit = await (await admin(`/api/publications/${p.id}/moderation`)).json();
    assert.deepEqual(audit.map((e: {action: string}) => e.action), ['status:unlisted', 'status:removed']);
    assert.equal((await owner(`/api/publications/${p.id}/moderation`)).status, 403);
  } finally { await h2.close(); }
});

test('anonymous publishing can be disabled (production default)', async () => {
  const h3 = await startHarness({ALLOW_ANONYMOUS_PUBLISH: 'false'});
  try {
    const res = await h3.client()('/api/publications', json({spec: apps[0]}));
    assert.equal(res.status, 401);
    assert.match((await res.json()).error, /Sign in with a Solana wallet/);
    const c = await h3.signIn(testWallet());
    assert.equal((await c('/api/publications', json({spec: apps[0]}))).status, 201);
  } finally { await h3.close(); }
});

test('drafts are private to their creator', async () => {
  const a = await h.signIn(testWallet()), b = await h.signIn(testWallet());
  const d = await (await a('/api/drafts', json({spec: {title: 'WIP', anything: true}}))).json();
  assert.equal(d.title, 'WIP');
  const updated = await (await a('/api/drafts', json({id: d.id, spec: {title: 'WIP 2'}}))).json();
  assert.equal(updated.id, d.id);
  assert.equal((await (await a('/api/drafts')).json()).length, 1);
  assert.equal((await b(`/api/drafts/${d.id}`)).status, 404, 'existence is not revealed');
  assert.equal((await b('/api/drafts', json({id: d.id, spec: {title: 'hijack'}}))).status, 404);
  assert.equal((await b(`/api/drafts/${d.id}`, {method: 'DELETE'})).status, 404);
  assert.equal((await h.client()('/api/drafts')).status, 401);
  assert.equal((await a(`/api/drafts/${d.id}`, {method: 'DELETE'})).status, 200);
});

test('profiles, validation endpoint, security headers, errors and limits', async () => {
  const w = testWallet();
  const c = await h.signIn(w);
  const me = await (await c('/api/me', {method: 'PATCH', body: JSON.stringify({displayName: '  Ada  ', bio: 'Builds radars'})})).json();
  assert.equal(me.creator.displayName, 'Ada');
  assert.equal((await c('/api/me', {method: 'PATCH', body: JSON.stringify({displayName: ''})})).status, 400);
  const profile = await (await h.client()(`/api/creators/${me.creator.id}`)).json();
  assert.equal(profile.creator.bio, 'Builds radars');

  const v = await (await h.client()('/api/validate', json({spec: graphApps[0]}))).json();
  assert.equal(v.ok, true);
  assert.deepEqual(v.order.slice(0, 2), ['pools', 'liquid']);
  const invalid = await (await h.client()('/api/validate', json({spec: {type: 'foundry'}}))).json();
  assert.equal(invalid.ok, false);

  const res = await h.client()('/api/nope');
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.code, 'not_found');
  assert.match(body.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(res.headers.get('x-request-id'), body.requestId);
  assert.equal((await h.client()('/api/publications', {method: 'DELETE'})).status, 405);
  assert.equal((await h.client()('/api/publications', {method: 'POST', body: '[1]'})).status, 400);
  assert.equal((await h.client()('/api/auth/logout', {method: 'POST', body: '{}', headers: {origin: 'https://evil.example'}})).status, 403);
  const health = await (await h.client()('/api/health')).json();
  assert.equal(health.status, 'ok');
  assert.equal(health.storage.driver, 'json');
});

test('publish rate limit returns 429 with Retry-After', async () => {
  const h4 = await startHarness({PUBLISH_RATE_PER_MINUTE: '2'});
  try {
    const c = h4.client();
    for (let i = 0; i < 2; i++) assert.equal((await c('/api/publications', json({spec: apps[0]}))).status, 201);
    const limited = await c('/api/publications', json({spec: apps[0]}));
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
  } finally { await h4.close(); }
});
