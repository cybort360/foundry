// One behavioural contract, run against every storage driver. The Postgres half runs when
// TEST_DATABASE_URL is set (it resets the `public` and `drizzle` schemas of that database).
import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import pg from 'pg';
import {apps, graphApps} from '../../src/core/templates.ts';
import {contentHash} from '../../src/server/hash.ts';
import {createJsonStore} from '../../src/server/persistence/json-store.ts';
import {createPostgresStore} from '../../src/server/persistence/postgres/store.ts';
import {importJsonStore} from '../../src/server/persistence/import-json.ts';
import type {Publication, Store} from '../../src/server/persistence/types.ts';
import {TEST_DATABASE_URL, startHarness, testWallet, json} from '../helpers.ts';
import {storedSpecVersion, validateStoredSpec} from '../../src/core/app/index.ts';
import {originals} from '../../src/core/app/templates.ts';

const legacy = JSON.parse(await readFile(new URL('../fixtures/legacy-publications.json', import.meta.url), 'utf8'));
const pub = (extra: Partial<Publication> = {}): Publication => {
  const spec = extra.spec ?? apps[0]!;
  return {id: randomUUID(), createdAt: new Date().toISOString(), parent: null, spec, specVersion: storedSpecVersion(spec), contentHash: contentHash(spec), creatorId: null, status: 'listed', attestation: null, ...extra};
};

async function resetDatabase(url: string) {
  const c = new pg.Client({connectionString: url});
  await c.connect();
  await c.query('drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;');
  await c.end();
}

function contract(name: string, make: () => Promise<{store: Store; cleanup(): Promise<void>}>) {
  test(`${name}: store contract`, async t => {
    const {store, cleanup} = await make();
    try {
      await store.init();
      await t.test('creators, sessions and single-use challenges', async () => {
        const c = await store.createCreator({wallet: 'W1', displayName: 'Ann', bio: '', role: 'creator'});
        assert.equal((await store.getCreatorByWallet('W1'))!.id, c.id);
        await assert.rejects(store.createCreator({wallet: 'W1', displayName: 'Dup', bio: '', role: 'creator'}));
        assert.equal((await store.updateCreator(c.id, {displayName: 'Anna'}))!.displayName, 'Anna');
        assert.deepEqual([...(await store.getCreators([c.id])).keys()], [c.id]);
        const exp = new Date(Date.now() + 60_000).toISOString();
        await store.createSession({tokenHash: 'h1', creatorId: c.id, createdAt: new Date().toISOString(), expiresAt: exp});
        assert.equal((await store.getSession('h1'))!.creatorId, c.id);
        await store.deleteSession('h1');
        assert.equal(await store.getSession('h1'), null);
        await store.createChallenge({nonce: 'n1', wallet: 'W1', message: 'm', createdAt: new Date().toISOString(), expiresAt: exp});
        const [a, b] = await Promise.all([store.consumeChallenge('n1', new Date()), store.consumeChallenge('n1', new Date())]);
        assert.equal([a, b].filter(Boolean).length, 1, 'exactly one concurrent consumer wins');
        await store.createChallenge({nonce: 'n2', wallet: 'W1', message: 'm', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1000).toISOString()});
        assert.equal(await store.consumeChallenge('n2', new Date(Date.now() + 5000)), null, 'expired');
      });
      await t.test('publications: specification v3 round-trips and filters by source', async () => {
        const v3 = await store.insertPublication(pub({spec: validateStoredSpec(originals[4]!), createdAt: '2025-12-31T00:00:00.000Z'}));
        assert.equal(v3.specVersion, 3);
        assert.deepEqual(await store.getPublication(v3.id), v3, 'v3 specs round-trip exactly');
        assert.deepEqual((await store.listPublications({limit: 10, source: 'history'})).map(p => p.id), [v3.id]);
      });
      await t.test('publications: insert, query, remix counts, status, attestation', async () => {
        const creator = await store.createCreator({wallet: 'W2', displayName: 'Bo', bio: '', role: 'creator'});
        const root = await store.insertPublication(pub({createdAt: '2026-01-01T00:00:00.000Z'}));
        const child = await store.insertPublication(pub({parent: root.id, spec: graphApps[0]!, creatorId: creator.id, createdAt: '2026-01-02T00:00:00.000Z'}));
        await store.insertPublication(pub({parent: root.id, spec: apps[1]!, createdAt: '2026-01-03T00:00:00.000Z'}));
        assert.deepEqual(await store.getPublication(child.id), child, 'round-trips exactly');
        assert.equal(await store.getPublication('not-a-uuid'), null);
        assert.equal((await store.listPublications({limit: 10}))[0]!.spec.title, apps[1]!.title, 'newest first');
        assert.equal((await store.listPublications({limit: 10, sort: 'remixed'}))[0]!.id, root.id);
        assert.deepEqual((await store.listPublications({limit: 10, source: 'pools'})).map(p => p.id).sort(), [child.id, (await store.listPublications({limit: 10}))[0]!.id].sort());
        assert.deepEqual((await store.listPublications({limit: 10, search: 'RADAR'})).map(p => p.id), [child.id]);
        assert.deepEqual((await store.listPublications({limit: 10, creatorId: creator.id})).map(p => p.id), [child.id]);
        assert.equal((await store.listPublications({limit: 1, offset: 1})).length, 1);
        assert.equal((await store.remixCounts([root.id, child.id])).get(root.id), 2);
        assert.equal((await store.children(root.id)).length, 2);
        await store.setPublicationStatus(child.id, 'unlisted', {actorId: creator.id, action: 'status:unlisted', reason: ''});
        assert.equal((await store.getPublication(child.id))!.status, 'unlisted');
        assert.equal((await store.listPublications({limit: 10})).some(p => p.id === child.id), false);
        assert.equal((await store.moderationEvents(child.id)).length, 1);
        const att = {wallet: 'W2', message: 'm', signature: 's', signedAt: new Date().toISOString()};
        assert.equal(await store.setAttestation(child.id, att), true);
        assert.equal(await store.setAttestation(child.id, {...att, signature: 'other'}), false, 'first attestation wins');
        assert.deepEqual((await store.getPublication(child.id))!.attestation, att);
        assert.ok((await store.countPublications()) >= 3);
      });
      await t.test('drafts', async () => {
        const c = await store.createCreator({wallet: 'W3', displayName: 'Cy', bio: '', role: 'creator'});
        const d = {id: randomUUID(), creatorId: c.id, title: 'x', spec: {a: 1}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()};
        await store.saveDraft(d);
        await store.saveDraft({...d, title: 'y'});
        assert.deepEqual((await store.listDrafts(c.id)).map(x => x.title), ['y']);
        await store.deleteDraft(d.id);
        assert.equal(await store.getDraft(d.id), null);
      });
      await t.test('market objects', async () => {
        const c = await store.createCreator({wallet: 'W4', displayName: 'Mo', bio: '', role: 'creator'});
        const now = new Date().toISOString();
        const o = {id: randomUUID(), creatorId: c.id, title: 'SOL vol', definition: {schemaVersion: 1, dataset: 'coins.market_chart', params: {id: 'solana'}}, createdAt: now, updatedAt: now};
        assert.deepEqual(await store.saveMarketObject(o), o);
        await store.saveMarketObject({...o, title: 'SOL 30d vol', updatedAt: new Date(Date.now() + 1000).toISOString()});
        const list = await store.listMarketObjects(c.id);
        assert.deepEqual(list.map(x => [x.title, x.createdAt]), [['SOL 30d vol', now]], 'upsert keeps createdAt');
        assert.deepEqual((await store.getMarketObject(o.id))!.definition, o.definition);
        assert.deepEqual(await store.listMarketObjects(randomUUID()), []);
        await store.deleteMarketObject(o.id);
        assert.equal(await store.getMarketObject(o.id), null);
      });

      await t.test('module versions', async () => {
        const c = await store.createCreator({wallet: 'W5', displayName: 'Mod', bio: '', role: 'creator'});
        const id = randomUUID(), other = randomUUID();
        const v = (version: number, x: Record<string, unknown> = {}) => ({id, version, creatorId: c.id, kind: 'transform', title: `Screen v${version}`, description: '', definition: {format: 'foundry-module', version}, contentHash: `sha256:${String(version).repeat(64).slice(0, 64)}`, createdAt: new Date(Date.UTC(2026, 0, version)).toISOString(), ...x});
        await store.insertModuleVersion(v(1));
        await store.insertModuleVersion(v(2, {description: 'second'}));
        await store.insertModuleVersion({...v(1), id: other, kind: 'fragment', title: 'Card', createdAt: new Date(Date.UTC(2025, 0, 1)).toISOString()});
        await assert.rejects(store.insertModuleVersion(v(2)));
        assert.deepEqual((await store.listModuleVersions(id)).map(m => m.version), [1, 2]);
        assert.deepEqual((await store.getModuleVersion(id, 2))!.definition, {format: 'foundry-module', version: 2});
        assert.equal(await store.getModuleVersion(id, 3), null);
        assert.deepEqual((await store.listModules({limit: 10})).map(m => [m.title, m.version]), [['Screen v2', 2], ['Card', 1]], 'latest version of each, newest first');
        assert.deepEqual((await store.listModules({limit: 10, kind: 'fragment'})).map(m => m.id), [other]);
        assert.deepEqual((await store.listModules({limit: 10, search: 'SECOND'})).map(m => m.id), [id]);
        assert.deepEqual(await store.listModules({limit: 10, creatorId: randomUUID()}), []);
      });
    } finally { await store.close(); await cleanup(); }
  });
}

contract('json', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foundry-store-'));
  return {store: createJsonStore(dir), cleanup: () => rm(dir, {recursive: true, force: true})};
});

test('json: v0.2 publications.json loads unchanged and stays readable as an array', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foundry-legacy-'));
  try {
    await writeFile(path.join(dir, 'publications.json'), JSON.stringify(legacy));
    const store = createJsonStore(dir);
    await store.init();
    const loaded = await store.getPublication(legacy[0].id);
    assert.deepEqual({id: loaded!.id, createdAt: loaded!.createdAt, parent: loaded!.parent, spec: loaded!.spec}, legacy[0]);
    assert.equal(loaded!.status, 'listed');
    await store.insertPublication(pub());
    await store.close();
    const onDisk = JSON.parse(await readFile(path.join(dir, 'publications.json'), 'utf8'));
    assert.ok(Array.isArray(onDisk) && onDisk.length === legacy.length + 1, 'still the v0.2 array layout');
  } finally { await rm(dir, {recursive: true, force: true}); }
});

if (TEST_DATABASE_URL) {
  const DB_URL: string = TEST_DATABASE_URL;
  contract('postgres', async () => {
    await resetDatabase(DB_URL);
    return {store: createPostgresStore({url: DB_URL, poolMax: 4}), cleanup: async () => {}};
  });

  test('postgres: published versions are immutable at the database level', async () => {
    await resetDatabase(DB_URL);
    const store = createPostgresStore({url: DB_URL, poolMax: 2});
    try {
      await store.init();
      const p = await store.insertPublication(pub());
      for (const stmt of [`update publications set spec = '{}'::jsonb where id = $1`, `update publications set content_hash = 'sha256:${'0'.repeat(64)}' where id = $1`, `update publications set parent_id = null, title = 'x' where id = $1`, `delete from publications where id = $1`]) {
        await assert.rejects(store.pool.query(stmt, [p.id]), /immutable/, stmt);
      }
      await assert.rejects(store.pool.query(`insert into publications (id, created_at, spec, spec_version, content_hash, title, author, description, sources) values ($1, now(), '{}', 1, 'md5:x', 't', 'a', 'd', '{coins}')`, [randomUUID()]), /publications_hash_format/);
      await store.pool.query(`update publications set status = 'unlisted' where id = $1`, [p.id]);
      const c = await store.createCreator({wallet: 'WM', displayName: 'M', bio: '', role: 'creator'});
      const mid = randomUUID();
      await store.insertModuleVersion({id: mid, version: 1, creatorId: c.id, kind: 'transform', title: 'M', description: '', definition: {}, contentHash: 'sha256:x', createdAt: new Date().toISOString()});
      for (const stmt of [`update module_versions set definition = '{"a":1}'::jsonb where id = $1`, `update module_versions set title = 'x' where id = $1`, `delete from module_versions where id = $1`]) {
        await assert.rejects(store.pool.query(stmt, [mid]), /immutable/, stmt);
      }
      await store.pool.query(`update module_versions set creator_id = null where id = $1`, [mid]);
      const migrations = await store.pool.query('select count(*)::int as n from drizzle.__drizzle_migrations');
      const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as {entries: unknown[]};
      assert.equal(migrations.rows[0].n, journal.entries.length, 'every migration in the journal applied exactly once');
      await store.init(); // re-running migrations is a no-op
    } finally { await store.close(); }
  });

  test('postgres: JSON import preserves ids, timestamps, lineage and is idempotent', async () => {
    await resetDatabase(DB_URL);
    const dir = await mkdtemp(path.join(tmpdir(), 'foundry-import-'));
    const store = createPostgresStore({url: DB_URL, poolMax: 2});
    try {
      await store.init();
      // Children listed before parents, plus three broken records, must be handled.
      const broken = [{id: 'nope', createdAt: 'x', parent: null, spec: {}}, {...legacy[0], id: randomUUID(), spec: {...legacy[0].spec, widgets: []}}, {...legacy[1], id: randomUUID(), parent: randomUUID()}];
      await writeFile(path.join(dir, 'publications.json'), JSON.stringify([...legacy].reverse().concat(broken)));
      const dry = await importJsonStore(store, dir, {dryRun: true});
      assert.equal(dry.imported, legacy.length);
      assert.equal((await store.listPublications({limit: 100})).length, 0, 'dry run writes nothing');
      const report = await importJsonStore(store, dir);
      assert.equal(report.imported, legacy.length);
      assert.equal(report.problems.length, 3, JSON.stringify(report.problems));
      for (const item of legacy) {
        const p = await store.getPublication(item.id);
        assert.deepEqual({id: p!.id, createdAt: p!.createdAt, parent: p!.parent, spec: p!.spec}, item);
      }
      const again = await importJsonStore(store, dir);
      assert.deepEqual([again.imported, again.alreadyPresent], [0, legacy.length], 'idempotent');

      // The imported data serves the same HTTP contract as the JSON store did.
      const h = await startHarness({}, {store});
      try {
        const list = await (await h.client()('/api/publications')).json();
        assert.deepEqual(list.map((x: Publication) => x.id), [...legacy].reverse().map((x: {id: string}) => x.id));
        const c = await h.signIn(testWallet());
        const remix = await c('/api/publications', json({spec: graphApps[0], parent: legacy[0].id}));
        assert.equal(remix.status, 201);
        assert.equal((await (await c(`/api/publications/${legacy[0].id}/lineage`)).json()).children.length, legacy.filter((x: {parent: string | null}) => x.parent === legacy[0].id).length + 1);
      } finally { await h.close(); }
    } finally { await store.close(); await rm(dir, {recursive: true, force: true}); }
  });
} else {
  test('postgres driver', {skip: 'set DB_URL to run the PostgreSQL contract, immutability and import tests'}, () => {});
}
