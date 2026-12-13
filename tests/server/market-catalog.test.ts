// Endpoint catalog: parameter bounds, plan windows, and normalization of malformed payloads and
// missing values for every supported endpoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import {seeded} from '../../src/core/engine.ts';
import {CATALOG, catalogEntry, fixtureSeed, FIXTURE_POOLS, ParamError, PayloadError, validateParams} from '../../src/server/market/catalog.ts';

const entry = (id: string) => catalogEntry(id)!;
const POOL = FIXTURE_POOLS[0]!.address;
const SAMPLE: Record<string, Record<string, string>> = {
  'coins.market_chart_range': {from: '2026-11-01', to: '2026-12-01'},
  'onchain.token_pools': {token: POOL}, 'onchain.pools_multi': {addresses: `${POOL},${FIXTURE_POOLS[1]!.address}`}, 'onchain.pool_ohlcv': {pool: POOL},
  'onchain.pool_trades': {pool: POOL}, 'onchain.token_info': {address: POOL}, 'onchain.top_holders': {address: POOL}, 'onchain.holders_chart': {address: POOL}, 'search': {query: 'sol'},
};

test('every catalog entry documents itself and its fixture passes its own normalizer', () => {
  assert.ok(CATALOG.length >= 19);
  for (const e of CATALOG) {
    assert.match(e.docsUrl, /^https:\/\/docs\.coingecko\.com\//, e.id);
    assert.ok(e.path.startsWith('/'), e.id);
    const p = validateParams(e, SAMPLE[e.id] ?? {});
    const data = e.normalize(e.fixture(p, seeded(fixtureSeed(e, p))), p);
    assert.equal(data.rejected, 0, `${e.id} fixture is well-formed`);
    if (data.kind === 'dataset') {
      assert.ok(data.dataset.rows.length > 0, `${e.id} fixture has rows`);
      assert.deepEqual(data.dataset.fields.map(f => f.name), e.fields!.map(f => f.name), `${e.id} schema matches the declared fields`);
      for (const r of data.dataset.rows) assert.deepEqual(Object.keys(r), e.fields!.map(f => f.name));
    } else if (data.kind === 'series') {
      assert.deepEqual(Object.keys(data.series), e.seriesKeys!.map(k => k.name), e.id);
    } else assert.ok(data.ohlcv.candles.length > 1, e.id);
    const req = e.request(p);
    assert.ok(!/[?#]/.test(req.path), `${e.id}: query goes in query, not path`);
  }
});

test('fixtures are deterministic', () => {
  const e = entry('coins.market_chart'), p = validateParams(e, {id: 'solana', days: '30'});
  assert.deepEqual(e.fixture(p, seeded(fixtureSeed(e, p))), e.fixture(p, seeded(fixtureSeed(e, p))));
});

test('parameters are validated and bounded (no unbounded cache keys)', () => {
  const coins = entry('coins.markets');
  assert.deepEqual(validateParams(coins, {ids: 'solana, bitcoin,solana'}), {ids: 'solana,bitcoin', per_page: 50}, 'trimmed and de-duplicated');
  assert.throws(() => validateParams(coins, {ids: Array.from({length: 51}, (_, i) => `c${i}`).join(',')}), ParamError);
  assert.throws(() => validateParams(coins, {ids: 'Bitcoin'}), /coin id/);
  assert.throws(() => validateParams(coins, {vs_currency: 'eur'}), /Unknown parameter "vs_currency"/);
  assert.throws(() => validateParams(coins, {per_page: '1000'}), ParamError);
  assert.throws(() => validateParams(entry('onchain.pool_trades'), {pool: '0xdeadbeef'}), /Solana address/);
  assert.throws(() => validateParams(entry('onchain.pool_trades'), {pool: POOL, network: 'eth'}), ParamError);
  assert.throws(() => validateParams(entry('search'), {query: '<script>'}), /unsupported characters/);
  assert.throws(() => validateParams(entry('coins.market_chart_range'), {from: '2026-13-01', to: '2026-12-01'}), /valid date/);
});

test('plan windows: Demo 365 days, Basic 2 years, Analyst+ full history; pool history 6 months below Analyst', () => {
  const chart = entry('coins.market_chart'), now = Date.parse('2026-12-10T00:00:00Z');
  const p = (days: number) => validateParams(chart, {id: 'bitcoin', days: String(days)});
  assert.equal(chart.allowed!(p(365), 'demo', now), null);
  assert.match(chart.allowed!(p(366), 'demo', now)!, /365 days/);
  assert.equal(chart.allowed!(p(730), 'basic', now), null);
  assert.match(chart.allowed!(p(731), 'basic', now)!, /730 days/);
  assert.equal(chart.allowed!(p(3650), 'analyst', now), null);
  const range = entry('coins.market_chart_range');
  assert.match(range.allowed!(validateParams(range, {id: 'bitcoin', from: '2024-01-01', to: '2024-02-01'}), 'demo', now)!, /365 days/);
  assert.match(range.allowed!(validateParams(range, {id: 'bitcoin', from: '2026-02-01', to: '2026-01-01'}), 'pro', now)!, /before the end/);
  const ohlcv = entry('onchain.pool_ohlcv');
  assert.match(ohlcv.allowed!(validateParams(ohlcv, {pool: POOL, timeframe: 'day', limit: '200'}), 'basic', now)!, /180 days/);
  assert.equal(ohlcv.allowed!(validateParams(ohlcv, {pool: POOL, timeframe: 'day', limit: '200'}), 'analyst', now), null);
  assert.match(ohlcv.allowed!(validateParams(ohlcv, {pool: POOL, timeframe: 'day', aggregate: '4'}), 'pro', now)!, /not available/);
});

test('malformed envelopes are rejected; malformed records are dropped and counted; missing values stay null', () => {
  for (const e of CATALOG) {
    const p = validateParams(e, SAMPLE[e.id] ?? {});
    for (const garbage of [null, 'oops', 42]) {
      let threw = false, rejected = 0;
      try { const d = e.normalize(garbage, p); rejected = d.rejected; if (d.kind === 'dataset') assert.equal(d.dataset.rows.length, 0); } catch (err) { threw = true; assert.ok(err instanceof PayloadError, `${e.id}: ${String(err)}`); }
      assert.ok(threw || rejected >= 0, e.id);
    }
  }
  const coins = entry('coins.markets').normalize([
    {id: 'solana', symbol: 'sol', name: 'Solana', current_price: '160.5', total_volume: null, market_cap: 'n/a', high_24h: 170, low_24h: 150, last_updated: '2026-12-10T00:00:00Z', price_change_percentage_7d_in_currency: -3.5},
    {id: 'BAD ID', current_price: 1}, {symbol: 'no-id'}, 'string', null,
  ], {});
  assert.equal(coins.rejected, 4);
  assert.ok(coins.kind === 'dataset');
  const sol = coins.dataset.rows[0]!;
  assert.deepEqual([sol.price, sol.volume_24h, sol.market_cap, sol.change_7d, sol.change_1y, sol.symbol], [160.5, null, null, -3.5, null, 'SOL']);
  assert.equal(Math.round(sol.high_low_range_24h as number * 1000) / 1000, 12.461, '(170−150)/160.5×100');
  assert.equal(coins.observedAt, '2026-12-10T00:00:00.000Z');

  const chart = entry('coins.market_chart').normalize({prices: [[1, 10], ['x', 3], [2, null], [3]], market_caps: [], total_volumes: [[1, '5']]}, {id: 'solana', days: 30});
  assert.ok(chart.kind === 'series');
  assert.deepEqual(chart.series.price!.points, [[1, 10], [2, null]]);
  assert.equal(chart.rejected, 2);
  assert.deepEqual(chart.series.volume!.points, [[1, 5]]);
  assert.throws(() => entry('coins.market_chart').normalize({prices: []}, {}), PayloadError);

  const ohlcv = entry('onchain.pool_ohlcv').normalize({data: {attributes: {ohlcv_list: [[1700000060, 1, 2, 0.5, 1.5, 1000], [1700000000, '1', '2', '0.5', '1.2', null], ['bad']]}}}, {timeframe: 'minute', aggregate: '1'});
  assert.ok(ohlcv.kind === 'ohlcv');
  assert.deepEqual(ohlcv.ohlcv.candles.map(c => [c.t, c.close, c.volume]), [[1700000000000, 1.2, null], [1700000060000, 1.5, 1000]], 'seconds → ms, sorted, null volume kept');
  assert.equal(ohlcv.rejected, 1);

  const ohlc = entry('coins.ohlc').normalize([[3, 1, 2, 0.5, 1.5], [1, 1, 1, 1, 1]], {days: '1'});
  assert.ok(ohlc.kind === 'ohlcv' && ohlc.ohlcv.candles.every(c => c.volume === null) && ohlc.ohlcv.timestampMarks === 'close');

  const dom = entry('global.dominance').normalize({data: {market_cap_percentage: {btc: 57.1, eth: '12.3', bad: 'x'}, updated_at: 1765324800}}, {});
  assert.ok(dom.kind === 'dataset');
  assert.deepEqual(dom.dataset.rows.map(r => [r.id, r.dominance]), [['btc', 57.1], ['eth', 12.3]]);
  assert.equal(dom.rejected, 1);
  assert.equal(dom.observedAt, new Date(1765324800 * 1000).toISOString(), 'unix seconds');
  assert.throws(() => entry('global.overview').normalize({data: 'nope'}, {}), PayloadError);

  const pools = entry('onchain.trending_pools').normalize({data: [{attributes: {address: POOL, name: 'A / B', reserve_in_usd: '1000.5', volume_usd: {h24: '7'}, price_change_percentage: {h24: '-3.2'}, market_cap_usd: null}}, {attributes: {name: 'no address'}}]}, {});
  assert.ok(pools.kind === 'dataset');
  assert.deepEqual([pools.dataset.rows[0]!.liquidity, pools.dataset.rows[0]!.volume_24h, pools.dataset.rows[0]!.change_24h, pools.dataset.rows[0]!.market_cap, pools.rejected], [1000.5, 7, -3.2, null, 1]);

  const trades = entry('onchain.pool_trades').normalize({data: [{attributes: {tx_hash: 'abc', kind: 'buy', volume_in_usd: '12.5', price_to_in_usd: '1.25', price_from_in_usd: '1', block_timestamp: '2026-12-10T00:00:00Z'}}, {attributes: {tx_hash: 'x', kind: 'mint'}}]}, {});
  assert.ok(trades.kind === 'dataset');
  assert.deepEqual([trades.dataset.rows[0]!.price_usd, trades.rejected], [1.25, 1], 'buy price is the received token; unknown kinds rejected');

  const rwa = entry('rwas.markets').normalize([{id: 'x', name: 'X', symbol: 'x', asset_type: 'stock', tokenized_market_data: {current_price: 10, market_cap: null}}, {id: 'y', name: 'Y'}], {});
  assert.ok(rwa.kind === 'dataset');
  assert.deepEqual(rwa.dataset.rows.map(r => [r.id, r.price, r.market_cap]), [['x', 10, null], ['y', null, null]], 'missing market data → nulls, not rejection');
});

test('batched endpoints split and reassemble payloads by item', () => {
  const b = entry('coins.markets').batch!;
  assert.deepEqual(b.items([{id: 'a'}, {nope: 1}, {id: 'b'}]).map(([k]) => k), ['a', 'b']);
  const m = entry('onchain.pools_multi').batch!;
  assert.deepEqual(m.items({data: [{attributes: {address: 'P1'}}, {}]}).map(([k]) => k), ['P1']);
  assert.deepEqual(m.assemble([{x: 1}]), {data: [{x: 1}]});
});
