import test from 'node:test';
import assert from 'node:assert/strict';
import {compile, execute, runSpec, renderViewsHtml, resolveInputs, graphApps, validateSpec, fromSnapshot, SdkError, calc, type SpecV2} from '../../src/core/index.ts';
import {demoSnapshot} from '../../src/server/providers/fixtures.ts';

const pools = demoSnapshot('pools', 'normal');
const coins = demoSnapshot('coins', 'normal');

test('Liquidity Radar: inputs drive filters, derived fields, sorting and conditional views', () => {
  const spec = graphApps[0]!;
  const {result} = runSpec(spec, {pools});
  const expected = pools.rows.filter(r => (r.liquidity ?? -1) >= 100000);
  assert.equal(result.primary!.matched, expected.length);
  const table = result.views.find(v => v.kind === 'table')!;
  assert.equal(table.kind, 'table');
  if (table.kind === 'table') {
    const turnovers = table.rows.map(r => r.turnover as number);
    assert.deepEqual(turnovers, [...turnovers].sort((a, b) => b - a), 'sorted by turnover, descending');
    assert.deepEqual(table.columns.map(c => c.field), ['name', 'liquidity', 'volume', 'turnover', 'change']);
  }
  assert.equal(result.views.some(v => v.id === 'none'), false, 'empty-state hidden while pools qualify');
  const empty = runSpec(spec, {pools}, {minLiquidity: 9_999_999}).result;
  assert.equal(empty.primary!.matched, 0);
  assert.equal(empty.views.some(v => v.id === 'none'), true, 'conditional view shown when nothing qualifies');
  assert.equal((empty.views.find(v => v.id === 'turnover') as {value: unknown}).value, null, 'median of nothing is unavailable, not zero');
});

test('inputs are coerced and out-of-range values fall back to defaults', () => {
  const defs = graphApps[0]!.inputs;
  assert.deepEqual(resolveInputs(defs, {minLiquidity: '250000'}), {minLiquidity: 250000});
  assert.deepEqual(resolveInputs(defs, {minLiquidity: -5}), {minLiquidity: 100000});
  assert.deepEqual(resolveInputs(defs, {minLiquidity: 'abc', __proto__: 1}), {minLiquidity: 100000});
});

test('multiple sources, union, limit, scalar formulas and scatter', () => {
  const spec = validateSpec({
    type: 'foundry', version: 2, title: 'Mixed', description: 'D', author: 'A', theme: 'blue',
    nodes: [
      {id: 'c', op: 'source', source: 'coins'}, {id: 'p', op: 'source', source: 'pools'},
      {id: 'all', op: 'union', inputs: ['c', 'p']},
      {id: 'byVol', op: 'sort', input: 'all', by: 'volume', dir: 'desc'},
      {id: 'top3', op: 'limit', input: 'byVol', count: 3},
      {id: 'n', op: 'aggregate', input: 'all', fn: 'count', field: 'id'},
      {id: 'share', op: 'scalar', expr: 'round(3 / @n * 100, 1)', unit: '%'},
    ],
    views: [{id: 'top', kind: 'table', title: 'Top', node: 'top3', columns: ['name', 'volume']}, {id: 's', kind: 'metric', title: 'Share', node: 'share'}, {id: 'sc', kind: 'scatter', title: 'Vol vs change', node: 'all', x: 'volume', y: 'change'}],
  }) as SpecV2;
  const {result} = runSpec(spec, {coins, pools});
  assert.equal(result.nodes.all!.kind === 'table' && result.nodes.all!.rows, coins.rows.length + pools.rows.length);
  const top = result.views[0]!;
  assert.ok(top.kind === 'table' && top.rows.length === 3 && top.rows[0]!.id === 'bitcoin');
  assert.equal((result.views[1] as {value: number}).value, 25);
  const scatter = result.views[2]!;
  assert.ok(scatter.kind === 'scatter' && scatter.points.length === 12 && scatter.omitted === 0);
  assert.equal(result.sources.length, 2);
  assert.equal(result.provider, 'Synthetic fixture — not CoinGecko');
  const html = renderViewsHtml(result);
  assert.match(html, /<svg viewBox="0 0 560 260" role="img"/);
  assert.doesNotMatch(html, /<script/i);
});

test('sorting is stable and keeps unavailable values last in both directions', () => {
  const rows = [{id: 'a', name: 'a', price: null}, {id: 'b', name: 'b', price: 2}, {id: 'c', name: 'c', price: 1}, {id: 'd', name: 'd', price: 2}] as never[];
  const snap = {...coins, rows};
  for (const dir of ['asc', 'desc'] as const) {
    const spec = validateSpec({type: 'foundry', version: 2, title: 'T', description: 'D', author: 'A', theme: 'mint', nodes: [{id: 's', op: 'source', source: 'coins'}, {id: 'o', op: 'sort', input: 's', by: 'price', dir}], views: [{id: 'v', kind: 'table', title: 't', node: 'o'}]});
    const t = runSpec(spec, snap).result.views[0]!;
    assert.deepEqual(t.kind === 'table' && t.rows.map(r => r.id), dir === 'asc' ? ['c', 'b', 'd', 'a'] : ['b', 'd', 'c', 'a']);
  }
});

test('rendering escapes every market-provided string', () => {
  const evil = {...coins, provider: '<img src=x onerror=alert(1)>', rows: [{...coins.rows[0]!, name: '<script>alert(1)</script>'}]};
  const html = runSpec(graphApps[0]!.nodes.length ? validateSpec({type: 'foundry', version: 2, title: 'T', description: 'D', author: 'A', theme: 'mint', nodes: [{id: 's', op: 'source', source: 'coins'}], views: [{id: 't', kind: 'table', title: '<b>x</b>', node: 's'}, {id: 'c', kind: 'chart', title: 'c', node: 's', field: 'change'}, {id: 'sc', kind: 'scatter', title: 's', node: 's', x: 'price', y: 'change'}]}) : null, evil);
  const out = renderViewsHtml(html.result);
  assert.doesNotMatch(out, /<script|<img|<b>x/);
  assert.match(out, /&lt;script&gt;/);
});

test('execution refuses invalid plans and missing sources', () => {
  const bad = compile({...graphApps[0]!, nodes: [...graphApps[0]!.nodes, {id: 'oops', op: 'filter', input: 'nowhere', where: 'true'}]});
  assert.throws(() => execute(bad, {pools}), /Unknown input node/);
  assert.throws(() => execute(compile(graphApps[0]!), {coins}), /not loaded/);
});

test('Market Object SDK matches the runtime and preserves provenance', () => {
  const set = fromSnapshot(pools).where('liquidity >= $min', {min: 100000}).derive('turnover', 'round(ratio(volume, liquidity), 2)').sortBy('turnover', 'desc');
  const {result} = runSpec(graphApps[0]!, {pools});
  const table = result.views.find(v => v.kind === 'table');
  assert.ok(table?.kind === 'table');
  assert.deepEqual(set.toArray().map(o => o.id), table.rows.map(r => r.id));
  assert.equal(set.aggregate('median', 'turnover'), (result.views.find(v => v.id === 'turnover') as {value: number}).value);
  const first = set.toArray()[0]!;
  assert.equal(first.kind, 'pool');
  assert.equal(first.provenance.mode, 'demo');
  assert.equal(first.get('marketCap'), null);
  assert.equal(first.get('nonexistent'), null);
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.fields));
  assert.equal(set.take(2).size, 2);
  assert.equal(fromSnapshot(coins).aggregate('sum', 'volume'), calc(coins.rows, 'volume', 'sum'));
  assert.throws(() => fromSnapshot(coins).where('price + 1'), SdkError);
  assert.throws(() => fromSnapshot(coins).where('unknownField > 1'), /Unknown field/);
  assert.throws(() => fromSnapshot(coins).derive('price', '1'), /already exists/);
});
