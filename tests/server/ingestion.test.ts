// Central ingestion: credentials, rate limits, credit budgets, backoff, stale data, batching,
// bounded caching and health monitoring.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBoundedCache, createIngestor, MAX_DATA_AGE_MS, type Fetcher} from '../../src/server/market/ingestion.ts';
import {AppError} from '../../src/server/errors.ts';

type Reply = {status: number; body?: unknown; retryAfter?: string; notJson?: boolean} | Error;
function fake(replies: Reply[] | ((url: string) => Reply)) {
  const calls: {url: string; headers: Record<string, string>}[] = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push({url, headers: init.headers});
    const r = typeof replies === 'function' ? replies(url) : replies.shift() ?? {status: 200, body: []};
    if (r instanceof Error) throw r;
    return {ok: r.status >= 200 && r.status < 300, status: r.status, headers: {get: (n: string) => n === 'retry-after' ? r.retryAfter ?? null : null},
      json: async () => { if (r.notJson) throw new SyntaxError('Unexpected token <'); return r.body; }};
  };
  return {fetcher, calls};
}
const call = (endpoint = 'coins.markets', path = '/coins/markets', ttlMs = 60_000) => ({endpoint, path, query: {vs_currency: 'usd'}, ttlMs});
const code = (c: string) => (e: unknown) => e instanceof AppError && e.code === c;

test('uses the right host and header per plan and never puts the key in the URL', async () => {
  const demo = fake([{status: 200, body: []}]);
  await createIngestor({key: 'secret', tier: 'demo', fetcher: demo.fetcher}).fetch(call());
  assert.match(demo.calls[0]!.url, /^https:\/\/api\.coingecko\.com\/api\/v3\/coins\/markets\?vs_currency=usd$/);
  assert.equal(demo.calls[0]!.headers['x-cg-demo-api-key'], 'secret');
  const pro = fake([{status: 200, body: []}]);
  await createIngestor({key: 'secret', tier: 'analyst', fetcher: pro.fetcher}).fetch(call());
  assert.match(pro.calls[0]!.url, /^https:\/\/pro-api\.coingecko\.com/);
  assert.equal(pro.calls[0]!.headers['x-cg-pro-api-key'], 'secret');
  assert.ok(!pro.calls[0]!.url.includes('secret'));
  await assert.rejects(createIngestor({}).fetch(call()), code('provider_not_configured'));
});

test('invalid credentials pause the whole provider and report clearly', async () => {
  let t = 0;
  const f = fake([{status: 401}]);
  const ing = createIngestor({key: 'bad', fetcher: f.fetcher, now: () => t});
  await assert.rejects(ing.fetch(call()), (e: AppError) => e.code === 'provider_auth_failed' && /CG_API_KEY/.test(e.message));
  await assert.rejects(ing.fetch(call('global.overview', '/global')), code('provider_unavailable'), 'other endpoints wait too: the key is shared');
  assert.equal(f.calls.length, 1);
  assert.equal(ing.health().status, 'down');
  assert.equal(ing.health().endpoints['coins.markets']!.lastFailure!.code, 'provider_auth_failed');
});

test('provider rate limiting (429) honours Retry-After across all endpoints', async () => {
  let t = 0;
  const f = fake([{status: 429, retryAfter: '42'}, {status: 200, body: []}]);
  const ing = createIngestor({key: 'k', fetcher: f.fetcher, now: () => t});
  await assert.rejects(ing.fetch(call()), (e: AppError) => e.code === 'provider_rate_limited' && e.retryAfter === 42);
  await assert.rejects(ing.fetch(call('search', '/search')), (e: AppError) => e.code === 'provider_unavailable' && e.retryAfter === 42);
  t += 42_001;
  await assert.doesNotReject(ing.fetch(call()));
  assert.equal(f.calls.length, 2);
});

test('per-minute rate limit counts every upstream attempt', async () => {
  let t = 0;
  const f = fake(() => ({status: 200, body: []}));
  const ing = createIngestor({key: 'k', fetcher: f.fetcher, now: () => t, rateLimitPerMinute: 2});
  await ing.fetch(call('a', '/a')); await ing.fetch(call('b', '/b'));
  await assert.rejects(ing.fetch(call('c', '/c')), (e: AppError) => e.code === 'provider_budget_exhausted' && e.retryAfter === 60);
  await assert.doesNotReject(ing.fetch(call('a', '/a')), 'cache hits are free');
  t += 60_000;
  await assert.doesNotReject(ing.fetch(call('c', '/c')));
  assert.equal(ing.stats().rateLimited, 1);
});

test('credit budgets: only successful calls cost credits; exhausted budgets wait for the next UTC period', async () => {
  let t = Date.parse('2026-12-10T23:00:00Z');
  const f = fake([{status: 500}, {status: 200, body: []}, {status: 200, body: []}, {status: 200, body: []}]);
  const ing = createIngestor({key: 'k', fetcher: f.fetcher, now: () => t, creditBudget: {daily: 2, monthly: 100}, backoff: {baseMs: 1, maxMs: 1}});
  await assert.rejects(ing.fetch(call('x', '/x')), /500/);
  t += 10;
  await ing.fetch(call('x', '/x'));
  await ing.fetch(call('y', '/y'));
  assert.equal(ing.stats().credits.today, 2, 'the failed call was free');
  await assert.rejects(ing.fetch(call('z', '/z')), (e: AppError) => e.code === 'provider_credits_exhausted' && /daily/.test(e.message) && e.retryAfter === 3600);
  t = Date.parse('2026-12-11T00:00:01Z');
  await assert.doesNotReject(ing.fetch(call('z', '/z')));
  // Monthly budget and WebSocket credits.
  const m = createIngestor({key: 'k', fetcher: fake(() => ({status: 200, body: []})).fetcher, now: () => t, creditBudget: {daily: null, monthly: 1}});
  assert.equal(m.chargeCredits(0.5), true);
  assert.equal(m.chargeCredits(0.6), false);
  await assert.doesNotReject(m.fetch(call()).catch(e => { assert.ok(code('provider_credits_exhausted')(e)); }));
});

test('failures back off exponentially per endpoint; not-found and bad requests do not', async () => {
  let t = 0;
  const f = fake(url => url.includes('/missing') ? {status: 404} : url.includes('/bad') ? {status: 400} : url.includes('/timeout') ? Object.assign(new Error('t'), {name: 'TimeoutError'}) : url.includes('/html') ? {status: 200, notJson: true} : {status: 503});
  const ing = createIngestor({key: 'k', fetcher: f.fetcher, now: () => t, backoff: {baseMs: 1000, maxMs: 4000}});
  await assert.rejects(ing.fetch(call('missing', '/missing')), (e: AppError) => e.code === 'provider_not_found' && e.status === 404);
  await assert.rejects(ing.fetch(call('missing', '/missing')), code('provider_not_found'), 'no cooldown after 404');
  await assert.rejects(ing.fetch(call('bad', '/bad')), code('provider_rejected_request'));
  await assert.rejects(ing.fetch(call('down', '/down')), /503/);
  await assert.rejects(ing.fetch(call('down', '/down')), (e: AppError) => e.code === 'provider_unavailable' && e.retryAfter === 1);
  await assert.doesNotReject(ing.fetch(call('missing', '/missing')).catch(e => assert.ok(code('provider_not_found')(e))), 'other endpoints unaffected');
  t += 1001; await assert.rejects(ing.fetch(call('down', '/down')), /503/);
  await assert.rejects(ing.fetch(call('down', '/down')), (e: AppError) => e.retryAfter === 2);
  await assert.rejects(ing.fetch(call('timeout', '/timeout')), /timed out/);
  await assert.rejects(ing.fetch(call('html', '/html')), code('provider_payload_invalid'));
  const h = ing.health();
  assert.equal(h.endpoints.down!.status, 'down');
  assert.equal(h.endpoints.down!.consecutiveFailures, 2);
  assert.equal(h.status, 'degraded');
});

test('stale data is served only when allowed, labelled, and never beyond 24 hours', async () => {
  let t = 0;
  let first = true;
  const f = fake(() => first ? (first = false, {status: 200, body: ['v1']}) : {status: 500});
  const ing = createIngestor({key: 'k', fetcher: f.fetcher, now: () => t, backoff: {baseMs: 1, maxMs: 1}});
  await ing.fetch(call());
  t += 120_000;
  await assert.rejects(ing.fetch(call()), /500/, 'default: fail, no silent stale data');
  t += 10;
  const s = await ing.fetch(call(), {allowStale: true});
  assert.deepEqual([s.payload, s.stale, s.cached, s.ageMs, s.staleBecause?.code], [['v1'], true, true, 120_010, 'provider_error']);
  t = MAX_DATA_AGE_MS + 1;
  await assert.rejects(ing.fetch(call(), {allowStale: true}), code('provider_error'), 'older than 24 h is never served: the real failure is reported');
});

test('cache TTL, in-flight de-duplication and the 24-hour TTL cap', async () => {
  let t = 0, resolveFetch: (() => void) | undefined;
  const calls: string[] = [];
  const fetcher: Fetcher = url => { calls.push(url); return new Promise(r => { resolveFetch = () => r({ok: true, status: 200, json: async () => ({n: calls.length})}); }); };
  const ing = createIngestor({key: 'k', fetcher, now: () => t});
  const a = ing.fetch(call('x', '/x', 48 * 3600_000)), b = ing.fetch(call('x', '/x', 48 * 3600_000));
  await new Promise(r => setImmediate(r));
  resolveFetch!();
  assert.deepEqual(await a, await b);
  assert.equal(calls.length, 1);
  assert.equal(ing.stats().deduplicated, 1);
  t += 3600_000;
  assert.equal((await ing.fetch(call('x', '/x', 48 * 3600_000))).cached, true);
  t += MAX_DATA_AGE_MS;
  const again = ing.fetch(call('x', '/x', 48 * 3600_000));
  await new Promise(r => setImmediate(r));
  resolveFetch!();
  assert.equal((await again).cached, false, 'a 48 h TTL is capped at 24 h');
});

test('batching merges concurrent requests into one upstream call and reuses cached items', async () => {
  const f = fake(url => ({status: 200, body: new URL(url).searchParams.get('ids')!.split(',').filter(id => id !== 'ghost').map(id => ({id}))}));
  const ing = createIngestor({key: 'k', fetcher: f.fetcher, batchWindowMs: 5});
  const batch = {endpoint: 'coins.markets', ttlMs: 60_000, group: 'coins', max: 2, build: (ids: string[]) => ({path: '/coins/markets', query: {ids: ids.join(',')}}), items: (p: unknown) => (p as {id: string}[]).map(x => [x.id, x] as [string, unknown])};
  const [r1, r2] = await Promise.all([ing.fetchBatched(batch, ['a', 'b']), ing.fetchBatched(batch, ['b', 'c', 'ghost'])]);
  assert.equal(f.calls.length, 2, 'four unique ids, max 2 per call → 2 calls (not 3 separate requests)');
  assert.deepEqual([...r1.items.keys()], ['a', 'b']);
  assert.deepEqual([...r2.items.keys()], ['b', 'c'], 'unknown ids are simply absent');
  const r3 = await ing.fetchBatched(batch, ['a', 'c']);
  assert.equal(f.calls.length, 2, 'served from the item cache');
  assert.equal(r3.cached, true);
  assert.equal(ing.stats().batchItemsFromCache, 2);
});

test('batch failures fall back to labelled stale items only when allowed', async () => {
  let t = 0, fail = false;
  const f = fake(() => fail ? {status: 500} : {status: 200, body: [{id: 'a'}]});
  const ing = createIngestor({key: 'k', fetcher: f.fetcher, now: () => t, batchWindowMs: 1, backoff: {baseMs: 1, maxMs: 1}});
  const batch = {endpoint: 'coins.markets', ttlMs: 1000, group: 'g', max: 10, build: (ids: string[]) => ({path: '/c', query: {ids: ids.join(',')}}), items: (p: unknown) => (p as {id: string}[]).map(x => [x.id, x] as [string, unknown])};
  await ing.fetchBatched(batch, ['a']);
  t += 5000; fail = true;
  await assert.rejects(ing.fetchBatched(batch, ['a']), /500/);
  t += 10;
  const s = await ing.fetchBatched(batch, ['a'], {allowStale: true});
  assert.equal(s.stale, true);
  assert.ok(s.items.has('a'));
});

test('bounded cache evicts least-recently-used entries by count and by bytes', () => {
  const c = createBoundedCache(3, 100);
  c.set('a', 'x'.repeat(10), 0); c.set('b', 'x'.repeat(10), 0); c.set('c', 'x'.repeat(10), 0);
  c.get('a');
  c.set('d', 'x'.repeat(10), 0);
  assert.equal(c.get('b'), undefined, 'b was least recently used');
  assert.ok(c.get('a'));
  c.set('big', 'x'.repeat(80), 0);
  assert.ok(c.size().bytes <= 100);
  c.set('huge', 'x'.repeat(500), 0);
  assert.equal(c.get('huge'), undefined, 'larger than the whole budget: not cached');
});

test('health starts healthy and reports configuration', async () => {
  assert.equal(createIngestor({}).health().status, 'unconfigured');
  const ing = createIngestor({key: 'k', fetcher: fake([{status: 200, body: []}]).fetcher});
  await ing.fetch(call());
  const h = ing.health();
  assert.equal(h.status, 'healthy');
  assert.equal(h.endpoints['coins.markets']!.successes, 1);
  assert.equal(h.stats.credits.today, 1);
});

test('a batch arriving while another batch fetches the same items joins it instead of calling again', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const calls: string[] = [];
  const fetcher: Fetcher = async u => {
    calls.push(u); await gate;
    return {ok: true, status: 200, headers: {get: () => null}, json: async () => new URL(u).searchParams.get('ids')!.split(',').map(id => ({id}))};
  };
  const ing = createIngestor({key: 'k', fetcher, batchWindowMs: 2});
  const batch = {endpoint: 'coins.markets', ttlMs: 60_000, group: 'coins', max: 50, build: (ids: string[]) => ({path: '/coins/markets', query: {ids: ids.join(',')}}), items: (p: unknown) => (p as {id: string}[]).map(x => [x.id, x] as [string, unknown])};
  const first = ing.fetchBatched(batch, ['a', 'b']);
  await new Promise(r => setTimeout(r, 30)); // first batch flushed and waiting on CoinGecko
  const second = ing.fetchBatched(batch, ['b', 'a']);
  const third = ing.fetchBatched(batch, ['b', 'c']); // c is new: only c is requested
  await new Promise(r => setTimeout(r, 30));
  release();
  const [r1, r2, r3] = await Promise.all([first, second, third]);
  assert.deepEqual([...r1.items.keys()], ['a', 'b']);
  assert.deepEqual([...r2.items.keys()], ['b', 'a']);
  assert.deepEqual([...r3.items.keys()], ['b', 'c']);
  assert.deepEqual(calls.map(u => new URL(u).searchParams.get('ids')), ['a,b', 'c']);
});

test('items joined from a failing batch fail the same way', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let n = 0;
  const fetcher: Fetcher = async () => { n++; await gate; return {ok: false, status: 503, headers: {get: () => null}, json: async () => ({})}; };
  const ing = createIngestor({key: 'k', fetcher, batchWindowMs: 2});
  const batch = {endpoint: 'coins.markets', ttlMs: 60_000, group: 'coins', max: 50, build: (ids: string[]) => ({path: '/coins/markets', query: {ids: ids.join(',')}}), items: (p: unknown) => (p as {id: string}[]).map(x => [x.id, x] as [string, unknown])};
  const first = ing.fetchBatched(batch, ['a']);
  await new Promise(r => setTimeout(r, 30));
  const second = ing.fetchBatched(batch, ['a']);
  await new Promise(r => setTimeout(r, 30));
  release();
  const results = await Promise.allSettled([first, second]);
  assert.deepEqual(results.map(r => r.status), ['rejected', 'rejected']);
  assert.equal(n, 1);
});
