// Node semantics: transforms, financial computations and logic, checked against hand-computed
// values and against core/market/transforms (the same functions Market Objects use).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../src/core/market/transforms.ts';
import {runApp, num} from './harness.ts';

const DAY = 86_400_000;
const table = (rows: Record<string, unknown>[], fields: [string, string][]) => ({id: 't', type: 'data.static', config: {fields: fields.map(([name, type]) => ({name, label: name, type})), rows}});
const app = (sources: unknown[], graph: unknown[], extra: Record<string, unknown> = {}) => ({type: 'foundry', version: 3, title: 'T', description: 'D', author: 'A', theme: 'mint', sources, graph, ui: {type: 'grid', id: 'root'}, ...extra});
const rowsOf = (s: Awaited<ReturnType<typeof runApp>>, id: string, port = 'rows') => (s.node(id)!.outputs[port] as unknown as {data: {rows: Record<string, unknown>[]}}).data.rows;
const ROWS = [{id: 'a', g: 'x', v: 10, w: 1, r: 5}, {id: 'b', g: 'y', v: 30, w: 3, r: -1}, {id: 'c', g: 'x', v: null, w: 2, r: 2}, {id: 'd', g: 'y', v: 20, w: 0, r: null}];
const FIELDS: [string, string][] = [['id', 'text'], ['g', 'text'], ['v', 'money'], ['w', 'quantity'], ['r', 'percentage']];

test('sort is stable with unavailable values last in both directions; limit and select', async () => {
  const s = await runApp(app([table(ROWS, FIELDS)], [
    {id: 'desc', type: 'sort', inputs: {rows: 't'}, config: {by: 'v', dir: 'desc'}},
    {id: 'asc', type: 'sort', inputs: {rows: 't'}, config: {by: 'v', dir: 'asc'}},
    {id: 'top', type: 'limit', inputs: {rows: 'desc'}, config: {count: 2}},
    {id: 'cols', type: 'select', inputs: {rows: 'top'}, config: {fields: ['v', 'id']}},
  ]));
  assert.deepEqual(rowsOf(s, 'desc').map(r => r.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(rowsOf(s, 'asc').map(r => r.id), ['a', 'd', 'b', 'c']);
  assert.deepEqual(rowsOf(s, 'cols'), [{v: 30, id: 'b'}, {v: 20, id: 'd'}]);
});

test('group, merge, join and normalize', async () => {
  const s = await runApp(app([table(ROWS, FIELDS)], [
    {id: 'sums', type: 'group', inputs: {rows: 't'}, config: {by: 'g', fn: 'sum', field: 'v'}},
    {id: 'both', type: 'merge', inputs: {tables: ['t', 't']}},
    {id: 'joined', type: 'join', inputs: {left: 't', right: 'sums'}, config: {leftKey: 'g', rightKey: 'g', fields: ['value'], prefix: 'group_', how: 'left'}},
    {id: 'share', type: 'normalize', inputs: {rows: 't'}, config: {field: 'v', method: 'share', as: 'pct'}},
    {id: 'rank', type: 'normalize', inputs: {rows: 't'}, config: {field: 'v', method: 'rank', as: 'rk'}},
  ]));
  assert.deepEqual(rowsOf(s, 'sums'), [{g: 'x', value: 10}, {g: 'y', value: 50}]);
  assert.equal(rowsOf(s, 'both').length, 8);
  assert.deepEqual(rowsOf(s, 'joined').map(r => r.group_value), [10, 50, 10, 50]);
  assert.deepEqual(rowsOf(s, 'share').map(r => r.pct), [10 / 60 * 100, 50, null, 20 / 60 * 100]);
  assert.deepEqual(rowsOf(s, 'rank').map(r => r.rk), [3, 1, null, 2]);
});

test('weighted return and portfolio value never treat missing values as zero', async () => {
  const s = await runApp(app([table(ROWS, FIELDS), {id: 'px', type: 'data.static', config: {fields: [{name: 'id', label: 'id', type: 'text'}, {name: 'price', label: 'p', type: 'money'}], rows: [{id: 'a', price: 2}, {id: 'b', price: 3}]}}], [
    {id: 'wr', type: 'weighted_return', inputs: {rows: 't'}, config: {returnField: 'r', weightField: 'w'}},
    {id: 'pf', type: 'portfolio_value', inputs: {holdings: 't', prices: 'px'}, config: {quantity: 'w'}},
  ]));
  assert.equal(num(s, 'wr'), (5 * 1 + -1 * 3 + 2 * 2) / (1 + 3 + 2));
  assert.equal(num(s, 'pf', 'total'), 1 * 2 + 3 * 3);
  assert.equal(num(s, 'pf', 'missing'), 2);
  assert.deepEqual(rowsOf(s, 'pf', 'positions').map(r => r.weight), [2 / 11 * 100, 9 / 11 * 100, null, null]);
});

test('series computations match the shared market transforms', async () => {
  const s = await runApp(app([{id: 'h', type: 'data.history', config: {asset: 'bitcoin', days: 30}}, {id: 'e', type: 'data.history', config: {asset: 'ethereum', days: 30}}], [
    {id: 'chg', type: 'pct_change', inputs: {series: 'h.price'}},
    {id: 'vol', type: 'volatility', inputs: {series: 'h.price'}},
    {id: 'dd', type: 'drawdown', inputs: {series: 'h.price'}},
    {id: 'sma', type: 'moving_average', inputs: {series: 'h.price'}, config: {window: 24}},
    {id: 'corr', type: 'correlation', inputs: {a: 'h.price', b: 'e.price'}},
    {id: 'rel', type: 'relative_return', inputs: {asset: 'h.price', benchmark: 'e.price'}},
    {id: 'idx', type: 'index', inputs: {components: ['h.price', 'e.price']}, config: {weights: [1, 1]}},
    {id: 'daily', type: 'resample', inputs: {series: 'h.price'}, config: {interval: 'day', method: 'last'}},
  ]));
  const pts = (s.node('h')!.outputs.price as unknown as {data: {points: [number, number | null][]}}).data.points;
  const eth = (s.node('e')!.outputs.price as unknown as {data: {points: [number, number | null][]}}).data.points;
  assert.equal(num(s, 'chg'), T.seriesPercentChange(pts));
  assert.equal(num(s, 'vol'), T.realizedVolatility(pts).value);
  assert.equal(num(s, 'dd', 'max'), T.maxDrawdown(pts).value);
  assert.equal(num(s, 'corr'), T.correlation(pts, eth).value);
  const sma = (s.node('sma')!.outputs.series as unknown as {data: {points: [number, number | null][]}}).data.points;
  assert.deepEqual(sma, T.movingAverage(pts, 24));
  assert.equal(num(s, 'rel', 'latest'), T.relativePerformance(pts, eth).at(-1)![1]);
  assert.equal((s.node('idx')!.outputs.series as unknown as {data: {points: unknown[][]}}).data.points[0]![1], 100);
  const daily = (s.node('daily')!.outputs.series as unknown as {data: {points: [number, number][]; interval: string}}).data;
  assert.equal(daily.interval, 'daily');
  assert.ok(daily.points.every(([t]) => t % DAY === 0));
  assert.equal(daily.points.at(-1)![1], pts.at(-1)![1]);
});

test('genuine OHLC candles flow only from the OHLC endpoint', async () => {
  const s = await runApp(app([{id: 'c', type: 'data.history', config: {asset: 'solana', days: 7, candles: true}}], []));
  const o = s.node('c')!.outputs.candles as unknown as {kind: string; data: {candles: {open: number}[]}};
  assert.equal(o.kind, 'ohlcv');
  assert.ok(o.data.candles.length > 0);
});

test('logic: three-valued AND/OR/NOT, thresholds, branches, fallback and conditional output', async () => {
  const s = await runApp(app([], [
    {id: 'n', type: 'formula', config: {expr: 'null'}},
    {id: 'cmp', type: 'compare', inputs: {a: {value: 2}, b: 'n'}, config: {op: '>'}},
    {id: 'and1', type: 'and', inputs: {inputs: [{value: true}, {value: false}]}},
    {id: 'and2', type: 'and', inputs: {inputs: [{value: true}, 'cmp']}},
    {id: 'or1', type: 'or', inputs: {inputs: [{value: true}, 'cmp']}},
    {id: 'not1', type: 'not', inputs: {input: 'and2'}},
    {id: 'th', type: 'threshold', inputs: {value: {value: 5}, threshold: {value: 5}}, config: {direction: 'above', inclusive: false}},
    {id: 'br', type: 'branch', inputs: {condition: 'or1', then: {value: 1}, else: {value: 2}}},
    {id: 'fb', type: 'coalesce', inputs: {value: 'n', fallback: {value: 7}}},
    {id: 'wh', type: 'when', inputs: {condition: 'th', value: {value: 3}}},
  ]));
  assert.equal(num(s, 'and1'), false);
  assert.equal(num(s, 'and2'), null);
  assert.equal(num(s, 'or1'), true);
  assert.equal(num(s, 'not1'), null);
  assert.equal(num(s, 'th'), false);
  assert.equal(num(s, 'br'), 1);
  assert.equal(num(s, 'fb'), 7);
  assert.equal(num(s, 'wh'), null);
  assert.equal(num(s, 'wh', 'active'), false);
  assert.equal(num(s, 'cmp'), null);
});

test('selectable assets and dataset selection follow state', async () => {
  const s = await runApp(app([{id: 'coins', type: 'data.collection', config: {source: 'curated'}}, {id: 'pools', type: 'data.pools', config: {source: 'curated'}}], [
    {id: 'pick', type: 'lookup', inputs: {rows: 'coins', key: '$asset'}, config: {keyField: 'id', field: 'price'}},
    {id: 'which', type: 'select_dataset', inputs: {selector: '$set', tables: ['coins', 'pools']}, config: {keys: 'coins,pools'}},
    {id: 'n', type: 'aggregate', inputs: {rows: 'which'}, config: {fn: 'sum', field: 'liquidity'}},
  ], {inputs: [
    {id: 'asset', label: 'Asset', kind: 'asset', initial: 'bitcoin', options: [{value: 'bitcoin', label: 'BTC'}, {value: 'solana', label: 'SOL'}]},
    {id: 'set', label: 'Set', kind: 'choice', initial: 'coins', options: [{value: 'coins', label: 'Coins'}, {value: 'pools', label: 'Pools'}]},
  ]}));
  const coins = rowsOf(s, 'coins');
  assert.equal(num(s, 'pick'), coins.find(r => r.id === 'bitcoin')!.price);
  s.set('asset', 'solana');
  assert.equal(num(s, 'pick'), coins.find(r => r.id === 'solana')!.price);
  assert.equal(num(s, 'pick', 'found'), true);
  const coinLiquidity = num(s, 'n');
  s.set('set', 'pools');
  assert.notEqual(num(s, 'n'), coinLiquidity);
  assert.deepEqual(s.lastPass().recomputed, ['which', 'n']);
});
