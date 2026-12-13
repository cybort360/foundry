// HTTP contract of FOUNDRY v0.2. Written and run against the original v0.2 server before the
// migration (FOUNDRY_ROOT=<v0.2 checkout>), then kept as a regression test for the new server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {once} from 'node:events';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.env.FOUNDRY_ROOT ?? join(here, '..', '..'));
const golden = JSON.parse(await readFile(join(here, '..', 'fixtures', 'golden-v0.2.json'), 'utf8'));
const legacy = JSON.parse(await readFile(join(here, '..', 'fixtures', 'legacy-publications.json'), 'utf8'));

async function freePort(): Promise<number> {
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const address = probe.address(); await new Promise(r => probe.close(r));
  if (!address || typeof address === 'string') throw new Error('no port');
  return address.port;
}

async function startServer(storage: string) {
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, ['server.js'], {cwd: root, env: {...process.env, PORT: String(port), HOST: '127.0.0.1', STORAGE_DIR: storage, STORAGE_DRIVER: 'json', CG_API_KEY: '', NODE_ENV: 'test', ALLOW_ANONYMOUS_PUBLISH: 'true'}, stdio: ['ignore', 'pipe', 'pipe']});
  await new Promise<void>((ok, fail) => { const t = setTimeout(() => fail(new Error('startup timeout')), 8000); child.stdout!.once('data', () => { clearTimeout(t); ok(); }); child.once('error', fail); });
  return {base: `http://127.0.0.1:${port}`, async stop() { if (child.exitCode === null) { child.kill(); await once(child, 'exit'); } }};
}

test('v0.2 HTTP contract: routes, market API, publication lifecycle, legacy records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'foundry-contract-'));
  await writeFile(join(dir, 'publications.json'), JSON.stringify(legacy, null, 2));
  const server = await startServer(dir);
  try {
    const {base} = server;
    for (const url of ['/', '/foundry', '/foundry/studio', '/foundry/studio?template=2', '/foundry/play/1', `/foundry/p/${legacy[0].id}`, '/main.js', '/style.css', '/engine.js', '/runtime.js', '/templates.js', '/builder.js', '/ui.js', '/cover.js']) {
      const res = await fetch(base + url); assert.equal(res.status, 200, url);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    }
    const html = await (await fetch(base + '/foundry/studio')).text();
    assert.match(html, /<div id="app"><\/div>/);
    assert.match((await fetch(base + '/main.js')).headers.get('content-type') ?? '', /text\/javascript/);
    for (const url of ['/mod/studio', '/secret.json', '/../server.js', '/api/nothing']) assert.equal((await fetch(base + url)).status, 404, url);
    assert.equal((await fetch(base + '/foundry', {method: 'POST'})).status, 405);

    assert.deepEqual(await (await fetch(base + '/api/config')).json(), {...(await (await fetch(base + '/api/config')).json()), liveConfigured: false});
    for (const source of ['coins', 'pools']) for (const scenario of ['normal', 'storm', 'quiet']) {
      const res = await fetch(`${base}/api/market?source=${source}&scenario=${scenario}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body, golden.snapshots[`${source}:${scenario}`], `${source}:${scenario}`);
    }
    assert.equal((await fetch(base + '/api/market?source=nfts')).status, 400);
    assert.equal((await fetch(base + '/api/market?mode=replay')).status, 400);
    const live = await fetch(base + '/api/market?mode=live&source=coins');
    assert.equal(live.status, 502);
    assert.match((await live.json()).error, /CG_API_KEY/);

    // The v0.2 record contract is {id, createdAt, parent, spec}. Later versions may add keys
    // (content hash, creator, status…) but must return those four exactly as stored.
    const v02 = (x: Record<string, unknown>) => ({id: x.id, createdAt: x.createdAt, parent: x.parent, spec: x.spec});
    const list = await (await fetch(base + '/api/publications')).json();
    assert.deepEqual(list.map(v02), [...legacy].reverse(), 'legacy records listed newest first, unchanged');
    for (const item of legacy) assert.deepEqual(v02(await (await fetch(`${base}/api/publications/${item.id}`)).json()), item);

    const post = (body: unknown, headers: Record<string, string> = {}) => fetch(base + '/api/publications', {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)});
    const created = await post({spec: golden.specs[1], parent: legacy[0].id});
    assert.equal(created.status, 201);
    const entry = await created.json();
    assert.equal(entry.parent, legacy[0].id);
    assert.deepEqual(entry.spec, golden.specs[1]);
    assert.match(entry.id, /^[0-9a-f-]{36}$/);
    assert.ok(!Number.isNaN(Date.parse(entry.createdAt)));
    assert.equal((await post({spec: golden.specs[0], parent: 'nope'})).status, 400);
    assert.equal((await post({spec: {...golden.specs[0], widgets: []}})).status, 400);
    assert.equal((await post({spec: {...golden.specs[0], type: 'mod'}})).status, 400);
    assert.equal((await post({spec: golden.specs[0]}, {origin: 'https://evil.example'})).status, 403);
    const big = await fetch(base + '/api/publications', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({spec: golden.specs[0], pad: 'x'.repeat(70000)})});
    assert.equal(big.status >= 400 && big.status < 500, true, 'oversized payload rejected');
    assert.equal((await fetch(base + '/api/publications', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{not json'})).status, 400);
    const after = await (await fetch(base + '/api/publications')).json();
    assert.equal(after[0].id, entry.id);
    assert.equal(after.length, legacy.length + 1);
  } finally { await server.stop(); await rm(dir, {recursive: true, force: true}); }
});
