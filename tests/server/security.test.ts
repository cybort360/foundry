// Security regression suite: client-address resolution behind proxies, rate limits that a forged
// header cannot reset, and an authorization matrix generated from the router's own route list, so a
// route added later is checked without anyone remembering to add it here.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {originals} from '../../src/core/app/templates.ts';
import {clientIp} from '../../src/server/http/kit.ts';
import {startHarness, testWallet, json, type Harness} from '../helpers.ts';

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

test('client address: socket peer by default; behind a proxy the proxy-set header or the rightmost hop', () => {
  const direct = {trustProxy: false, clientIpHeader: null};
  assert.equal(clientIp({'x-forwarded-for': '6.6.6.6'}, '10.0.0.1', direct), '10.0.0.1', 'forwarded headers are ignored without TRUST_PROXY');
  const proxied = {trustProxy: true, clientIpHeader: null};
  assert.equal(clientIp({'x-forwarded-for': '6.6.6.6, 203.0.113.7'}, '10.0.0.1', proxied), '203.0.113.7', 'the hop the proxy appended, not the one the client wrote');
  assert.equal(clientIp({'x-forwarded-for': 'not an ip'}, '10.0.0.1', proxied), '10.0.0.1');
  const fly = {trustProxy: true, clientIpHeader: 'fly-client-ip'};
  assert.equal(clientIp({'fly-client-ip': '198.51.100.4', 'x-forwarded-for': '6.6.6.6'}, '10.0.0.1', fly), '198.51.100.4');
  assert.equal(clientIp({'fly-client-ip': '<script>'}, '10.0.0.1', fly), '10.0.0.1', 'a malformed header falls back');
});

test('a forged X-Forwarded-For cannot reset the sign-in rate limit', async () => {
  const h = await startHarness({TRUST_PROXY: 'true', AUTH_RATE_PER_MINUTE: '3'});
  try {
    const c = h.client();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      // Each request claims a different origin address on the left; the proxy-appended hop is the same.
      const r = await c('/api/auth/challenge', {...json({wallet: testWallet().address}), headers: {'x-forwarded-for': `6.6.6.${i}, 203.0.113.9`}});
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
  } finally { await h.close(); }
});

let h: Harness;
before(async () => { h = await startHarness({ADMIN_WALLETS: '', ALLOW_ANONYMOUS_PUBLISH: 'false'}); });
after(async () => { await h.close(); });

/** Routes where acting on someone else's resource is the point (favourite, comment, review, remix, ...). */
const SOCIAL = [
  /^POST \/api\/auth\//, /^POST \/api\/apps\/:slug\/(favourite|comments|reviews|events|remix|tip)$/, /^DELETE \/api\/apps\/:slug\/(favourite|reviews)$/,
  /^POST \/api\/marketplace\/listings\/:id\/purchase$/, /^POST \/api\/payments\/intents$/, /^POST \/api\/reports$/, /^POST \/api\/market\/objects\/resolve$/,
  /^POST \/api\/validate$/,
];

test('authorization matrix: no route lets a stranger or an anonymous visitor change or read another creator\'s private resources', async () => {
  const adaW = testWallet();
  const [ada, ben] = await Promise.all([h.signIn(adaW), h.signIn(testWallet())]);
  const anon = h.client();
  const ok = async (f: Fetch, path: string, init?: RequestInit, expect = 200) => {
    const r = await f(path, init); const body = await r.json();
    assert.equal(r.status, expect, `${path}: ${JSON.stringify(body).slice(0, 200)}`);
    return body;
  };
  const me = (await ok(ada, '/api/me')).creator;
  const {project} = await ok(ada, '/api/projects', json({spec: originals[3]}), 201);
  const published = await ok(ada, `/api/projects/${project.id}/publish`, json({}), 201);
  const slug = published.application.slug as string;
  const publicationId = (await ok(anon, `/api/apps/${slug}`)).provenance.publicationId as string;
  const draft = await ok(ada, '/api/drafts', json({spec: {title: 'Private draft'}}), 201).catch(async () => ok(ada, '/api/drafts', json({spec: {title: 'Private draft'}})));
  const collection = await ok(ada, '/api/collections', json({title: 'Private shelf', visibility: 'private'}), 201);
  const workspace = await ok(ada, '/api/workspaces', json({name: 'Ada desk'}), 201);
  const comment = await ok(ada, `/api/apps/${slug}/comments`, json({body: 'Owner note'}), 201);

  const unknown = '00000000-0000-4000-8000-000000000000';
  const idFor = (path: string) =>
    path.startsWith('/api/projects/') ? project.id : path.startsWith('/api/drafts/') ? draft.id
      : path.startsWith('/api/collections/') ? collection.id : path.startsWith('/api/workspaces/') ? workspace.id
        : path.startsWith('/api/comments/') ? comment.id : path.startsWith('/api/publications/') ? publicationId
          : path.startsWith('/api/admin/users/') ? me.id : unknown;
  const fill = (path: string) => path.replace(':slug', slug).replace(':id', idFor(path)).replace(':user', me.id).replace(':wallet', adaW.address)
    .replace(':n', '1').replace(':version', '1').replace(':handle', 'nobody');

  const checked: string[] = [];
  for (const r of h.routes) {
    const key = `${r.method} ${r.path}`;
    if (r.method === 'GET' || SOCIAL.some(re => re.test(key))) continue;
    const path = fill(r.path);
    const init = {method: r.method, body: r.method === 'DELETE' ? undefined : JSON.stringify({title: 'hijack', visibility: 'unlisted', status: 'removed', suspended: true, featured: true, spec: originals[0], revision: 99, to: 1, name: 'x', wallet: adaW.address, role: 'editor', userId: me.id, slug})};
    // A route with an id acts on someone's resource: both the stranger and the visitor are refused.
    // A route without one acts on the caller's own account: only the anonymous visitor is refused.
    const callers = r.path.includes(':') ? [['stranger', ben], ['anonymous', anon]] as const : [['anonymous', anon]] as const;
    for (const [who, f] of callers) {
      const res = await f(path, init);
      assert.ok(res.status >= 400 && res.status < 500, `${who} ${key} (${path}) must be refused, got ${res.status}: ${(await res.text()).slice(0, 160)}`);
    }
    checked.push(key);
  }
  assert.ok(checked.length >= 40, `expected to exercise the mutating routes, checked ${checked.length}`);

  // Private reads.
  for (const path of [`/api/projects/${project.id}`, `/api/drafts/${draft.id}`, `/api/collections/${collection.id}`, `/api/workspaces/${workspace.id}/members`]) {
    for (const [who, f] of [['stranger', ben], ['anonymous', anon]] as const) {
      const res = await f(path);
      assert.ok(res.status === 401 || res.status === 403 || res.status === 404, `${who} GET ${path} must be refused, got ${res.status}`);
    }
  }
  for (const path of ['/api/dashboard', '/api/me/payments', '/api/me/profile', '/api/projects', '/api/drafts']) assert.equal((await anon(path)).status, 401, `anonymous GET ${path}`);
  assert.ok([401, 403].includes((await anon('/api/admin/reports')).status), 'anonymous admin read is refused');
  assert.equal((await ben('/api/admin/reports')).status, 403);

  // Nothing the stranger tried changed Ada's resources.
  const after = await ok(anon, `/api/apps/${slug}`);
  assert.equal(after.application.status, 'published');
  assert.equal(after.application.visibility, 'public');
  assert.equal((await ok(ada, `/api/projects/${project.id}`)).project.title ?? (await ok(ada, `/api/projects/${project.id}`)).title, originals[3]!.title);
  assert.equal((await ok(ada, '/api/me')).creator.wallet, adaW.address);
});

test('hostile specifications over HTTP are refused without side effects', async () => {
  const c = await h.signIn(testWallet());
  const send = (raw: string) => c('/api/validate', {method: 'POST', body: raw});
  // Prototype pollution through JSON keys: JSON.parse creates own "__proto__" properties; nothing may merge them.
  const polluted = JSON.stringify({spec: {...originals[3]}}).replace('{"spec":{', '{"spec":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},');
  const r1 = await send(polluted);
  assert.ok(r1.status === 200 || r1.status === 400, `validate answered ${r1.status}`);
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype is untouched');
  // An oversized graph and a deep chain are rejected by the platform ceilings, not by running out of memory.
  const wide = {...originals[3], graph: Array.from({length: 500}, (_, i) => ({id: `n${i}`, type: 'aggregate', inputs: {rows: 'x'}, config: {fn: 'count', field: 'id'}}))};
  // /api/validate is an editor endpoint: a refused spec is a 200 with ok: false and its diagnostics.
  const r2 = await send(JSON.stringify({spec: wide}));
  const b2 = await r2.json();
  assert.equal(b2.ok, false);
  assert.ok(JSON.stringify(b2.diagnostics).includes('limit'), `the refusal names the limit: ${JSON.stringify(b2.diagnostics).slice(0, 160)}`);
  // Bodies above 64 KB never reach the parser.
  const r3 = await send(JSON.stringify({spec: {...originals[3], description: 'x'.repeat(70_000)}}));
  assert.equal(r3.status, 413);
  // Malformed and non-object JSON.
  assert.equal((await send('{"spec":')).status, 400);
  assert.equal((await send('[1,2,3]')).status, 400);
  // A spec that tries to declare code-bearing or unknown kinds is refused with a validation error.
  const r4 = await send(JSON.stringify({spec: {...originals[3], graph: [{id: 'evil', type: 'javascript', inputs: {}, config: {code: 'fetch("https://attacker.example")'}}]}}));
  const b4 = await r4.json();
  assert.ok(r4.status === 400 || b4.ok === false, `unknown node kind answered ${r4.status} ${JSON.stringify(b4).slice(0, 120)}`);
  assert.equal((await h.client()('/api/health')).status, 200, 'the server is still healthy');
});

test('HTTPS deployments send HSTS and Secure cookies; plain HTTP development does not', async () => {
  const secure = await startHarness({PUBLIC_ORIGIN: 'https://foundry.example'});
  try {
    const r = await fetch(`${secure.base}/api/health`);
    assert.equal(r.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
    assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    const page = await fetch(`${secure.base}/foundry`);
    assert.equal(page.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains', 'pages too, not only the API');
    const w = testWallet();
    const c = secure.client();
    const ch = await (await c('/api/auth/challenge', {...json({wallet: w.address}), headers: {origin: 'https://foundry.example'}})).json();
    const ok = await c('/api/auth/verify', {...json({wallet: w.address, nonce: ch.nonce, signature: w.sign(ch.message)}), headers: {origin: 'https://foundry.example'}});
    assert.match(ok.headers.get('set-cookie')!, /; Secure$/);
    // A sign-in message is bound to the public origin, not to whatever Host header the request carried.
    assert.match(ch.message, /^foundry\.example wants you to sign in/);
    // Cross-site writes are refused.
    assert.equal((await fetch(`${secure.base}/api/auth/challenge`, {method: 'POST', headers: {'content-type': 'application/json', origin: 'https://evil.example'}, body: JSON.stringify({wallet: w.address})})).status, 403);
  } finally { await secure.close(); }
  assert.equal((await fetch(`${h.base}/api/health`)).headers.get('strict-transport-security'), null);
});
