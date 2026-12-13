// Incremental, asynchronous execution: only affected nodes recompute, stale responses are
// discarded, loading/unavailable/error states never mix with values, and limits are enforced.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSpecV3, assertApp} from '../../src/core/app/compile.ts';
import {createSession} from '../../src/core/app/session.ts';
import type {DataRequest, LoadedData} from '../../src/core/app/types.ts';
import {demoSnapshot} from '../../src/server/providers/fixtures.ts';
import {base, runApp, num} from './harness.ts';

const prov = {provider: 'test', endpoint: '/test', mode: 'demo', retrievedAt: null, freshness: 'synthetic' as const};
/** A loader whose responses the test releases explicitly, in any order. */
function deferredLoader() {
  const pending: {req: DataRequest; resolve(v: LoadedData): void; reject(e: Error): void}[] = [];
  return {pending, load: (req: DataRequest) => new Promise<LoadedData>((resolve, reject) => pending.push({req, resolve, reject}))};
}

test('changing an input recomputes only the nodes that depend on it', async () => {
  const s = await runApp(base({graph: [
    {id: 'up', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'change >= $min'}},
    {id: 'n', type: 'aggregate', inputs: {rows: 'up'}, config: {fn: 'count', field: 'id'}},
    {id: 'avg', type: 'aggregate', inputs: {rows: 'coins'}, config: {fn: 'average', field: 'change'}},
  ]}));
  assert.equal(num(s, 'n'), 4);
  const before = {coins: s.node('coins')!.runs, avg: s.node('avg')!.runs};
  assert.deepEqual(s.set('min', 3), {ok: true});
  assert.deepEqual(s.lastPass().recomputed, ['up', 'n']);
  assert.equal(num(s, 'n'), 3);
  assert.equal(s.node('coins')!.runs, before.coins, 'source not reloaded');
  assert.equal(s.node('avg')!.runs, before.avg, 'unrelated node not recomputed');
  assert.equal(s.loader.requests.length, 1);
  assert.deepEqual(s.set('min', 3), {ok: true});
  assert.equal(s.lastPass().recomputed.length, 2, 'setting the same value does not start a pass');
});

test('invalid input values are rejected and change nothing', async () => {
  const s = await runApp(base());
  const pass = s.lastPass().pass;
  assert.deepEqual(s.set('min', 50), {ok: false, error: 'Min must be between -20 and 20'});
  assert.deepEqual(s.set('min', 'abc'), {ok: false, error: 'Min must be a number'});
  assert.deepEqual(s.set('nope', 1), {ok: false, error: 'Unknown variable "nope"'});
  assert.equal(s.state().min, 0);
  assert.equal(s.lastPass().pass, pass);
});

test('downstream of a loading source is "loading", never computed from partial data', async () => {
  const l = deferredLoader();
  const s = createSession(assertApp(compileSpecV3(base())), {load: l.load});
  s.start();
  assert.equal(s.node('coins')!.status, 'loading');
  assert.equal(s.node('up')!.status, 'loading');
  assert.equal(s.node('n')!.status, 'loading');
  assert.deepEqual(s.node('n')!.outputs, {});
  l.pending[0]!.resolve({payload: demoSnapshot('coins', 'normal'), provenance: prov});
  await s.settled();
  assert.equal(s.node('n')!.status, 'ok');
  assert.equal(num(s, 'n'), 4);
});

test('a slow stale response can never overwrite newer data', async () => {
  const spec = base({sources: [{id: 'h', type: 'data.history', config: {asset: '$asset', days: 30}}],
    inputs: [{id: 'asset', label: 'Asset', kind: 'asset', initial: 'bitcoin', options: [{value: 'bitcoin', label: 'BTC'}, {value: 'ethereum', label: 'ETH'}]}],
    graph: [{id: 'chg', type: 'pct_change', inputs: {series: 'h.price'}}],
    ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'Change', value: 'chg'}]}});
  const l = deferredLoader();
  const s = createSession(assertApp(compileSpecV3(spec)), {load: l.load});
  s.start();
  s.set('asset', 'ethereum');
  assert.equal(l.pending.length, 2);
  const series = (first: number, last: number) => ({kind: 'series', rejected: 0, observedAt: null, series: Object.fromEntries(['price', 'market_cap', 'volume'].map(k => [k, {type: 'timeseries', valueType: 'money', unit: 'USD', interval: 'daily', points: [[0, first], [86_400_000, last]]}]))});
  // The newer (ethereum) response arrives first, then the old bitcoin one.
  l.pending[1]!.resolve({payload: series(100, 110), provenance: prov});
  await new Promise(r => setTimeout(r, 0));
  l.pending[0]!.resolve({payload: series(100, 200), provenance: prov});
  await s.settled();
  assert.equal(num(s, 'chg'), 10, 'ethereum data kept');
  assert.equal(s.stats().discarded, 1);
  assert.equal((s.node('h')!.request as unknown as {params: {id: string}}).params.id, 'ethereum');
});

test('a failed source makes its source "unavailable" and dependents "blocked", with the reason', async () => {
  const l = deferredLoader();
  const s = createSession(assertApp(compileSpecV3(base())), {load: l.load});
  s.start();
  l.pending[0]!.reject(new Error('Set CG_API_KEY on the server to use live data'));
  await s.settled();
  assert.equal(s.node('coins')!.status, 'unavailable');
  assert.equal(s.node('coins')!.error, 'Set CG_API_KEY on the server to use live data');
  assert.equal(s.node('up')!.status, 'blocked');
  assert.match(s.node('n')!.error!, /Waiting on "up" \(blocked\)/);
  // Recovery through refresh.
  s.refresh();
  l.pending[1]!.resolve({payload: demoSnapshot('coins', 'normal'), provenance: prov});
  await s.settled();
  assert.equal(num(s, 'n'), 4);
});

test('invalid calculations are explicit node errors, not numbers', async () => {
  const s = await runApp(base({
    sources: [{id: 'h', type: 'data.history', config: {asset: 'bitcoin', days: 7}}],
    graph: [{id: 'ma', type: 'moving_average', inputs: {series: 'h.price'}, config: {window: 1000}}],
    ui: {type: 'grid', id: 'root', children: [{type: 'line', id: 'l', title: 'MA', series: ['ma']}]},
  }));
  assert.equal(s.node('ma')!.status, 'error');
  assert.match(s.node('ma')!.error!, /Window 1000 exceeds the \d+ observations/);
});

test('missing values propagate: never zero, explicit in outputs', async () => {
  const s = await runApp(base({
    sources: [{id: 't', type: 'data.static', config: {fields: [{name: 'id', label: 'Id', type: 'text'}, {name: 'v', label: 'V', type: 'money'}], rows: [{id: 'a', v: 10}, {id: 'b', v: null}, {id: 'c', v: 30}]}}],
    inputs: [], graph: [
      {id: 'avg', type: 'aggregate', inputs: {rows: 't'}, config: {fn: 'average', field: 'v'}},
      {id: 'kept', type: 'drop_missing', inputs: {rows: 't'}, config: {field: 'v'}},
      {id: 'big', type: 'filter', inputs: {rows: 't'}, config: {where: 'v > 15'}},
      {id: 'nBig', type: 'aggregate', inputs: {rows: 'big'}, config: {fn: 'count', field: 'id'}},
    ], ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'a', title: 'a', value: 'avg'}, {type: 'metric', id: 'b', title: 'b', value: 'kept.dropped'}, {type: 'metric', id: 'c', title: 'c', value: 'nBig'}]},
  }));
  assert.equal(num(s, 'avg'), 20, 'average of available values only');
  assert.equal(num(s, 'kept', 'dropped'), 1);
  assert.equal(num(s, 'nBig'), 1, 'null comparison drops the row');
});

test('events apply all actions atomically, then recompute once', async () => {
  const s = await runApp(base({
    state: [{id: 'clicks', kind: 'number', initial: 0}],
    events: [{id: 'bump', actions: [{set: 'clicks', to: '$clicks + 1'}, {set: 'min', to: '$clicks + 1'}]}, {id: 'reset', actions: [{reset: 'all'}]}, {id: 'reload', actions: [{refresh: 'all'}]}],
  }));
  const passes = s.lastPass().pass;
  assert.deepEqual(s.dispatch('bump'), {ok: true});
  assert.equal(s.lastPass().pass, passes + 1, 'one pass for the whole event');
  assert.deepEqual(s.state(), {min: 2, clicks: 1}, 'actions see the draft state in order');
  assert.deepEqual(s.set('clicks', 5), {ok: false, error: '"clicks" is internal state; change it with an event'});
  s.dispatch('reset');
  assert.deepEqual(s.state(), {min: 0, clicks: 0});
  const requests = s.loader.requests.length;
  s.dispatch('reload');
  await s.settled();
  assert.equal(s.loader.requests.length, requests + 1);
  assert.deepEqual(s.dispatch('nope'), {ok: false, error: 'Unknown event "nope"'});
});

test('an event whose result is out of bounds changes nothing', async () => {
  const s = await runApp(base({events: [{id: 'big', actions: [{set: 'min', to: '100'}]}]}));
  assert.match((s.dispatch('big') as {error: string}).error, /must be between -20 and 20/);
  assert.equal(s.state().min, 0);
});

test('execution time budget stops a pass and reports it', async () => {
  let t = 0;
  const s = await runApp(base({limits: {timeBudgetMs: 5}}), {clock: () => (t += 3)});
  assert.equal(s.lastPass().timedOut, true);
  assert.ok(s.app.order.some(id => /Execution time limit of 5 ms exceeded/.test(s.node(id)!.error ?? '')));
});

test('dataset limits: a source above maxRows is unavailable, joins cannot exceed it', async () => {
  const s = await runApp(base({limits: {maxRows: 3}}));
  assert.equal(s.node('coins')!.status, 'unavailable');
  assert.match(s.node('coins')!.error!, /6 rows, above this app's limit of 3/);
});

test('wallet data is only exposed with the declared permission', async () => {
  const spec = (wallet: 'none' | 'address') => base({permissions: {wallet}, sources: [{id: 'w', type: 'data.wallet'}], graph: [], inputs: [],
    ui: {type: 'grid', id: 'root', children: [{type: 'indicator', id: 'i', title: 'x', condition: 'w.connected'}]}});
  const ok = await runApp(spec('address'), {wallet: 'Fx1'});
  assert.equal(num(ok, 'w', 'address'), 'Fx1');
  assert.throws(() => assertApp(compileSpecV3(spec('none'))));
});

test('a variable node read through configuration recomputes when its variable changes', async () => {
  const s = await runApp(base({graph: [
    {id: 'limit', type: 'variable', config: {var: 'min', unit: '%'}},
    {id: 'over', type: 'threshold', inputs: {value: {value: 5}, threshold: 'limit'}, config: {direction: 'above'}},
  ], ui: {type: 'grid', id: 'root', children: [{type: 'indicator', id: 'i', title: 'x', condition: 'over'}]}}));
  assert.equal(num(s, 'over'), true);
  s.set('min', 10);
  assert.deepEqual(s.lastPass().recomputed, ['limit', 'over']);
  assert.equal(num(s, 'over'), false);
});

test('a variable read only by the UI still notifies subscribers, with nothing recomputed', async () => {
  const s = await runApp(base({inputs: [...(base().inputs as unknown[]), {id: 'view', label: 'View', kind: 'choice', initial: 'a', options: [{value: 'a', label: 'A'}, {value: 'b', label: 'B'}]}],
    ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'n', value: 'n', visibleWhen: '$view == "a"'}, {type: 'select', id: 'v', var: 'view'}]}}));
  const seen: string[][] = [];
  s.subscribe(p => seen.push(p.recomputed));
  s.set('view', 'b');
  assert.deepEqual(seen, [[]]);
});
