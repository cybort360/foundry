// Acceptance: a creator defines a data source, connects a financial transformation, adds a
// user-controlled threshold, renders a filtered chart and changes the threshold during execution.
// The chart and calculated metrics must update correctly without editing source code.
//
// Everything here is data: the app is a JSON specification sent to the real HTTP API, validated,
// published, read back and executed with data loaded over HTTP from the market gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import {startHarness, json} from '../helpers.ts';
import {createLoader} from '../../src/core/app/loader.ts';
import {compileStored, createSession, renderApp, type StoredSpec} from '../../src/core/app/index.ts';
import {demoSnapshot} from '../../src/server/providers/fixtures.ts';

const creatorSpec = {
  type: 'foundry', version: 3, title: 'Turnover screen', description: 'Pools whose 24h turnover clears my threshold.', author: 'Ada', theme: 'violet',
  // 1. A data source.
  sources: [{id: 'pools', type: 'data.pools', config: {source: 'curated'}}],
  // 3. A user-controlled threshold.
  inputs: [{id: 'minTurnover', label: 'Minimum turnover (× liquidity)', kind: 'number', initial: 1, min: 0, max: 20, step: 0.5}],
  graph: [
    // 2. A financial transformation: 24h volume ÷ liquidity per pool.
    {id: 'turnover', type: 'liquidity_ratio', inputs: {rows: 'pools'}, config: {numerator: 'volume', denominator: 'liquidity', as: 'turnover'}},
    {id: 'hot', type: 'filter', inputs: {rows: 'turnover'}, config: {where: 'turnover >= $minTurnover'}},
    {id: 'ranked', type: 'sort', inputs: {rows: 'hot'}, config: {by: 'turnover', dir: 'desc'}},
    {id: 'count', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'count', field: 'id'}},
    {id: 'median', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'median', field: 'turnover'}},
    {id: 'liquidity', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'sum', field: 'liquidity'}},
  ],
  // 4. A filtered chart, metrics and the control.
  ui: {type: 'grid', id: 'root', children: [
    {type: 'slider', id: 'threshold', var: 'minTurnover', span: 'full'},
    {type: 'metric', id: 'pools', title: 'Pools above threshold', value: 'count'},
    {type: 'metric', id: 'medianCard', title: 'Median turnover', value: 'median'},
    {type: 'metric', id: 'liqCard', title: 'Liquidity covered', value: 'liquidity'},
    {type: 'bar', id: 'chart', title: 'Turnover by pool', rows: 'ranked', value: 'turnover', label: 'name'},
  ]},
};

/** Independent expectation from the raw fixture rows. */
function expected(threshold: number) {
  const rows = demoSnapshot('pools', 'normal').rows
    .map(r => ({name: r.name, liquidity: r.liquidity as number | null, turnover: typeof r.volume === 'number' && typeof r.liquidity === 'number' && r.liquidity > 0 ? r.volume / r.liquidity : null}))
    .filter(r => r.turnover !== null && r.turnover >= threshold)
    .sort((a, b) => b.turnover! - a.turnover!);
  const t = rows.map(r => r.turnover!).sort((a, b) => a - b), mid = Math.floor(t.length / 2);
  return {names: rows.map(r => r.name), count: rows.length, median: t.length ? (t.length % 2 ? t[mid]! : (t[mid - 1]! + t[mid]!) / 2) : null, liquidity: rows.length ? rows.reduce((a, r) => a + (r.liquidity ?? 0), 0) : null}; // sum of no values is unavailable (v0.2 semantics)
}

test('acceptance: data source → financial transformation → threshold → filtered chart, threshold changed live', async () => {
  const h = await startHarness();
  try {
    const c = h.client();
    // Validate and publish through the real API (the same checks the studio uses).
    const v = await (await c('/api/validate', json({spec: creatorSpec}))).json();
    assert.equal(v.ok, true, JSON.stringify(v.diagnostics));
    assert.equal(v.version, 3);
    assert.deepEqual(v.order, ['pools', 'turnover', 'hot', 'ranked', 'count', 'median', 'liquidity']);
    assert.deepEqual(v.nodes.turnover.outputs.rows.fields.at(-1), {name: 'turnover', type: 'ratio', unit: '×'});
    const published = await (await c('/api/publications', json({spec: creatorSpec}))).json();
    assert.equal(published.specVersion, 3);
    const stored = (await (await c(`/api/publications/${published.id}`)).json()).spec as StoredSpec;

    // Run the stored app with data fetched over HTTP from the market gateway.
    const load = createLoader({
      market: async (source, mode, scenario) => (await c(`/api/market?${new URLSearchParams({source, mode, scenario})}`)).json(),
      dataset: async (id, mode, params) => (await c(`/api/market/datasets/${id}?${new URLSearchParams({mode, ...params})}`)).json(),
      resolve: async (definition, mode) => (await c('/api/market/objects/resolve', json({definition, mode}))).json(),
      liveMode: () => 'live',
    }, () => ({mode: 'demo', scenario: 'normal'}));
    const s = createSession(compileStored(stored), {load});
    s.start();
    await s.settled();

    const check = (threshold: number) => {
      const e = expected(threshold);
      const val = (id: string) => (s.node(id)!.outputs.value as unknown as {value: number | null}).value;
      assert.equal(val('count'), e.count, `count at ${threshold}`);
      assert.equal(val('median'), e.median, `median at ${threshold}`);
      assert.equal(val('liquidity'), e.liquidity, `liquidity at ${threshold}`);
      const html = renderApp(s);
      const bars = [...html.matchAll(/<div class="chartrow"><span>([^<]+)<\/span>/g)].map(m => m[1]);
      assert.deepEqual(bars, e.names, `chart rows at ${threshold}`);
      return e;
    };
    const atOne = check(1);
    assert.ok(atOne.count > 0);

    // Change the threshold during execution: only the downstream nodes recompute, no data reload.
    const requests = s.stats().pass;
    for (const threshold of [5, 10, 0, 20]) {
      assert.deepEqual(s.set('minTurnover', threshold), {ok: true});
      assert.deepEqual(s.lastPass().recomputed, ['hot', 'ranked', 'count', 'median', 'liquidity']);
      check(threshold);
    }
    assert.equal(s.node('pools')!.runs, 1, 'the data source loaded once');
    assert.ok(s.stats().pass > requests);
    assert.equal(expected(20).count, 0);
    assert.match(renderApp(s), /No matching rows/);
  } finally { await h.close(); }
});

test('an invalid application cannot be published', async () => {
  const h = await startHarness();
  try {
    const c = h.client();
    const bad = structuredClone(creatorSpec) as typeof creatorSpec;
    (bad.graph[1]!.config as {where: string}).where = 'turnovr >= $minTurnover';
    const res = await c('/api/publications', json({spec: bad}));
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'validation_failed');
    assert.match(body.error, /graph.1.config.where: Unknown field "turnovr"/);
    const cyc = structuredClone(creatorSpec) as typeof creatorSpec;
    (cyc.graph[0]!.inputs as {rows: string}).rows = 'ranked';
    assert.match((await (await c('/api/publications', json({spec: cyc}))).json()).error, /dependency cycle/);
    const v = await (await c('/api/validate', json({spec: bad}))).json();
    assert.equal(v.ok, false);
    assert.ok(v.diagnostics.some((d: {path: string}) => d.path === 'graph.1.config.where'));
  } finally { await h.close(); }
});
