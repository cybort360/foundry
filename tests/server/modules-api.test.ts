// Module API: save, immutable versions, ownership, cycle rejection, dependency inspection, and
// apps that publish with pinned module versions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {startHarness, testWallet, json} from '../helpers.ts';
import {turnoverModule} from '../app/modules.test.ts';

const appUsing = (id: string, version: number) => ({
  type: 'foundry', version: 3, title: 'Liquid Solana pools', description: 'Uses a module', author: 'A', theme: 'mint',
  sources: [{id: 'pools', type: 'data.pools', config: {source: 'curated'}}],
  inputs: [{id: 'minLiq', label: 'Minimum liquidity', kind: 'number', initial: 150000, min: 0, max: 1000000, step: 10000}],
  graph: [{id: 'screen', type: 'module', inputs: {rows: 'pools', min: '$minLiq'}, config: {module: id, version}}],
  ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'Liquid pools', value: 'screen.count'}, {type: 'slider', id: 's', var: 'minLiq'}]},
});
const wrapper = (id: string) => ({format: 'foundry-module', formatVersion: 1, kind: 'transform', title: 'Wrapper', ports: [{name: 'x', label: 'x', kind: 'number'}],
  graph: [{id: 'm', type: 'module', inputs: {x: 'in.x'}, config: {module: id, version: 1}}], outputs: [{name: 'v', label: 'v', from: 'm'}]});

test('modules: versioned saves, ownership, validation and dependency inspection', async () => {
  const h = await startHarness();
  try {
    const alice = await h.signIn(testWallet()), bob = await h.signIn(testWallet()), anon = h.client();
    assert.equal((await anon('/api/modules', json({definition: turnoverModule}))).status, 401);
    const created = await alice('/api/modules', json({definition: turnoverModule}));
    assert.equal(created.status, 201);
    const m = await created.json();
    assert.deepEqual([m.version, m.kind, m.ports.map((p: {name: string}) => p.name)], [1, 'transform', ['rows', 'min']]);
    // Identical content does not create a version; a change does.
    assert.equal((await (await alice('/api/modules', json({id: m.id, definition: turnoverModule}))).json()).version, 1);
    const v2 = await alice('/api/modules', json({id: m.id, definition: {...turnoverModule, description: 'Now documented'}}));
    assert.deepEqual([v2.status, (await v2.json()).version], [201, 2]);
    assert.equal((await bob('/api/modules', json({id: m.id, definition: turnoverModule}))).status, 404);
    assert.equal((await alice('/api/modules', json({id: m.id, definition: {...turnoverModule, kind: 'fragment', ui: {type: 'grid', id: 'r'}}}))).status, 400);
    // Semantic errors are rejected with the module's own paths.
    const broken = await alice('/api/modules', json({definition: {...turnoverModule, graph: [{id: 'liquid', type: 'filter_compare', inputs: {rows: 'in.rows', threshold: 'in.min'}, config: {field: 'nope'}}], outputs: [{name: 'rows', label: 'r', from: 'liquid'}]}}));
    assert.equal(broken.status, 400);
    assert.match((await broken.json()).error, /graph.0.config.field/);
    // Versions are listed and pinned versions stay readable.
    assert.deepEqual((await (await anon(`/api/modules/${m.id}`)).json()).map((x: {version: number}) => x.version), [1, 2]);
    assert.equal((await (await anon(`/api/modules/${m.id}/1`)).json()).description, '');
    assert.equal((await anon(`/api/modules/${m.id}/9`)).status, 404);
    // A module using another: dependency inspection reports the pinned and latest versions.
    const w = await (await alice('/api/modules', json({definition: {...wrapper(m.id), ports: turnoverModule.ports, graph: [{id: 'inner', type: 'module', inputs: {rows: 'in.rows', min: 'in.min'}, config: {module: m.id, version: 1}}], outputs: [{name: 'n', label: 'n', from: 'inner.count'}]}}))).json();
    assert.deepEqual(await (await anon(`/api/modules/${w.id}/1/dependencies`)).json(), [{id: m.id, version: 1, title: 'Liquid pools by turnover', kind: 'transform', depth: 1, latest: 2}]);
    // Unknown versions are rejected; listing filters by kind and owner.
    assert.equal((await alice('/api/modules', json({definition: wrapper('00000000-0000-4000-8000-000000000000')}))).status, 400);
    assert.equal((await (await anon('/api/modules?kind=transform')).json()).length, 2);
    assert.equal((await (await bob('/api/modules?mine=1')).json()).length, 0);
  } finally { await h.close(); }
});

test('modules: a module cannot reference itself (no recursion through versions)', async () => {
  const h = await startHarness();
  try {
    const alice = await h.signIn(testWallet());
    const leaf = await (await alice('/api/modules', json({definition: {format: 'foundry-module', formatVersion: 1, kind: 'transform', title: 'Leaf', ports: [{name: 'x', label: 'x', kind: 'number'}], graph: [{id: 'f', type: 'formula', config: {expr: '1'}}], outputs: [{name: 'v', label: 'v', from: 'f'}]}}))).json();
    const res = await alice('/api/modules', json({id: leaf.id, definition: wrapper(leaf.id)}));
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /Module cycle/);
  } finally { await h.close(); }
});

test('publishing resolves pinned module versions; validation reports missing ones', async () => {
  const h = await startHarness();
  try {
    const alice = await h.signIn(testWallet());
    const m = await (await alice('/api/modules', json({definition: turnoverModule}))).json();
    const v = await (await alice('/api/validate', json({spec: appUsing(m.id, 1)}))).json();
    assert.equal(v.ok, true, JSON.stringify(v.diagnostics));
    assert.ok(v.order.includes('screen__liquid'));
    const missing = await (await alice('/api/validate', json({spec: appUsing(m.id, 4)}))).json();
    assert.equal(missing.ok, false);
    assert.match(missing.diagnostics[0].message, /does not exist/);
    const pub = await alice('/api/publications', json({spec: appUsing(m.id, 1)}));
    assert.equal(pub.status, 201);
    assert.equal((await alice('/api/publications', json({spec: appUsing(m.id, 4)}))).status, 400);
  } finally { await h.close(); }
});
