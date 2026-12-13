// Reusable modules: validation, typed ports, expansion into ordinary nodes, pinned versions,
// cycle and depth rejection, diagnostics mapped back to the module node, and execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileWithModules} from '../../src/core/app/compile.ts';
import {parseModule, resolveModules, ModuleError, type ModuleDefinitionInput} from '../../src/core/app/modules.ts';
import {parseSpecV3} from '../../src/core/app/spec.ts';
import {createSession} from '../../src/core/app/session.ts';
import {renderApp} from '../../src/core/app/render.ts';
import {fixtureLoader, num} from './harness.ts';

const POOL_FIELDS = [{name: 'id', label: 'Id', type: 'text'}, {name: 'name', label: 'Name', type: 'text'}, {name: 'liquidity', label: 'Liquidity', type: 'money'}, {name: 'volume', label: 'Volume', type: 'money'}];
export const turnoverModule: ModuleDefinitionInput = {
  format: 'foundry-module', formatVersion: 1, kind: 'transform', title: 'Liquid pools by turnover',
  ports: [{name: 'rows', label: 'Pools', kind: 'table', fields: POOL_FIELDS}, {name: 'min', label: 'Minimum liquidity', kind: 'number'}],
  graph: [
    {id: 'liquid', type: 'filter_compare', inputs: {rows: 'in.rows', threshold: 'in.min'}, config: {field: 'liquidity', op: '>='}},
    {id: 'turn', type: 'liquidity_ratio', inputs: {rows: 'liquid'}, config: {numerator: 'volume', denominator: 'liquidity', as: 'turnover'}},
    {id: 'count', type: 'aggregate', inputs: {rows: 'turn'}, config: {fn: 'count', field: 'id'}},
  ],
  outputs: [{name: 'rows', label: 'Liquid pools', from: 'turn'}, {name: 'count', label: 'Count', from: 'count'}],
};
const ID = 'mod-turnover';
const modules = (...defs: [string, number, ModuleDefinitionInput][]) => new Map(defs.map(([id, v, d]) => [`${id}@${v}`, parseModule(d)]));
const app = (extra: Record<string, unknown> = {}) => parseSpecV3({
  type: 'foundry', version: 3, title: 'T', description: 'D', author: 'A', theme: 'mint',
  sources: [{id: 'pools', type: 'data.pools', config: {source: 'curated'}}],
  inputs: [{id: 'minLiq', label: 'Minimum liquidity', kind: 'number', initial: 150000, min: 0, max: 1000000, step: 10000}],
  graph: [
    {id: 'screen', type: 'module', inputs: {rows: 'pools', min: '$minLiq'}, config: {module: ID, version: 1}},
    {id: 'top', type: 'sort', inputs: {rows: 'screen'}, config: {by: 'turnover'}},
  ],
  ui: {type: 'grid', id: 'root', children: [
    {type: 'metric', id: 'm', title: 'Liquid pools', value: 'screen.count'},
    {type: 'table', id: 't', title: 'Top', rows: 'top'},
    {type: 'slider', id: 's', var: 'minLiq'},
  ]},
  ...extra,
});

test('module definitions are validated', () => {
  assert.throws(() => parseModule({...turnoverModule, outputs: []}), /Declare at least one output/);
  assert.throws(() => parseModule({...turnoverModule, ports: [{name: 'rows', label: 'x', kind: 'table'}]}), /Table inputs must declare the fields/);
  assert.throws(() => parseModule({...turnoverModule, outputs: [{name: 'x', label: 'x', from: 'ghost'}]}), /Unknown node "ghost"/);
  assert.throws(() => parseModule({...turnoverModule, format: 'other'}), /Not a FOUNDRY module/);
  assert.throws(() => parseModule({format: 'foundry-module', formatVersion: 1, kind: 'layout', title: 'L', graph: [{id: 'x', type: 'formula', config: {expr: '1'}}], ui: {type: 'grid', id: 'r'}}), /Layout modules hold components only/);
});

test('a module node expands into ordinary nodes and runs like hand-written ones', async () => {
  const compiled = compileWithModules(app(), modules([ID, 1, turnoverModule]));
  assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), []);
  assert.ok(compiled.nodes.has('screen__liquid') && compiled.nodes.has('screen__in_rows'));
  assert.deepEqual(compiled.modules!.get('screen')!.outputs.get('count'), 'screen__count');
  const s = createSession(compiled, {load: fixtureLoader().load});
  s.start(); await s.settled();
  // Curated pools with liquidity ≥ 150 000: SOL/USDC 200 299, JUP/USDC 449 709, DEMO/SOL 800 522, ORBIT/SOL 233 070.
  assert.equal(num(s, 'screen__count'), 4);
  assert.match(renderApp(s), /<div class="metric">4<\/div>/);
  s.set('minLiq', 300000);
  assert.equal(num(s, 'screen__count'), 2);
  assert.ok(s.lastPass().recomputed.includes('screen__liquid'));
  assert.ok(!s.lastPass().recomputed.includes('pools'));
});

test('ports are typed: missing fields and wrong kinds are reported on the module node', () => {
  const coins = app({sources: [{id: 'pools', type: 'data.static', config: {fields: [{name: 'id', label: 'Id', type: 'text'}, {name: 'name', label: 'Name', type: 'text'}, {name: 'volume', label: 'Volume', type: 'money'}], rows: [{id: 'a', name: 'A', volume: 1}]}}]});
  const d = compileWithModules(coins, modules([ID, 1, turnoverModule])).diagnostics.filter(x => x.severity === 'error');
  assert.ok(d.some(x => x.path === 'graph.0.inputs.rows' && /needs field "liquidity"/.test(x.message)), JSON.stringify(d));
  const wrong = app({graph: [{id: 'screen', type: 'module', inputs: {rows: 'pools', min: {value: 'x'}}, config: {module: ID, version: 1}}], ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'n', value: 'screen.count'}]}});
  assert.ok(compileWithModules(wrong, modules([ID, 1, turnoverModule])).diagnostics.some(x => x.path === 'graph.0.inputs.min' && /needs number/.test(x.message)));
  const missing = app({graph: [{id: 'screen', type: 'module', inputs: {rows: 'pools'}, config: {module: ID, version: 1}}], ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'n', value: 'screen.count'}]}});
  assert.ok(compileWithModules(missing, modules([ID, 1, turnoverModule])).diagnostics.some(x => x.path === 'graph.0.inputs.min' && /Connect module input/.test(x.message)));
});

test('errors inside a module map back to the module node; unloaded versions are explicit', () => {
  const broken = {...turnoverModule, graph: [...turnoverModule.graph!.slice(0, 2), {id: 'count', type: 'aggregate', inputs: {rows: 'turn'}, config: {fn: 'sum', field: 'nme'}}]};
  const d = compileWithModules(app(), modules([ID, 1, broken])).diagnostics.filter(x => x.severity === 'error');
  assert.ok(d.some(x => x.path === 'graph.0' && /In module "Liquid pools by turnover" \(mod-turnover@1\) at graph.2.config.field: Unknown field "nme"/.test(x.message) && x.node === 'screen'), JSON.stringify(d));
  assert.match(compileWithModules(app(), new Map()).diagnostics[0]!.message, /Module mod-turnover@1 is not available/);
  // The node after the module keeps its own path.
  const typo = app({graph: [app().graph[0]!, {id: 'top', type: 'sort', inputs: {rows: 'screen'}, config: {by: 'turnovr'}}]});
  assert.ok(compileWithModules(typo, modules([ID, 1, turnoverModule])).diagnostics.some(x => x.path === 'graph.1.config.by'));
});

test('modules cannot read application variables', () => {
  const sneaky = {...turnoverModule, graph: [{id: 'liquid', type: 'filter', inputs: {rows: 'in.rows'}, config: {where: 'liquidity >= $minLiq'}}, ...turnoverModule.graph!.slice(1)]};
  assert.ok(compileWithModules(app(), modules([ID, 1, sneaky])).diagnostics.some(x => /cannot read application variables/.test(x.message)));
});

test('resolution pins versions and rejects cycles, self-reference and deep nesting', async () => {
  const uses = (id: string): ModuleDefinitionInput => ({format: 'foundry-module', formatVersion: 1, kind: 'transform', title: `Uses ${id}`, ports: [{name: 'x', label: 'x', kind: 'number'}],
    graph: [{id: 'm', type: 'module', inputs: {x: 'in.x'}, config: {module: id, version: 1}}], outputs: [{name: 'v', label: 'v', from: 'm'}]});
  const leaf: ModuleDefinitionInput = {format: 'foundry-module', formatVersion: 1, kind: 'transform', title: 'Leaf', ports: [{name: 'x', label: 'x', kind: 'number'}], graph: [{id: 'f', type: 'formula', config: {expr: '1'}}], outputs: [{name: 'v', label: 'v', from: 'f'}]};
  const store: Record<string, ModuleDefinitionInput> = {a: uses('b'), b: uses('a'), c: uses('d'), d: uses('e'), e: uses('f'), f: leaf, self: uses('self')};
  const fetch = async (r: {id: string}) => store[r.id];
  const node = (id: string) => [{id: 'n', type: 'module', inputs: {}, config: {module: id, version: 1}}];
  await assert.rejects(resolveModules(node('a'), fetch), (e: Error) => e instanceof ModuleError && /Module cycle: a → b → a/.test(e.message));
  await assert.rejects(resolveModules(node('self'), fetch), /Module cycle: self → self/);
  await assert.rejects(resolveModules(node('c'), fetch), /nested more than 3 levels/);
  // Validating module "f" itself: a module that used "f" would be a cycle.
  await assert.rejects(resolveModules(store.e!.graph as never, fetch, 'f'), /Module cycle: f → f/);
  const ok = await resolveModules(node('e'), fetch);
  assert.deepEqual([...ok.keys()], ['e@1', 'f@1']);
});

test('nested modules expand recursively with unique ids', async () => {
  const outer: ModuleDefinitionInput = {format: 'foundry-module', formatVersion: 1, kind: 'transform', title: 'Outer', ports: [{name: 'rows', label: 'Pools', kind: 'table', fields: POOL_FIELDS}, {name: 'min', label: 'Min', kind: 'number'}],
    graph: [{id: 'inner', type: 'module', inputs: {rows: 'in.rows', min: 'in.min'}, config: {module: ID, version: 1}}, {id: 'big', type: 'aggregate', inputs: {rows: 'inner'}, config: {fn: 'max', field: 'liquidity'}}],
    outputs: [{name: 'count', label: 'n', from: 'inner.count'}, {name: 'max', label: 'max', from: 'big'}]};
  const spec = app({graph: [{id: 'o', type: 'module', inputs: {rows: 'pools', min: '$minLiq'}, config: {module: 'outer', version: 2}}], ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'n', value: 'o.count'}, {type: 'metric', id: 'x', title: 'max', value: 'o.max'}, {type: 'slider', id: 's', var: 'minLiq'}]}});
  const compiled = compileWithModules(spec, modules([ID, 1, turnoverModule], ['outer', 2, outer]));
  assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), []);
  const s = createSession(compiled, {load: fixtureLoader().load}); s.start(); await s.settled();
  assert.equal(num(s, 'o__inner__count'), 4);
  assert.equal(num(s, 'o__big'), 800522);
});

test('fragments bring their own components through a module view', async () => {
  const fragment: ModuleDefinitionInput = {...turnoverModule, kind: 'fragment', title: 'Turnover card',
    ui: {type: 'section', id: 'card', title: 'Turnover', children: [{type: 'metric', id: 'n', title: 'Liquid pools', value: 'count'}, {type: 'bar', id: 'b', title: 'Turnover', rows: 'turn', value: 'turnover'}]}};
  const spec = app({ui: {type: 'grid', id: 'root', children: [{type: 'module_view', id: 'view', node: 'screen'}, {type: 'slider', id: 's', var: 'minLiq'}, {type: 'table', id: 't', title: 'Top', rows: 'top'}]}});
  const compiled = compileWithModules(spec, modules([ID, 1, fragment]));
  assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), []);
  const s = createSession(compiled, {load: fixtureLoader().load}); s.start(); await s.settled();
  const html = renderApp(s);
  assert.match(html, /data-cid="screen__n"/);
  assert.match(html, /<div class="metric">4<\/div>/);
  assert.throws(() => parseModule({...fragment, ui: undefined}), /A fragment needs components/);
});
