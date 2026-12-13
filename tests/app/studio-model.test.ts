// Studio model operations: the editing primitives behind the logic and design canvases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileApp} from '../../src/core/app/compile.ts';
import {parseSpecV3} from '../../src/core/app/spec.ts';
import {createSession} from '../../src/core/app/session.ts';
import {renderApp} from '../../src/core/app/render.ts';
import * as M from '../../web/studio/model.ts';
import {fixtureLoader, num} from './harness.ts';

const compile = (s: M.Spec) => compileApp(parseSpecV3(s));

test('the acceptance workflow, as model operations, produces a running app', async () => {
  const spec = M.blankSpec('Creator');
  assert.equal(compile(spec).diagnostics.filter(d => d.severity === 'error').length, 0, 'a blank app compiles');
  const pools = M.addNode(spec, compile(spec), 'data.pools', {config: {source: 'curated'}});
  const filter = M.addNode(spec, compile(spec), 'filter_compare');
  let app = compile(spec);
  assert.deepEqual(spec.graph[0]!.inputs, {rows: pools, threshold: {value: 0}});
  M.setPath(spec, 'graph.0.config.field', 'liquidity');
  const count = M.addNode(spec, compile(spec), 'aggregate', {config: {fn: 'count', field: 'id'}});
  const slider = M.addComponent(spec, compile(spec), 'slider');
  const v = spec.inputs[0]!;
  assert.equal(M.findComponent(spec, slider)!.c.var, v.id, 'a slider gets its own variable');
  assert.ok(M.controllablePorts(spec, ['number']).some(p => p.node === filter && p.port === 'threshold'));
  assert.deepEqual(M.connectControl(spec, compile(spec), slider, {node: filter, port: 'threshold'}), {ok: true});
  assert.equal(spec.graph[0]!.inputs.threshold, `$${v.id}`);
  Object.assign(v, {min: 0, max: 1000000, step: 10000, initial: 150000});
  M.addComponent(spec, compile(spec), 'metric');
  M.addComponent(spec, compile(spec), 'bar');
  M.addComponent(spec, compile(spec), 'table');
  app = compile(spec);
  assert.deepEqual(app.diagnostics.filter(d => d.severity === 'error'), []);
  const table = [...app.components.values()].find(c => c.type.type === 'table')!;
  assert.deepEqual(table.slots.rows, {kind: 'node', node: filter, port: 'rows'}, 'tables bind to the latest table output');
  const s = createSession(app, {load: fixtureLoader().load}); s.start(); await s.settled();
  assert.equal(num(s, count), 4);
  s.set(v.id, 300000);
  assert.equal(num(s, count), 2);
  assert.equal((renderApp(s).match(/<tr>/g) ?? []).length, 3, 'header + 2 rows');
});

test('connections are type-checked and cannot form cycles', () => {
  const spec = M.blankSpec('C');
  const pools = M.addNode(spec, null, 'data.pools', {config: {source: 'curated'}});
  const f = M.addNode(spec, compile(spec), 'filter_compare', {config: {field: 'liquidity'}});
  const n = M.addNode(spec, compile(spec), 'aggregate', {config: {fn: 'count', field: 'id'}});
  const app = compile(spec);
  assert.deepEqual(M.connect(spec, app, n, {node: f, port: 'rows'}), {ok: false, reason: 'That connection would create a cycle'});
  assert.equal(M.connect(spec, app, f, {node: f, port: 'rows'}).ok, false, 'no self loops');
  assert.match((M.connect(spec, app, pools, {node: f, port: 'threshold'}) as {reason: string}).reason, /accepts number, not table/);
  assert.deepEqual(M.connect(spec, app, n, {node: f, port: 'threshold'}).ok, false, 'count depends on the filter');
  M.disconnect(spec, {node: f, port: 'rows'});
  assert.equal(spec.graph[0]!.inputs.rows, undefined);
  assert.ok(M.connect(spec, app, pools, {node: f, port: 'rows'}).ok);
});

test('removing, duplicating, grouping and renaming keep the spec consistent', () => {
  const spec = M.blankSpec('C');
  const pools = M.addNode(spec, null, 'data.pools', {config: {source: 'curated'}, at: {x: 10, y: 20}});
  const f = M.addNode(spec, compile(spec), 'filter_compare', {config: {field: 'liquidity'}});
  const sl = M.addComponent(spec, compile(spec), 'slider');
  M.connectControl(spec, compile(spec), sl, {node: f, port: 'threshold'});
  const tbl = M.addComponent(spec, compile(spec), 'table');
  const [copy] = M.duplicateNodes(spec, [pools, f]);
  assert.equal(spec.sources.length, 2);
  assert.equal(spec.graph[1]!.inputs.rows, copy, 'the copied filter reads the copied source');
  assert.deepEqual(spec.canvas!.nodes[copy!], {x: 50, y: 60});
  assert.ok(M.group(spec, [pools, f], 'Screen'));
  M.renameEverywhere(spec, f, 'screen', false);
  assert.equal(M.findComponent(spec, tbl)!.c.rows, 'screen');
  assert.deepEqual(spec.canvas!.groups[0]!.nodes, [pools, 'screen']);
  M.removeItems(spec, ['screen', spec.inputs[0]!.id]);
  assert.equal(M.findComponent(spec, tbl)!.c.rows, undefined, 'bindings to removed nodes are cleared');
  assert.equal(M.findComponent(spec, sl)!.c.var, undefined);
  assert.deepEqual(spec.canvas!.groups[0]!.nodes, [pools]);
  M.ungroup(spec, [pools]);
  assert.equal(spec.canvas!.groups.length, 0);
});

test('component hierarchy moves never place a container inside itself', () => {
  const spec = M.blankSpec('C');
  const sec = M.addComponent(spec, null, 'section');
  const a = M.addComponent(spec, null, 'text'), b = M.addComponent(spec, null, 'text');
  assert.ok(M.nudgeComponent(spec, b, 'up'));
  assert.deepEqual(((spec.ui as M.Obj).children as M.Obj[]).map(c => c.id), [sec, b, a]);
  assert.ok(M.nudgeComponent(spec, b, 'in'));
  assert.equal(M.findComponent(spec, b)!.parent!.id, sec);
  assert.equal(M.moveComponent(spec, sec, sec, 0), false);
  assert.ok(M.nudgeComponent(spec, b, 'out'));
  assert.equal(M.findComponent(spec, b)!.parent!.id, 'root');
  const d = M.duplicateComponent(spec, sec)!;
  assert.notEqual(d, sec);
  assert.ok(M.removeComponent(spec, d));
  assert.equal(compile(spec).diagnostics.filter(x => x.severity === 'error').length, 0);
});

test('import and export carry configuration only', () => {
  const spec = M.blankSpec('C');
  M.addNode(spec, null, 'data.pools', {config: {source: 'curated'}});
  const env = M.exportEnvelope(spec);
  assert.equal(env.format, 'foundry-app');
  assert.deepEqual(Object.keys(env.spec.sources[0]!), ['id', 'type', 'inputs', 'config']);
  assert.deepEqual(M.parseImport(JSON.parse(JSON.stringify(env))).sources, spec.sources);
  assert.throws(() => M.parseImport({format: 'foundry-module'}), /module file/);
  assert.throws(() => M.parseImport({format: 'foundry-app', formatVersion: 1, spec: {version: 3}}));
});
