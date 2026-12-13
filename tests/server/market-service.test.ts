// Market service and HTTP routes: data modes, plan gating, provider failures through the API,
// stale labelling, no raw proxy, saved Market Objects, and the WebSocket price stream.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createIngestor, type Fetcher} from '../../src/server/market/ingestion.ts';
import {createMarketService} from '../../src/server/market/service.ts';
import {createPriceStream, type SocketLike} from '../../src/server/market/stream.ts';
import {startHarness, testWallet, json} from '../helpers.ts';

function provider(handler: (url: URL) => {status: number; body?: unknown}) {
  const calls: URL[] = [];
  const fetcher: Fetcher = async u => {
    const url = new URL(u); calls.push(url);
    const r = handler(url);
    return {ok: r.status < 300, status: r.status, headers: {get: () => null}, json: async () => r.body};
  };
  return {fetcher, calls};
}
const COIN = (id: string, price: number | null) => ({id, symbol: id.slice(0, 3), name: id, current_price: price, market_cap: price === null ? null : price * 1e6, total_volume: 1e6, last_updated: new Date().toISOString()});
const marketsHandler = (url: URL) => url.pathname.endsWith('/coins/markets') ? {status: 200, body: url.searchParams.get('ids')!.split(',').map(id => COIN(id, id === 'nullcoin' ? null : 100))} : {status: 404};
const def = (x: Record<string, unknown> = {}) => ({schemaVersion: 1, title: 'SOL price', dataset: 'coins.markets', params: {ids: 'solana'}, metric: 'price', subject: 'solana', ...x});

test('fixture mode works without a key and is labelled synthetic, never as CoinGecko', async () => {
  const svc = createMarketService({ingestor: createIngestor({})});
  const r = await svc.dataset('coins.markets', {ids: 'bitcoin'}, 'fixture');
  assert.equal(r.freshness.status, 'synthetic');
  assert.equal(r.provenance.attribution.url, null);
  assert.match(r.provenance.attribution.text, /not CoinGecko data/);
  assert.match(r.warnings.join(' '), /Synthetic development fixture/);
  const cat = svc.catalog();
  assert.deepEqual(cat.modes.map(m => [m.id, m.available]), [['live', false], ['historical', false], ['fixture', true]]);
});

test('no silent substitution: live mode without a key, wrong mode, or insufficient plan fail clearly', async () => {
  const none = createMarketService({ingestor: createIngestor({})});
  await assert.rejects(none.dataset('coins.markets', {}, 'live'), (e: {code: string}) => e.code === 'provider_not_configured');
  const demo = createMarketService({ingestor: createIngestor({key: 'k', tier: 'demo', fetcher: provider(marketsHandler).fetcher})});
  await assert.rejects(demo.dataset('coins.market_chart', {id: 'bitcoin'}, 'live'), (e: {status: number; message: string}) => e.status === 400 && /historical mode/.test(e.message));
  await assert.rejects(demo.dataset('coins.markets', {}, 'historical'), (e: {status: number}) => e.status === 400);
  await assert.rejects(demo.dataset('onchain.top_holders', {address: 'So11111111111111111111111111111111111111112'}, 'live'), (e: {status: number; code: string}) => e.status === 403 && e.code === 'plan_required');
  await assert.rejects(demo.dataset('coins.market_chart', {id: 'bitcoin', days: '366'}, 'historical'), (e: {code: string; message: string}) => e.code === 'plan_required' && /365 days/.test(e.message));
  await assert.rejects(demo.dataset('nope', {}, 'fixture'), (e: {status: number}) => e.status === 404);
});

test('live data: provenance, CoinGecko attribution, missing values and malformed payloads', async () => {
  let body: unknown = null;
  const p = provider(url => body !== null ? {status: 200, body} : marketsHandler(url));
  const svc = createMarketService({ingestor: createIngestor({key: 'k', tier: 'demo', fetcher: p.fetcher})});
  const r = await svc.dataset('coins.markets', {ids: 'solana,nullcoin'}, 'live');
  assert.equal(r.provenance.attribution.text, 'Data provided by CoinGecko');
  assert.equal(r.freshness.status, 'fresh');
  assert.ok(r.data.kind === 'dataset');
  assert.deepEqual(r.data.dataset.rows.map(x => x.price), [100, null], 'missing price stays null');
  const o = await svc.resolve(def({params: {ids: 'nullcoin'}, subject: 'nullcoin'}), 'live');
  assert.deepEqual(o.object.value, {type: 'money', value: null, currency: 'usd'});
  body = {error: 'unexpected'};
  await assert.rejects(svc.dataset('coins.markets', {ids: 'bitcoin'}, 'live'), (e: {code: string; status: number}) => e.code === 'provider_payload_invalid' && e.status === 502);
  assert.equal(svc.health().endpoints['coins.markets']!.lastFailure!.code, 'provider_payload_invalid');
});

test('failure policy: stale data only when the object asks for it, and always labelled', async () => {
  let t = 1_000_000, down = false;
  const p = provider(url => down ? {status: 503} : marketsHandler(url));
  const svc = createMarketService({ingestor: createIngestor({key: 'k', tier: 'demo', fetcher: p.fetcher, now: () => t, backoff: {baseMs: 1, maxMs: 1}, batchWindowMs: 0}), now: () => t});
  await svc.resolve(def(), 'live');
  t += 10 * 60_000; down = true;
  await assert.rejects(svc.resolve(def(), 'live'), /503/);
  t += 10;
  const r = await svc.resolve(def({failurePolicy: 'serve-stale-labelled'}), 'live');
  assert.equal(r.object.freshness.status, 'stale');
  assert.match(r.sources[0]!.warnings.join(' '), /last successful data because CoinGecko is unavailable/);
  assert.equal(r.object.value.type === 'money' && r.object.value.value, 100);
});

test('batched upstream use: many apps asking for overlapping coins share requests', async () => {
  const p = provider(marketsHandler);
  const svc = createMarketService({ingestor: createIngestor({key: 'k', tier: 'demo', fetcher: p.fetcher, batchWindowMs: 5})});
  await Promise.all([svc.dataset('coins.markets', {ids: 'bitcoin,solana'}, 'live'), svc.dataset('coins.markets', {ids: 'solana,ethereum'}, 'live'), svc.dataset('coins.markets', {ids: 'bitcoin'}, 'live')]);
  assert.equal(p.calls.length, 1);
  assert.deepEqual(p.calls[0]!.searchParams.get('ids')!.split(',').sort(), ['bitcoin', 'ethereum', 'solana']);
  await svc.dataset('coins.markets', {ids: 'ethereum,bitcoin'}, 'live');
  assert.equal(p.calls.length, 1, 'cached per item');
});

test('HTTP: catalog, datasets and resolve; no raw proxy; keys never leave the server', async () => {
  const p = provider(marketsHandler);
  const market = createMarketService({ingestor: createIngestor({key: 'super-secret-key', tier: 'demo', fetcher: p.fetcher})});
  const h = await startHarness({}, {market});
  try {
    const c = h.client();
    const cat = await (await c('/api/market/catalog')).json();
    assert.ok(cat.entries.length >= 19);
    assert.ok(!JSON.stringify(cat).includes('super-secret-key'));
    const ds = await c('/api/market/datasets/coins.markets?mode=live&ids=solana');
    assert.equal(ds.status, 200);
    const body = await ds.text();
    assert.ok(!body.includes('super-secret-key'));
    assert.equal((await c('/api/market/datasets/coins.markets?mode=live&ids=solana&vs_currency=eur')).status, 400, 'unknown parameters are refused');
    assert.equal((await c('/api/market/datasets/coins.markets?mode=live&path=/key')).status, 400);
    assert.equal((await c('/api/market/datasets/..%2Fkey?mode=live')).status, 404);
    assert.equal((await c('/api/market/datasets/coins.markets?mode=bogus')).status, 400);
    const res = await c('/api/market/objects/resolve', json({definition: def(), mode: 'live'}));
    assert.equal(res.status, 200);
    const {object} = await res.json();
    assert.equal(object.subject.id, 'solana');
    assert.equal(object.attribution.text, 'Data provided by CoinGecko');
    assert.equal((await c('/api/market/objects/resolve', json({definition: def({transform: {op: 'realized_volatility'}}), mode: 'live'}))).status, 422);
    assert.equal((await c('/api/market/objects/resolve', json({definition: {title: 'x'}, mode: 'fixture'}))).status, 400);
    const health = await (await c('/api/market/health')).json();
    assert.equal(health.status, 'healthy');
    assert.ok(p.calls.every(u => u.hostname === 'api.coingecko.com'));
  } finally { await h.close(); }
});

test('HTTP: provider failures map to clear statuses', async () => {
  const cases: [number, number, string][] = [[401, 502, 'provider_auth_failed'], [429, 503, 'provider_rate_limited'], [500, 502, 'provider_error']];
  for (const [upstream, status, code] of cases) {
    const market = createMarketService({ingestor: createIngestor({key: 'k', tier: 'demo', fetcher: provider(() => ({status: upstream})).fetcher})});
    const h = await startHarness({}, {market});
    try {
      const r = await h.client()('/api/market/datasets/global.overview?mode=live');
      const b = await r.json();
      assert.deepEqual([r.status, b.code], [status, code], `upstream ${upstream}`);
    } finally { await h.close(); }
  }
});

test('HTTP: per-client market rate limit applies to provider-backed modes only', async () => {
  const market = createMarketService({ingestor: createIngestor({key: 'k', tier: 'demo', fetcher: provider(marketsHandler).fetcher})});
  const h = await startHarness({MARKET_RATE_PER_MINUTE: '2'}, {market});
  try {
    const c = h.client();
    for (let i = 0; i < 2; i++) assert.equal((await c('/api/market/datasets/coins.markets?mode=live&ids=solana')).status, 200);
    assert.equal((await c('/api/market/datasets/coins.markets?mode=live&ids=solana')).status, 429);
    assert.equal((await c('/api/market/datasets/coins.markets?mode=fixture')).status, 200);
  } finally { await h.close(); }
});

test('HTTP: saved Market Objects are owner-only and validated', async () => {
  const h = await startHarness();
  try {
    const alice = await h.signIn(testWallet()), bob = await h.signIn(testWallet());
    assert.equal((await h.client()('/api/market/objects', json({definition: def()}))).status, 401);
    assert.equal((await alice('/api/market/objects', json({definition: def({params: {ids: 'NOT VALID'}})}))).status, 400);
    assert.equal((await alice('/api/market/objects', json({definition: def({dataset: 'coins.nope'})}))).status, 400);
    const created = await alice('/api/market/objects', json({definition: def()}));
    assert.equal(created.status, 201);
    const o = await created.json();
    assert.equal((await alice('/api/market/objects')).status, 200);
    assert.equal((await (await alice('/api/market/objects')).json()).length, 1);
    assert.equal((await (await bob('/api/market/objects')).json()).length, 0);
    assert.equal((await bob(`/api/market/objects/${o.id}`)).status, 404);
    assert.equal((await bob(`/api/market/objects/${o.id}`, {method: 'DELETE'})).status, 404);
    const upd = await alice('/api/market/objects', json({id: o.id, definition: def({title: 'Renamed'})}));
    assert.deepEqual([upd.status, (await upd.json()).title], [200, 'Renamed']);
    assert.equal((await alice(`/api/market/objects/${o.id}`, {method: 'DELETE'})).status, 200);
    assert.equal((await alice(`/api/market/objects/${o.id}`)).status, 404);
  } finally { await h.close(); }
});

// ── WebSocket stream with a fake socket ───────────────────────────────────
function fakeSocket() {
  const sockets: (SocketLike & {sent: string[]; emit(type: string, data?: unknown): void; url: string})[] = [];
  const factory = (url: string) => {
    const handlers: Record<string, ((ev: {data?: unknown}) => void)[]> = {};
    const s = {url, readyState: 0, sent: [] as string[],
      send(d: string) { this.sent.push(d); }, close() { this.readyState = 3; this.emit('close'); },
      addEventListener(t: string, l: (ev: {data?: unknown}) => void) { (handlers[t] ??= []).push(l); },
      emit(t: string, data?: unknown) { if (t === 'open') this.readyState = 1; for (const l of handlers[t] ?? []) l({data}); }};
    sockets.push(s);
    return s;
  };
  return {factory, sockets};
}

test('price stream: gated by plan, subscribes, charges 0.1 credit per message, pauses when over budget', () => {
  assert.equal(createPriceStream({key: 'k', tier: 'demo', enabled: true, chargeCredits: () => true}).status().reason, 'WebSocket streaming needs a paid CoinGecko plan (Basic or above)');
  assert.deepEqual(createPriceStream({key: 'k', tier: 'pro', enabled: false, chargeCredits: () => true}).track(['bitcoin']), []);
  let credits = 0.25;
  const f = fakeSocket();
  const s = createPriceStream({key: 'k&y', tier: 'basic', enabled: true, socketFactory: f.factory, chargeCredits: c => credits >= c ? (credits -= c, true) : false, maxCoins: 2});
  assert.deepEqual(s.track(['bitcoin', 'solana', 'ethereum']), ['bitcoin', 'solana'], 'bounded subscriptions');
  const sock = f.sockets[0]!;
  assert.equal(sock.url, 'wss://stream.coingecko.com/v1?x_cg_pro_api_key=k%26y');
  sock.emit('open');
  assert.equal(JSON.parse(sock.sent[0]!).command, 'subscribe');
  sock.emit('message', JSON.stringify({type: 'confirm_subscription'}));
  const setTokens = JSON.parse(JSON.parse(sock.sent[1]!).data);
  assert.deepEqual([setTokens.action, setTokens.coin_id], ['set_tokens', ['bitcoin', 'solana']]);
  sock.emit('message', JSON.stringify({c: 'C1', i: 'bitcoin', vs: 'usd', p: 95000, pp: 1.5, m: 1.9e12, v: 3e10, t: 1765324800}));
  sock.emit('message', 'not json');
  assert.deepEqual([s.quote('bitcoin')!.price, s.quote('bitcoin')!.observedAt], [95000, '2025-12-10T00:00:00.000Z']);
  sock.emit('message', JSON.stringify({c: 'C1', i: 'solana', p: null}));
  assert.equal(s.quote('solana')!.price, null);
  sock.emit('message', JSON.stringify({c: 'C1', i: 'bitcoin', p: 1}));
  assert.equal(s.status().state, 'paused', '0.25 credits cover two messages, not three');
  assert.equal(f.sockets.length, 1, 'no reconnect while paused');
  s.close();
});

test('price stream reconnects with backoff after a disconnect', async () => {
  const f = fakeSocket();
  const s = createPriceStream({key: 'k', tier: 'pro', enabled: true, socketFactory: f.factory, chargeCredits: () => true, reconnect: {baseMs: 1, maxMs: 5}});
  s.track(['bitcoin']);
  f.sockets[0]!.emit('open');
  f.sockets[0]!.emit('close');
  assert.equal(s.status().state, 'reconnecting');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(f.sockets.length, 2);
  assert.equal(s.status().reconnects, 1);
  s.close();
});

test('stream dataset via the service: live only, bounded ids, labelled warnings', async () => {
  const f = fakeSocket();
  const stream = createPriceStream({key: 'k', tier: 'pro', enabled: true, socketFactory: f.factory, chargeCredits: () => true});
  const svc = createMarketService({ingestor: createIngestor({key: 'k', tier: 'pro'}), stream});
  await assert.rejects(svc.dataset('stream.simple_price', {ids: 'bitcoin'}, 'fixture'), /live data only/);
  await assert.rejects(svc.dataset('stream.simple_price', {ids: Array.from({length: 26}, (_, i) => `c${i}`).join(',')}, 'live'), /1–25/);
  const first = await svc.dataset('stream.simple_price', {ids: 'bitcoin'}, 'live');
  assert.match(first.warnings.join(' '), /No streamed update yet for bitcoin/);
  stream.close();
});

test('a history shorter than the requested lookback is labelled, a full one is not', async () => {
  const DAY = 86_400_000, end = Date.now() - 60_000;
  const history = (days: number) => ({prices: Array.from({length: days + 1}, (_, i) => [end - (days - i) * DAY, 100 + i]), market_caps: [], total_volumes: []});
  const {fetcher} = provider(url => url.pathname.includes('/young/') ? {status: 200, body: history(12)} : {status: 200, body: history(90)});
  const svc = createMarketService({ingestor: createIngestor({key: 'k', tier: 'demo', fetcher})});
  const young = await svc.dataset('coins.market_chart', {id: 'young', days: 90}, 'historical');
  assert.match(young.warnings.join(' '), /about 12 day\(s\) of history for the requested 90/);
  const full = await svc.dataset('coins.market_chart', {id: 'bitcoin', days: 90}, 'historical');
  assert.equal(full.warnings.some(w => /of history for the requested/.test(w)), false, full.warnings.join(' | '));
});

test('many visitors refreshing the same data share one upstream request; metrics report it', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const calls: string[] = [];
  const fetcher: Fetcher = async u => {
    calls.push(u);
    await gate; // hold the first request in flight so the others must join it
    return {ok: true, status: 200, headers: {get: () => null}, json: async () => [COIN('bitcoin', 100), COIN('solana', 150)]};
  };
  const ingestor = createIngestor({key: 'k', tier: 'demo', fetcher, creditBudget: {daily: 1000, monthly: 10_000}});
  const market = createMarketService({ingestor});
  const token = 'metrics-token-0123456789abcdef';
  const h = await startHarness({MARKET_RATE_PER_MINUTE: '1000', METRICS_TOKEN: token}, {market});
  try {
    const url = `${h.base}/api/market/datasets/coins.markets?mode=live&ids=bitcoin,solana`;
    const pending = Array.from({length: 50}, () => fetch(url));
    await new Promise(r => setTimeout(r, 50));
    release();
    const responses = await Promise.all(pending);
    assert.deepEqual([...new Set(responses.map(r => r.status))], [200]);
    assert.equal(calls.length, 1, '50 concurrent visitors → one upstream request');
    // Within the cache TTL, later refreshes are served from the shared cache.
    for (let i = 0; i < 20; i++) assert.equal((await fetch(url)).status, 200);
    assert.equal(calls.length, 1, 'refreshes inside the TTL never reach CoinGecko');
    // Metrics: absent without the token, refused with a wrong one, Prometheus text with the right one.
    assert.equal((await fetch(`${h.base}/api/metrics`)).status, 401);
    assert.equal((await fetch(`${h.base}/api/metrics`, {headers: {authorization: 'Bearer wrong-token-0123456789abcdef'}})).status, 401);
    const m = await fetch(`${h.base}/api/metrics`, {headers: {authorization: `Bearer ${token}`}});
    assert.equal(m.status, 200);
    assert.match(m.headers.get('content-type')!, /^text\/plain; version=0\.0\.4/);
    const text = await m.text();
    assert.match(text, /foundry_provider_events_total\{provider="coingecko",event="upstream_calls"\} 1\n/);
    assert.match(text, /foundry_provider_credits_used\{provider="coingecko",period="day"\} 1\n/);
    assert.match(text, /foundry_provider_credits_budget\{provider="coingecko",period="day"\} 1000\n/);
    assert.match(text, /foundry_http_requests_total\{kind="api",method="GET",status="2xx"\} 7\d\n/);
    assert.ok(!text.includes(token) && !text.includes('"k"'), 'no secrets in metrics');
  } finally { await h.close(); }
  const off = await startHarness();
  try { assert.equal((await fetch(`${off.base}/api/metrics`)).status, 404, 'no token configured: no endpoint'); } finally { await off.close(); }
});
