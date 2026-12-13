// Creator ecosystem workflows over real HTTP with several signed-in accounts: ownership
// enforcement, unauthorized access, publishing immutable versions, rollback, unpublishing,
// remix attribution and family trees, discovery from recorded usage, community, moderation,
// devnet-demo marketplace splits, workspaces and account deletion. Runs against the JSON store
// and, when TEST_DATABASE_URL is set, against PostgreSQL (including the immutability triggers).
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {originals} from '../../src/core/app/templates.ts';
import {createPostgresStore} from '../../src/server/persistence/postgres/store.ts';
import {ConstraintError} from '../../src/server/persistence/repo.ts';
import {TEST_DATABASE_URL, json, startHarness, testWallet, type Harness} from '../helpers.ts';

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;
const radar = structuredClone(originals[3]) as Record<string, unknown> & {graph: {id: string; config: Record<string, unknown>}[]; title: string; description: string};
const patch = (body: unknown) => ({method: 'PATCH', body: JSON.stringify(body)});
const del = {method: 'DELETE'};

async function call(f: Fetch, path: string, init?: RequestInit, expect = 200) {
  const r = await f(path, init);
  const body = await r.json();
  assert.equal(r.status, expect, `${init?.method ?? 'GET'} ${path} → ${r.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

async function workflow(h: Harness, admin: ReturnType<typeof testWallet>) {
  const [adaW, benW, cyW] = [testWallet(), testWallet(), testWallet()];
  const [ada, ben, cy, staff] = await Promise.all([h.signIn(adaW), h.signIn(benW), h.signIn(cyW), h.signIn(admin)]);
  const anon = h.client();

  // ── Anonymous visitors can discover but not create ──
  await call(anon, '/api/discover');
  await call(anon, '/api/projects', json({spec: radar}), 401);

  // ── Projects: persistent drafts with conflict detection; private to their workspace ──
  const {project} = await call(ada, '/api/projects', json({spec: radar}), 201);
  const p = `/api/projects/${project.id}`;
  await call(ada, `${p}/draft`, json({spec: {...radar, title: 'Pool Radar'}, revision: 1}));
  await call(ada, `${p}/draft`, json({spec: radar, revision: 1}), 409);
  for (const [path, init] of [[p, undefined], [`${p}/draft`, json({spec: radar, revision: 2})], [`${p}/publish`, json({})]] as const) {
    assert.equal((await ben(path, init)).status, 404, `ben ${path}`);
    assert.equal((await anon(path, init)).status, 401, `anon ${path}`);
  }

  // ── Publish v1 ──
  const pub1 = await call(ada, `${p}/publish`, json({category: 'solana', tags: ['pools'], license: 'CC-BY-4.0', notes: 'First release'}), 201);
  const slug = pub1.application.slug as string;
  assert.equal(slug, 'pool-radar');
  assert.equal(pub1.version.number, 1);
  const v1 = await call(anon, `/api/apps/${slug}`);
  assert.equal(v1.application.title, 'Pool Radar');
  assert.equal(v1.application.owner.displayName.startsWith('Creator '), true);
  assert.equal(v1.remix.allowed, true);
  const v1Hash = v1.provenance.contentHash, v1Pub = v1.provenance.publicationId;
  assert.equal((await call(anon, `/api/publications/${v1Pub}`)).application.slug, slug);

  // ── v2 changes a calculation; v1 is untouched ──
  const edited = structuredClone(radar);
  edited.title = 'Pool Radar';
  edited.graph.find(n => n.id === 'liquid')!.config.where = 'liquidity >= $minLiquidity * 2';
  await call(ada, `${p}/draft`, json({spec: edited, revision: 2}));
  assert.equal((await call(ada, `${p}/publish`, json({notes: 'Stricter filter'}), 201)).version.number, 2);
  const again = await call(anon, `/api/apps/${slug}/versions/1`);
  assert.equal(again.provenance.contentHash, v1Hash, 'publishing v2 never modifies v1');
  assert.equal(again.version.spec.graph.find((n: {id: string}) => n.id === 'liquid').config.where, 'liquidity >= $minLiquidity');
  const cmp = await call(anon, `/api/apps/${slug}/compare?from=1&to=2`);
  assert.deepEqual(cmp.changes.calculations, [{node: 'liquid', key: 'where', before: 'liquidity >= $minLiquidity', after: 'liquidity >= $minLiquidity * 2'}]);
  assert.equal(cmp.sameContent, false);

  // ── Only the creator manages the application ──
  for (const [path, init] of [[`/api/apps/${slug}`, patch({visibility: 'unlisted'})], [`/api/apps/${slug}/rollback`, json({to: 1})], [`/api/apps/${slug}/unpublish`, json({})]] as const) {
    assert.equal((await ben(path, init)).status, 404, `ben ${path}`);
    assert.equal((await anon(path, init)).status, 401, `anon ${path}`);
  }

  // ── Rollback publishes v3 with v1's content ──
  const rb = await call(ada, `/api/apps/${slug}/rollback`, json({to: 1}), 201);
  assert.deepEqual(rb, {number: 3, rolledBackFrom: 1});
  const v3 = await call(anon, `/api/apps/${slug}`);
  assert.equal(v3.version.number, 3);
  assert.equal(v3.provenance.contentHash, v1Hash);
  assert.notEqual(v3.provenance.publicationId, v1Pub);
  assert.deepEqual(v3.versions.map((v: {number: number}) => v.number), [3, 2, 1]);
  assert.equal((await call(anon, `/api/apps/${slug}/compare?from=1&to=3`)).sameContent, true);

  // Ada keeps a private change in her draft after publishing: remixes must never see it.
  await call(ada, `${p}/draft`, json({spec: {...edited, description: 'PRIVATE DRAFT NOTE'}, revision: 3}));

  // ── Remix with attribution ──
  const remix = await call(ben, `/api/apps/${slug}/remix`, json({}), 201);
  assert.equal(remix.source.version, 3);
  const benProject = await call(ben, `/api/projects/${remix.project.id}`);
  assert.equal(benProject.remixOf.slug, slug);
  assert.equal(benProject.draft.spec.title, 'Pool Radar remix');
  assert.doesNotMatch(JSON.stringify(benProject.draft.spec), /PRIVATE DRAFT NOTE/);
  assert.equal((await ada(`/api/projects/${remix.project.id}`)).status, 404, 'the source creator cannot open the remixer\'s project');
  const benPub = await call(ben, `/api/projects/${remix.project.id}/publish`, json({category: 'solana'}), 201);
  const benSlug = benPub.application.slug as string;
  const benApp = await call(anon, `/api/apps/${benSlug}`);
  assert.equal(benApp.origin.slug, slug);
  assert.equal(benApp.origin.version, 3);
  assert.equal((await call(anon, `/api/publications/${benApp.provenance.publicationId}`)).parent, v3.provenance.publicationId);
  const family = await call(anon, `/api/apps/${slug}/family`);
  assert.deepEqual(family.children.map((c: {slug: string; fromVersion: number}) => [c.slug, c.fromVersion]), [[benSlug, 3]]);
  assert.equal((await call(anon, `/api/apps/${benSlug}/family`)).ancestors[0].slug, slug);

  // ── Remix permissions ──
  await call(ada, `/api/apps/${slug}`, patch({remixPolicy: 'closed'}));
  assert.equal((await call(anon, `/api/apps/${slug}`)).remix.allowed, false);
  await call(cy, `/api/apps/${slug}/remix`, json({}), 403);
  await call(ada, `/api/apps/${slug}`, patch({remixPolicy: 'open'}));

  // ── Credentials never get published ──
  const leaky = await call(cy, '/api/projects', json({spec: {...radar, description: 'key CG-AbCdEfGhIjKlMnOpQrSt12'}}), 201);
  const leak = await call(cy, `/api/projects/${leaky.project.id}/publish`, json({}), 400);
  assert.match(leak.error, /CoinGecko API key/);

  // ── Recorded usage drives discovery; creators' own use does not count ──
  const ev = (f: Fetch, kind: string, s = slug) => call(f, `/api/apps/${s}/events`, json({kind, version: 3}));
  assert.equal((await ev(anon, 'view')).recorded, true);
  assert.equal((await ev(anon, 'run')).recorded, true);
  assert.equal((await ev(anon, 'run')).recorded, false, 'repeat within 30 minutes');
  assert.equal((await ev(ada, 'run')).reason, 'creator');
  await ev(cy, 'run');
  const home = await call(anon, '/api/discover');
  assert.equal(home.trending[0].slug, slug);
  assert.deepEqual(new Set(home.recent.map((c: {slug: string}) => c.slug)), new Set([slug, benSlug]));
  const ranked = await call(anon, '/api/apps?sort=trending');
  assert.ok(ranked.items.every((c: {stats: {trending: number}}) => c.stats.trending > 0), 'no app without recorded activity is called trending');
  assert.equal((await call(anon, '/api/apps?q=radar&category=solana')).total, 2);
  assert.equal((await call(cy, '/api/discover')).recentlyViewed[0].slug, slug);

  // ── Favourites, reviews, comments ──
  assert.equal((await call(ben, `/api/apps/${slug}/favourite`, json({}))).count, 1);
  await call(ada, `/api/apps/${slug}/reviews`, json({rating: 5}), 403);
  await call(ben, `/api/apps/${slug}/reviews`, json({rating: 6}), 400);
  await call(ben, `/api/apps/${slug}/reviews`, json({rating: 4, body: 'Useful filter'}));
  await call(cy, `/api/apps/${slug}/reviews`, json({rating: 2}));
  const detail = await call(anon, `/api/apps/${slug}`);
  assert.deepEqual(detail.stats.rating, {average: 3, count: 2});
  assert.equal(detail.stats.favourites, 1);
  assert.equal(detail.stats.remixes, 1);
  const comment = await call(cy, `/api/apps/${slug}/comments`, json({body: 'Spammy link'}), 201);
  await call(ben, `/api/comments/${comment.id}`, del, 403);
  await call(ada, `/api/comments/${comment.id}`, del); // the application's creator moderates their page
  assert.equal((await call(anon, `/api/apps/${slug}/comments`)).length, 0);

  // ── Reports and moderation ──
  await call(anon, '/api/reports', json({targetType: 'application', targetId: benApp.application.id, reason: 'spam'}), 401);
  const report = await call(cy, '/api/reports', json({targetType: 'application', targetId: benApp.application.id, reason: 'misleading', details: 'Copies another app'}), 201);
  await call(cy, '/api/admin/reports', undefined, 403);
  assert.equal((await call(staff, '/api/admin/reports')).length, 1);
  await call(staff, `/api/admin/reports/${report.id}/resolve`, json({action: 'remove', resolution: 'Confirmed'}));
  assert.match((await call(anon, `/api/apps/${benSlug}`, undefined, 404)).error, /removed by moderation/);
  assert.equal((await call(ben, `/api/apps/${benSlug}`)).application.status, 'removed', 'the creator still sees their own removed app');
  await call(ben, `/api/apps/${benSlug}/republish`, json({}), 403);
  await call(staff, `/api/admin/apps/${benSlug}/restore`, json({}));
  await call(ben, `/api/apps/${benSlug}/republish`, json({}));

  // ── Unpublish hides the app and every version URL; republish restores them ──
  await call(ada, `/api/apps/${slug}/unpublish`, json({}));
  await call(anon, `/api/apps/${slug}`, undefined, 404);
  await call(anon, `/api/apps/${slug}/versions/1`, undefined, 404);
  await call(anon, `/api/publications/${v1Pub}`, undefined, 404);
  assert.equal((await call(anon, '/api/apps')).items.some((c: {slug: string}) => c.slug === slug), false);
  await call(ada, `/api/apps/${slug}`);
  await call(ada, `/api/apps/${slug}/republish`, json({}));
  assert.equal((await call(anon, `/api/apps/${slug}/versions/1`)).provenance.contentHash, v1Hash);

  // ── Unlisted: reachable by URL, absent from discovery ──
  await call(ada, `/api/apps/${slug}`, patch({visibility: 'unlisted'}));
  await call(anon, `/api/apps/${slug}`);
  assert.equal((await call(anon, '/api/apps')).items.some((c: {slug: string}) => c.slug === slug), false);
  await call(ada, `/api/apps/${slug}`, patch({visibility: 'public'}));

  // ── Collections and staff selections ──
  const col = await call(ben, '/api/collections', json({title: 'Pool tools'}), 201);
  await call(ben, `/api/collections/${col.id}/items`, json({slug}));
  await call(cy, `/api/collections/${col.id}/items`, json({slug}), 404);
  assert.equal((await call(anon, `/api/collections/${col.id}`)).applications[0].slug, slug);
  await call(ben, '/api/collections', json({title: 'Staff', kind: 'staff'}), 403);
  const picks = await call(staff, '/api/collections', json({title: 'Staff picks', kind: 'staff'}), 201);
  await call(staff, `/api/collections/${picks.id}/items`, json({slug}));
  await call(staff, `/api/admin/apps/${slug}/feature`, json({featured: true}));
  const home2 = await call(anon, '/api/discover');
  assert.equal(home2.staff[0].applications[0].slug, slug);
  assert.equal(home2.featured[0].slug, slug);

  // ── Marketplace (devnet demonstration): 85/15 purchases, 95/5 tips ──
  const listing = await call(ada, '/api/marketplace/listings', json({itemType: 'template', itemId: detail.application.id, priceMinor: 999}), 201);
  await call(ben, '/api/marketplace/listings', json({itemType: 'template', itemId: detail.application.id, priceMinor: 999}), 400);
  assert.match((await call(cy, `/api/apps/${slug}/remix`, json({}), 403)).error, /Premium template/);
  const purchase = await call(cy, `/api/marketplace/listings/${listing.id}/purchase`, json({}), 201);
  assert.deepEqual([purchase.amountMinor, purchase.creatorShareMinor, purchase.platformShareMinor, purchase.status, purchase.network], [999, 849, 150, 'simulated', 'devnet']);
  await call(cy, `/api/apps/${slug}/remix`, json({}), 201);
  await call(cy, `/api/apps/${slug}/tip`, json({amountMinor: 500}), 403);
  await call(ada, '/api/me/profile', patch({acceptsTips: true, handle: 'ada-builds'}));
  const tip = await call(cy, `/api/apps/${slug}/tip`, json({amountMinor: 500}), 201);
  assert.deepEqual([tip.creatorShareMinor, tip.platformShareMinor], [475, 25]);
  assert.equal((await call(anon, '/api/u/ada-builds')).applications[0].slug, slug);

  // ── Dashboard: recorded numbers only ──
  const dash = await call(ada, '/api/dashboard');
  const mine = dash.applications.find((x: {slug: string}) => x.slug === slug);
  assert.equal(mine.runs30d, 2);
  assert.equal(mine.views30d, 1);
  assert.equal(mine.remixes, 2);
  assert.equal(mine.favourites, 1);
  assert.equal(dash.earnings.creatorShareMinor, 849 + 475);
  assert.equal(dash.earnings.simulated, true);
  assert.deepEqual(dash.history.filter((x: {slug: string}) => x.slug === slug).map((x: {number: number}) => x.number), [3, 2, 1]);

  // ── Team workspaces: editors edit drafts, only owners publish ──
  const team = await call(ada, '/api/workspaces', json({name: 'Research desk'}), 201);
  await call(ada, `/api/workspaces/${team.id}/members`, json({wallet: cyW.address, role: 'editor'}));
  const shared = await call(ada, '/api/projects', json({spec: radar, workspaceId: team.id}), 201);
  await call(cy, `/api/projects/${shared.project.id}/draft`, json({spec: {...radar, title: 'Team radar'}, revision: 1}));
  await call(cy, `/api/projects/${shared.project.id}/publish`, json({}), 403);
  await call(ben, `/api/projects/${shared.project.id}`, undefined, 404);
  await call(ada, `/api/workspaces/${team.id}/members`, json({wallet: cyW.address, role: 'viewer'}));
  await call(cy, `/api/projects/${shared.project.id}/draft`, json({spec: radar, revision: 2}), 403);

  // ── Account deletion ──
  await call(ben, '/api/me/delete', json({confirm: 'wrong'}), 400);
  await call(ben, '/api/me/delete', json({confirm: benW.address}));
  await call(ben, '/api/projects', undefined, 401);
  await call(anon, `/api/apps/${benSlug}`, undefined, 404);
  const after = await call(anon, `/api/apps/${slug}`);
  assert.deepEqual(after.stats.rating, {average: 2, count: 1}, 'the deleted account\'s review is gone');
  assert.equal(after.stats.favourites, 0);
  assert.equal((await call(anon, `/api/apps/${slug}/family`)).children.length, 0);

  // ── Suspension ──
  const cyId = (await call(cy, '/api/me')).creator.id;
  await call(staff, `/api/admin/users/${cyId}/suspend`, json({}));
  await call(cy, '/api/projects', undefined, 401);
  const cy2 = await h.signIn(cyW);
  await call(cy2, `/api/apps/${slug}/comments`, json({body: 'hello'}), 403);
  await call(cy2, `/api/apps/${slug}`); // suspended accounts can still read

  return {slug, versionsTable: 'application_versions'};
}

test('creator ecosystem workflow (JSON store)', async () => {
  const admin = testWallet();
  const h = await startHarness({ADMIN_WALLETS: admin.address, MARKETPLACE_MODE: 'devnet-demo'});
  try {
    await workflow(h, admin);
    // Append-only tables refuse updates in the JSON driver too.
    await assert.rejects(h.store.repo.update('applicationVersions', {number: 1}, {notes: 'rewritten'}), ConstraintError);
    await assert.rejects(h.store.repo.remove('paymentRecords', {}), ConstraintError);
  } finally { await h.close(); }
});

test('monetization is disabled unless the server opts into the devnet demonstration', async () => {
  const h = await startHarness({ALLOW_ANONYMOUS_PUBLISH: 'false'});
  try {
    const ada = await h.signIn(testWallet());
    await call(ada, '/api/marketplace/listings', json({itemType: 'template', itemId: '00000000-0000-4000-8000-000000000000', priceMinor: 500}), 403);
    assert.equal((await call(ada, '/api/ecosystem/vocabulary')).marketplace.mode, 'off');
    // Publishing requires an account (no anonymous publishing by default).
    await call(h.client(), '/api/publications', json({spec: radar}), 401);
  } finally { await h.close(); }
});

test('creator ecosystem workflow (PostgreSQL)', {skip: !TEST_DATABASE_URL && 'TEST_DATABASE_URL not set'}, async () => {
  // A database of its own: the store contract tests reset TEST_DATABASE_URL concurrently.
  const url = new URL(TEST_DATABASE_URL!);
  const name = `${url.pathname.slice(1)}_ecosystem`;
  const c = new pg.Client({connectionString: TEST_DATABASE_URL});
  await c.connect();
  await c.query(`drop database if exists "${name}" with (force)`);
  await c.query(`create database "${name}"`);
  await c.end();
  url.pathname = `/${name}`;
  const store = createPostgresStore({url: url.toString()});
  await store.init();
  const admin = testWallet();
  const h = await startHarness({ADMIN_WALLETS: admin.address, MARKETPLACE_MODE: 'devnet-demo'}, {store});
  try {
    await workflow(h, admin);
    // The database itself refuses to rewrite or delete versions and payment records.
    await assert.rejects(store.pool.query(`update application_versions set notes = 'rewritten'`), /immutable/);
    await assert.rejects(store.pool.query('delete from application_versions'), /immutable/);
    await assert.rejects(store.pool.query('update payment_records set amount_minor = 1'), /immutable/);
    await assert.rejects(store.pool.query(`insert into payment_records (id, kind, amount_minor, creator_share_minor, platform_share_minor, currency, network, status, created_at) values (gen_random_uuid(), 'tip', 100, 90, 5, 'USDC', 'devnet', 'simulated', now())`), /payment_records_split/);
    await assert.rejects(store.pool.query(`insert into payment_records (id, kind, amount_minor, creator_share_minor, platform_share_minor, currency, network, status, created_at) values (gen_random_uuid(), 'tip', 100, 95, 5, 'USDC', 'mainnet', 'confirmed', now())`), /payment_records/);
  } finally { await h.close(); await store.close(); }
});
