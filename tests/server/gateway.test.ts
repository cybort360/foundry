import test from 'node:test';
import assert from 'node:assert/strict';
import {makeGateway} from '../../src/server/providers/gateway.ts';
import {normalizeCoins, normalizePools} from '../../src/server/providers/coingecko/normalize.ts';
import {AppError} from '../../src/server/errors.ts';

const coin = (id: string, extra = {}) => ({id, symbol: id.slice(0, 3), current_price: 10, high_24h: 11, low_24h: 9, price_change_percentage_24h: 1, total_volume: 5, market_cap: 100, last_updated: '2026-12-01T00:00:00Z', ...extra});
const ok = (body: unknown, calls: {n: number}) => async (url: string, init: {headers: Record<string, string>}) => { calls.n++; assert.ok(init.headers['x-cg-pro-api-key'] === 'k' || init.headers['x-cg-demo-api-key'] === 'k'); void url; return {ok: true, status: 200, json: async () => body}; };

test('normalization drops malformed rows, counts them, and keeps nulls as nulls', () => {
  const {rows, rejected} = normalizeCoins([coin('solana'), {symbol: 'no-id'}, null, coin('bonk', {current_price: 'n/a', total_volume: '42.5'})]);
  assert.equal(rejected, 2);
  assert.deepEqual(rows.map(r => [r.id, r.price, r.volume]), [['solana', 10, 5], ['bonk', null, 42.5]]);
  assert.equal(rows[1]!.range, null, 'range needs a positive price');
  assert.throws(() => normalizeCoins({not: 'an array'}), /Invalid CoinGecko coin payload/);
  const pools = normalizePools({data: [{attributes: {address: 'A', name: 'A / B', reserve_in_usd: '1000.5', volume_usd: {h24: '7'}, price_change_percentage: {h24: '-3.2'}}}, {attributes: {name: 'no address'}}]});
  assert.deepEqual([pools.rows[0]!.liquidity, pools.rows[0]!.volume, pools.rows[0]!.change, pools.rows[0]!.marketCap, pools.rejected], [1000.5, 7, -3.2, null, 1]);
});

test('live snapshots expose retrieval time, cache age and rejected-row counts', async () => {
  let t = 1_000_000;
  const calls = {n: 0};
  const g = makeGateway({key: 'k', now: () => t, fetcher: ok([coin('solana'), {bad: true}], calls) as never});
  const first = await g.get('coins');
  assert.equal(first.mode, 'live');
  assert.equal(first.asOf, new Date(1_000_000).toISOString());
  assert.equal(first.rejectedRows, 1);
  t += 5_000;
  const cached = await g.get('coins');
  assert.equal(cached.cached, true);
  assert.equal(cached.ageMs, 5_000);
  t += 60_000;
  await g.get('coins');
  assert.equal(calls.n, 2, 'refetched after TTL');
  assert.equal(g.stats().cacheHits, 1);
});

test('per-minute budget is enforced with Retry-After', async () => {
  let t = 0;
  const g = makeGateway({key: 'k', ttl: 1, now: () => t, budgetPerMinute: 2, fetcher: ok([coin('solana')], {n: 0}) as never});
  await g.get('coins'); t += 10; await g.get('pools').catch(() => {}); t += 10;
  await assert.rejects(g.get('coins'), (e: AppError) => e.code === 'provider_budget_exhausted' && e.status === 503 && e.retryAfter! >= 59);
  t += 60_001;
  await assert.doesNotReject(g.get('coins'));
});

test('failures trigger exponential per-source backoff and honour upstream Retry-After', async () => {
  let t = 0, calls = 0;
  const g = makeGateway({key: 'k', now: () => t, backoff: {baseMs: 1000, maxMs: 10_000}, fetcher: (async () => { calls++; return {ok: false, status: 500, json: async () => ({})}; }) as never});
  await assert.rejects(g.get('coins'), /responded 500/);
  await assert.rejects(g.get('coins'), (e: AppError) => e.code === 'provider_unavailable' && e.retryAfter === 1);
  assert.equal(calls, 1, 'no upstream call during cooldown');
  t += 1001;
  await assert.rejects(g.get('coins'), /responded 500/);
  await assert.rejects(g.get('coins'), (e: AppError) => e.retryAfter === 2, 'second failure doubles the wait');
  const limited = makeGateway({key: 'k', now: () => 0, fetcher: (async () => ({ok: false, status: 429, json: async () => ({}), headers: {get: () => '30'}})) as never});
  await assert.rejects(limited.get('pools'), /429/);
  await assert.rejects(limited.get('pools'), (e: AppError) => e.retryAfter === 30);
});

test('never substitutes demo data and reports configuration problems clearly', async () => {
  await assert.rejects(makeGateway().get('coins'), (e: AppError) => e.code === 'provider_not_configured' && /CG_API_KEY/.test(e.message));
  await assert.rejects(makeGateway({key: 'k', fetcher: ok([], {n: 0}) as never}).get('coins'), /No market observations/);
  await assert.rejects(makeGateway({key: 'k', fetcher: (async () => { throw Object.assign(new Error('t'), {name: 'TimeoutError'}); }) as never}).get('coins'), /timed out/);
});
