// Market Object definitions, resolution and freshness.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assessFreshness, definitionId, resolveDefinition, ResolveError, validateDefinition, ATTRIBUTION, type NormalizedData, type ResolveInput} from '../../src/core/market/object.ts';
import {series} from '../../src/core/market/values.ts';
import {SpecError} from '../../src/core/spec/common.ts';

const coins: NormalizedData = {kind: 'dataset', rejected: 1, observedAt: '2026-12-10T00:00:00.000Z', dataset: {type: 'dataset',
  fields: [
    {name: 'id', label: 'Coin id', type: 'text', unit: '', description: ''}, {name: 'name', label: 'Name', type: 'text', unit: '', description: ''},
    {name: 'price', label: 'Price', type: 'money', unit: 'USD', description: 'current_price'}, {name: 'volume_24h', label: '24h volume', type: 'money', unit: 'USD', description: ''},
    {name: 'market_cap', label: 'Market cap', type: 'money', unit: 'USD', description: ''}, {name: 'change_24h', label: '24h change', type: 'percentage', unit: '%', description: ''},
  ],
  rows: [
    {id: 'bitcoin', name: 'Bitcoin', price: 95000, volume_24h: 3e10, market_cap: 1.9e12, change_24h: -1},
    {id: 'solana', name: 'Solana', price: 160, volume_24h: 3.9e9, market_cap: 78e9, change_24h: 4},
    {id: 'nodata', name: 'No data', price: null, volume_24h: null, market_cap: null, change_24h: null},
  ]}};
const DAY = 86_400_000;
const prices = (xs: number[]): NormalizedData => ({kind: 'series', rejected: 0, observedAt: null, series: {price: series(xs.map((v, i) => [i * DAY, v]), {valueType: 'money', interval: 'daily'})}});
const base = (primary: NormalizedData, extra: Partial<ResolveInput> = {}): ResolveInput => ({
  primary, provenance: {provider: 'CoinGecko', endpoint: 'coins.markets', path: '/coins/markets', docsUrl: null, mode: 'live', retrievedAt: '2026-12-10T00:00:00.000Z', cached: false, attribution: ATTRIBUTION.coingecko},
  window: {kind: 'instant', description: 'now'}, refresh: {mode: 'cached-on-demand', ttlSeconds: 60},
  freshness: {status: 'fresh', ageMs: 0, maxAgeMs: 60000, providerLagging: false, note: ''}, ...extra,
});
const def = (x: Record<string, unknown>) => validateDefinition({schemaVersion: 1, title: 'T', dataset: 'coins.markets', params: {}, metric: 'price', ...x});

test('definitions are validated structurally with precise messages', () => {
  assert.throws(() => validateDefinition({schemaVersion: 2, title: 'x', dataset: 'coins.markets', params: {}, metric: 'price'}), (e: SpecError) => /schema version/.test(e.message));
  assert.throws(() => def({title: ''}), /Title is required/);
  assert.throws(() => def({metric: 'price; drop'}), /Invalid metric/);
  assert.throws(() => def({transform: {op: 'eval'}}), /Unknown transformation/);
  assert.throws(() => def({transform: {op: 'moving_average'}}), /window of at least 2/);
  assert.throws(() => def({transform: {op: 'ratio', numerator: 'volume_24h'}}), /numerator and a denominator/);
  assert.throws(() => def({transform: {op: 'correlation'}}), /benchmark/);
  assert.equal(def({}).failurePolicy, 'fail', 'default failure policy');
  assert.equal(def({}).transform.op, 'none');
});

test('every resolved object declares the full contract', () => {
  const o = resolveDefinition(def({subject: 'solana'}), base(coins, {subjectRef: id => ({kind: 'coin', provider: 'coingecko', id, name: 'Solana'})}));
  for (const k of ['id', 'schemaVersion', 'provider', 'source', 'subject', 'metric', 'unit', 'dataType', 'window', 'refresh', 'timestamp', 'methodology', 'freshness', 'missingValuePolicy', 'failurePolicy', 'attribution', 'value'] as const) {
    assert.ok(o[k] !== undefined, `missing ${k}`);
  }
  assert.deepEqual(o.value, {type: 'money', value: 160, currency: 'usd'});
  assert.equal(o.unit, 'USD');
  assert.equal(o.subject?.name, 'Solana');
  assert.match(o.methodology, /1 malformed provider record/);
  assert.equal(o.attribution.text, 'Data provided by CoinGecko');
});

test('row, column and series transformations produce correctly typed values', () => {
  const ratio = resolveDefinition(def({subject: 'solana', transform: {op: 'ratio', numerator: 'volume_24h', denominator: 'market_cap'}}), base(coins));
  assert.equal(ratio.dataType, 'ratio');
  assert.equal(ratio.value.type === 'ratio' && ratio.value.value, 0.05);
  assert.throws(() => resolveDefinition(def({subject: 'solana', transform: {op: 'ratio', numerator: 'change_24h', denominator: 'price'}}), base(coins)), (e: ResolveError) => /same unit/.test(e.message));
  const missing = resolveDefinition(def({subject: 'nodata'}), base(coins));
  assert.equal(missing.value.type === 'money' && missing.value.value, null, 'missing stays null');
  const mean = resolveDefinition(def({transform: {op: 'aggregate', fn: 'mean'}}), base(coins));
  assert.equal(mean.value.type === 'money' && mean.value.value, (95000 + 160) / 2);
  assert.match(mean.methodology, /over 2 of 3 rows/);
  const ranks = resolveDefinition(def({metric: 'change_24h', transform: {op: 'rank'}}), base(coins));
  assert.ok(ranks.value.type === 'dataset');
  assert.deepEqual(ranks.value.rows.map(r => r.rank), [2, 1, null]);
  assert.throws(() => resolveDefinition(def({subject: 'ghost'}), base(coins)), /not in this dataset/);
  assert.throws(() => resolveDefinition(def({transform: {op: 'realized_volatility'}}), base(coins)), /needs a time series/);

  const pct = resolveDefinition(def({dataset: 'coins.market_chart', transform: {op: 'percent_change'}}), base(prices([100, 90, 120])));
  assert.deepEqual(pct.value, {type: 'percentage', value: 20});
  const dd = resolveDefinition(def({dataset: 'coins.market_chart', transform: {op: 'max_drawdown'}}), base(prices([100, 90, 120])));
  assert.equal(dd.value.type === 'percentage' && Math.round(dd.value.value! * 1e9) / 1e9, -10);
  const rel = resolveDefinition(def({dataset: 'coins.market_chart', transform: {op: 'relative_performance', benchmark: {params: {}, metric: 'price'}}}), base(prices([100, 110]), {benchmark: prices([100, 100])}));
  assert.ok(rel.value.type === 'timeseries' && Math.abs(rel.value.points[1]![1]! - 10) < 1e-9);
  const idx = resolveDefinition(def({dataset: 'coins.market_chart', transform: {op: 'weighted_index', components: [{params: {}, weight: 1}, {params: {}, weight: 1}]}}), base(prices([1]), {components: [prices([100, 200]), prices([50, 50])]}));
  assert.ok(idx.value.type === 'timeseries');
  assert.deepEqual(idx.value.points.map(p => p[1]), [100, 150]);
  assert.throws(() => resolveDefinition(def({dataset: 'coins.market_chart', metric: 'volume'}), base(prices([1, 2]))), /not available here/);
});

test('freshness: fresh, stale, provider lag and synthetic', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const fresh = assessFreshness({mode: 'live', retrievedAt: '2026-12-10T11:59:30Z', observedAt: '2026-12-10T11:58:00Z', now, ttlMs: 60_000, providerMaxLagMs: 30 * 60_000});
  assert.equal(fresh.status, 'fresh');
  assert.equal(fresh.ageMs, 30_000);
  const stale = assessFreshness({mode: 'live', retrievedAt: '2026-12-10T11:50:00Z', observedAt: null, now, ttlMs: 60_000, providerMaxLagMs: null});
  assert.equal(stale.status, 'stale');
  assert.match(stale.note, /600 s ago/);
  const lagging = assessFreshness({mode: 'live', retrievedAt: '2026-12-10T12:00:00Z', observedAt: '2026-12-10T10:00:00Z', now, ttlMs: 60_000, providerMaxLagMs: 30 * 60_000});
  assert.equal(lagging.status, 'fresh');
  assert.equal(lagging.providerLagging, true, 'just fetched, but the provider itself is 2 h behind');
  assert.equal(assessFreshness({mode: 'fixture', retrievedAt: null, observedAt: null, now, ttlMs: 1, providerMaxLagMs: null}).status, 'synthetic');
});

test('object ids are stable regardless of key order', () => {
  const a = def({params: {ids: 'bitcoin', per_page: 5}});
  const b = validateDefinition({metric: 'price', params: {per_page: 5, ids: 'bitcoin'}, dataset: 'coins.markets', title: 'T', schemaVersion: 1});
  assert.equal(definitionId(a), definitionId(b));
  assert.notEqual(definitionId(a), definitionId(def({params: {ids: 'solana', per_page: 5}})));
});
