import test from 'node:test';
import assert from 'node:assert/strict';
import {compile, layoutPlan, validateSpec, upgradeV1, graphApps, apps, toConditions, fromConditions, diffSpecs, canonicalJson, type SpecV2, type SpecV1} from '../../src/core/index.ts';

const base = (nodes: unknown[], views: unknown[], extra: Record<string, unknown> = {}) =>
  validateSpec({type: 'foundry', version: 2, title: 'T', description: 'D', author: 'A', theme: 'mint', nodes, views, ...extra}) as SpecV2;
const errors = (s: SpecV2) => compile(s).diagnostics.filter(d => d.severity === 'error').map(d => `${d.path}: ${d.message}`);

test('templates compile without errors; graph templates use every feature', () => {
  for (const s of [...apps.map(a => upgradeV1(a)), ...graphApps]) assert.deepEqual(errors(validateSpec(s) as SpecV2), [], s.title);
  const plan = compile(graphApps[0]!);
  assert.deepEqual(plan.order, ['pools', 'liquid', 'withTurnover', 'ranked', 'count', 'medianTurnover']);
  assert.equal(plan.nodes.get('ranked')!.schema!.get('turnover')!.derived, true);
  assert.equal(plan.nodes.get('count')!.kind, 'scalar');
});

test('dependency order follows edges, not declaration order', () => {
  const s = base([
    {id: 'top', op: 'limit', input: 'sorted', count: 2},
    {id: 'sorted', op: 'sort', input: 'src', by: 'volume', dir: 'desc'},
    {id: 'src', op: 'source', source: 'coins'},
  ], [{id: 'v', kind: 'table', title: 't', node: 'top'}]);
  assert.deepEqual(compile(s).order, ['src', 'sorted', 'top']);
});

test('cycles, including through @refs, are detected', () => {
  const s = base([
    {id: 'src', op: 'source', source: 'coins'},
    {id: 'a', op: 'filter', input: 'src', where: 'price > @b'},
    {id: 'b', op: 'aggregate', input: 'a', fn: 'average', field: 'price'},
  ], [{id: 'v', kind: 'metric', title: 'm', node: 'b'}]);
  const e = errors(s);
  assert.ok(e.some(x => /dependency cycle/.test(x)), e.join('\n'));
});

test('references, kinds and field types are validated with precise paths', () => {
  const s = base([
    {id: 'src', op: 'source', source: 'coins'},
    {id: 'f', op: 'filter', input: 'missing', where: 'price > 1'},
    {id: 'd', op: 'derive', input: 'src', field: 'price', label: 'dup', expr: '1'},
    {id: 'g', op: 'filter', input: 'src', where: 'price + 1'},
    {id: 'agg', op: 'aggregate', input: 'src', fn: 'sum', field: 'name'},
    {id: 'agg2', op: 'aggregate', input: 'agg', fn: 'sum', field: 'price'},
  ], [
    {id: 'm', kind: 'metric', title: 'm', node: 'src'},
    {id: 'c', kind: 'chart', title: 'c', node: 'agg', field: 'price'},
    {id: 'c2', kind: 'chart', title: 'c', node: 'src', field: 'name'},
    {id: 't', kind: 'table', title: 't', node: 'src', columns: ['price', 'bogus']},
    {id: 'x', kind: 'text', title: 'x', when: 'price > 0'},
    {id: 'x', kind: 'text', title: 'dup'},
  ]);
  const e = errors(s).join('\n');
  for (const expected of [
    'nodes.1.input: Unknown input node "missing"', 'nodes.2.field: Field "price" already exists', 'nodes.3.where: Must produce boolean, got number',
    'nodes.4.field: Cannot sum text field "name"', 'is a single value, not a table', 'views.0.node: Metric views need a single value',
    'views.1.node: chart views need a table', 'views.2.field: "name" is not numeric', 'views.3.columns.1: Unknown field "bogus"',
    'views.4.when: Row field "price" is not available here', 'views.5.id: Duplicate view id "x"',
  ]) assert.ok(e.includes(expected), `missing: ${expected}\n---\n${e}`);
});

test('inputs: duplicates, bounds and defaults', () => {
  const s = base([{id: 'src', op: 'source', source: 'coins'}], [{id: 'v', kind: 'table', title: 't', node: 'src'}], {
    inputs: [{id: 'a', label: 'A', kind: 'number', default: 5, min: 10, max: 1}, {id: 'a', label: 'B', kind: 'toggle', default: true}, {id: 's', label: 'S', kind: 'select', default: 'z', options: [{value: 'x', label: 'X'}]}],
  });
  const e = errors(s).join('\n');
  assert.match(e, /Duplicate input "a"/);
  assert.match(e, /Minimum exceeds maximum/);
  assert.match(e, /Default must be one of the options/);
});

test('unused nodes produce warnings, not errors', () => {
  const s = base([{id: 'src', op: 'source', source: 'coins'}, {id: 'extra', op: 'limit', input: 'src', count: 1}], [{id: 'v', kind: 'table', title: 't', node: 'src'}]);
  const plan = compile(s);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.diagnostics.map(d => [d.severity, d.node]), [['warning', 'extra']]);
});

test('structural validation (v2) rejects unknown ops, bad ids and oversize graphs', () => {
  const ok = {type: 'foundry', version: 2, title: 'T', description: 'D', author: 'A', theme: 'mint', nodes: [{id: 'src', op: 'source', source: 'coins'}], views: [{id: 'v', kind: 'table', title: 't', node: 'src'}]};
  assert.doesNotThrow(() => validateSpec(ok));
  assert.throws(() => validateSpec({...ok, nodes: [{id: 'src', op: 'javascript', code: 'alert(1)'}]}), /Invalid node operation/);
  assert.throws(() => validateSpec({...ok, nodes: [{id: '1bad', op: 'source', source: 'coins'}]}), /Invalid node id/);
  assert.throws(() => validateSpec({...ok, nodes: Array.from({length: 33}, (_, i) => ({id: `s${i}`, op: 'source', source: 'coins'}))}), /Invalid nodes/);
  assert.throws(() => validateSpec({...ok, version: 3}), /Unsupported specification version/);
  assert.throws(() => validateSpec({...ok, views: []}), /Add at least one view/);
});

test('v1 upgrade is deterministic and expresses filters as equivalent expressions', () => {
  const scout = upgradeV1(apps[1] as SpecV1);
  assert.deepEqual(scout.nodes.slice(0, 2), [{id: 'source', op: 'source', source: 'pools'}, {id: 'filtered', op: 'filter', input: 'source', where: 'liquidity >= 100000 and change >= 0'}]);
  assert.equal(canonicalJson(upgradeV1(apps[1] as SpecV1)), canonicalJson(scout));
});

test('condition rows round-trip through filter expressions', () => {
  const rows = [{field: 'liquidity', op: '>=' as const, value: 1e5}, {field: 'change', op: '<' as const, value: -2.5}, {field: 'volume', op: '>' as const, value: '$min'}];
  assert.deepEqual(toConditions(fromConditions(rows)), rows);
  assert.equal(toConditions('abs(change) > 2'), null, 'complex formulas stay formulas');
  assert.deepEqual(toConditions('true'), []);
});

test('spec diff matches graph nodes by id and canonical JSON ignores key order', () => {
  const a = graphApps[0]!;
  const b: SpecV2 = {...structuredClone(a), title: 'Renamed', nodes: [...a.nodes.filter(n => n.id !== 'count'), {id: 'extra', op: 'limit', input: 'ranked', count: 5}]};
  const changes = diffSpecs(a, b);
  assert.deepEqual(changes.map(c => `${c.change} ${c.path}`).sort(), ['added nodes[extra]', 'changed title', 'removed nodes[count]']);
  assert.equal(canonicalJson({b: 1, a: [1, {d: 2, c: 3}]}), '{"a":[1,{"c":3,"d":2}],"b":1}');
});

test('layout places every node and view in dependency columns', () => {
  const layout = layoutPlan(compile(graphApps[0]!));
  const col = (id: string) => layout.nodes.find(n => n.id === id)!.col;
  assert.ok(col('pools') < col('liquid') && col('liquid') < col('withTurnover') && col('ranked') < col('count'));
  assert.equal(layout.nodes.filter(n => n.kind === 'view').length, graphApps[0]!.views.length);
  assert.ok(layout.nodes.filter(n => n.kind === 'view').every(n => n.col === layout.cols - 1));
});
