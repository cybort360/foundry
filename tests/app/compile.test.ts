// v3 compiler: structure, port types, expression types, cycles, limits, permissions, UI bindings,
// and the security guarantees (no code, no unknown node kinds, bounded everything).
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSpecV3, compileApp, assertApp, AppCompileError} from '../../src/core/app/compile.ts';
import {parseSpecV3, PLATFORM_LIMITS} from '../../src/core/app/spec.ts';
import {NODE_TYPES} from '../../src/core/app/nodes.ts';
import {COMPONENT_TYPES} from '../../src/core/app/components.ts';
import {originals} from '../../src/core/app/templates.ts';
import {SpecError} from '../../src/core/spec/common.ts';
import {base} from './harness.ts';

const errors = (spec: unknown) => compileSpecV3(spec).diagnostics.filter(d => d.severity === 'error').map(d => `${d.path}: ${d.message}`);
const graph = (...nodes: unknown[]) => base({graph: nodes, ui: {type: 'grid', id: 'root', children: []}});

test('every studio original compiles without errors', () => {
  for (const t of originals) assert.deepEqual(errors(t), [], t.title);
});

test('deterministic execution plan: dependencies first, ties in declaration order', () => {
  const app = compileSpecV3(base({graph: [
    {id: 'n', type: 'aggregate', inputs: {rows: 'up'}, config: {fn: 'count', field: 'id'}},
    {id: 'up', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'change >= $min'}},
    {id: 'avg', type: 'aggregate', inputs: {rows: 'coins'}, config: {fn: 'average', field: 'change'}},
  ]}));
  // Kahn's algorithm with the ready set kept in declaration order.
  assert.deepEqual(app.order, ['coins', 'up', 'n', 'avg']);
  assert.deepEqual(compileSpecV3(base()).order, compileSpecV3(base()).order);
  assert.deepEqual(app.readers.get('min'), ['up']);
  assert.deepEqual(app.dependents.get('coins'), ['up', 'avg']);
});

test('port type compatibility is checked with precise paths', () => {
  assert.deepEqual(errors(graph({id: 'v', type: 'volatility', inputs: {series: 'coins'}})), ['graph.0.inputs.series: "Series" accepts series, but this connection is table']);
  assert.match(errors(graph({id: 'v', type: 'filter', inputs: {}, config: {where: 'true'}})).join(), /graph.0.inputs.rows: Connect "Table"/);
  assert.match(errors(graph({id: 'v', type: 'filter', inputs: {rows: 'ghost'}, config: {where: 'true'}})).join(), /Unknown node "ghost"/);
  assert.match(errors(graph({id: 'v', type: 'filter', inputs: {rows: 'coins', extra: 'coins'}, config: {where: 'true'}})).join(), /has no input "extra"/);
  assert.match(errors(base({sources: [{id: 'h', type: 'data.history', config: {asset: 'bitcoin'}}], graph: [{id: 'x', type: 'pct_change', inputs: {series: 'h.prices'}}], ui: {type: 'grid', id: 'root'}})).join(), /"h" has no output "prices" \(outputs: price, market_cap, volume\)/);
  assert.match(errors(graph({id: 'c', type: 'compare', inputs: {a: {value: 1}, b: {value: 'x'}}})).join(), /Cannot compare number with text/);
});

test('configuration and fields are validated against the input schema', () => {
  assert.match(errors(graph({id: 's', type: 'sort', inputs: {rows: 'coins'}, config: {by: 'chnge'}})).join(), /graph.0.config.by: Unknown field "chnge"/);
  assert.match(errors(graph({id: 'a', type: 'aggregate', inputs: {rows: 'coins'}, config: {fn: 'sum', field: 'name'}})).join(), /Cannot sum text field "name"/);
  assert.match(errors(graph({id: 'l', type: 'limit', inputs: {rows: 'coins'}, config: {count: 0}})).join(), /must be at least 1/);
  assert.match(errors(graph({id: 'l', type: 'limit', inputs: {rows: 'coins'}, config: {count: 5, code: 'x'}})).join(), /graph.0.config.code/);
  assert.match(errors(graph({id: 'r', type: 'liquidity_ratio', inputs: {rows: 'coins'}, config: {numerator: 'change', denominator: 'volume'}})).join(), /Units differ \(% vs USD\)/);
});

test('expressions are type-checked with field, variable and value types', () => {
  assert.match(errors(graph({id: 'f', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'chnge > 1'}})).join(), /graph.0.config.where: Unknown field "chnge"/);
  assert.match(errors(graph({id: 'f', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'price + 1'}})).join(), /must be true\/false, got number/);
  assert.match(errors(graph({id: 'f', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'change > $nope'}})).join(), /nope/);
  assert.match(errors(graph({id: 'm', type: 'map', inputs: {rows: 'coins'}, config: {as: 'x', label: 'X', expr: 'name', type: 'money'}})).join(), /produces string, but the field type is money/);
  assert.deepEqual(errors(graph({id: 'avg', type: 'aggregate', inputs: {rows: 'coins'}, config: {fn: 'average', field: 'change'}}, {id: 'f', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'change > @avg'}})), []);
});

test('cycles are detected and reported on every node involved', () => {
  const e = errors(graph({id: 'a', type: 'filter', inputs: {rows: 'b'}, config: {where: 'true'}}, {id: 'b', type: 'filter', inputs: {rows: 'a'}, config: {where: 'true'}}));
  assert.equal(e.filter(x => /dependency cycle/.test(x)).length, 2);
  // Through an @ref in a formula too.
  assert.match(errors(graph({id: 'a', type: 'formula', config: {expr: '@b + 1'}}, {id: 'b', type: 'formula', config: {expr: '@a + 1'}})).join(), /dependency cycle/);
});

test('complexity, depth and state limits: specs may lower but never raise them', () => {
  const chain = Array.from({length: 30}, (_, i) => ({id: `f${i}`, type: 'filter', inputs: {rows: i ? `f${i - 1}` : 'coins'}, config: {where: 'true'}}));
  assert.match(errors(graph(...chain)).join(), /levels deep, above the limit of 24/);
  assert.match(errors(base({limits: {maxNodes: 2}})).join(), /3 nodes exceed the limit of 2/);
  assert.match(errors(base({limits: {maxRows: PLATFORM_LIMITS.maxRows + 1}})).join(), /limits.maxRows: Cannot exceed the platform limit/);
  assert.throws(() => parseSpecV3(base({graph: Array.from({length: 81}, (_, i) => ({id: `n${i}`, type: 'formula', config: {expr: '1'}}))})), SpecError);
  assert.match(errors(base({inputs: Array.from({length: 20}, (_, i) => ({id: `t${i}`, label: 'T', kind: 'text', initial: '', maxLength: 200}))})).join(), /above the limit of 4096/);
  assert.throws(() => parseSpecV3(base({refresh: {mode: 'interval', intervalSeconds: 5}})), /at least 60 seconds/);
});

test('security: no code, no unknown node or component kinds, no URLs, bounded expressions', () => {
  assert.match(errors(graph({id: 'x', type: 'javascript', config: {code: 'fetch("https://evil")'}})).join(), /Unknown node type "javascript"/);
  assert.throws(() => parseSpecV3(graph({id: 'x', type: 'eval()', config: {}})), /Invalid node type/);
  assert.match(errors(base({ui: {type: 'grid', id: 'root', children: [{type: 'iframe', id: 'i', src: 'https://evil'}]}})).join(), /Unknown component type "iframe"/);
  assert.match(errors(graph({id: 'f', type: 'formula', config: {expr: 'constructor("return process")()'}})).join(), /graph.0.config.expr/);
  assert.match(errors(graph({id: 'f', type: 'formula', config: {expr: 'globalThis'}})).join(), /graph.0.config.expr/);
  assert.match(errors(graph({id: 'f', type: 'formula', config: {expr: '1+'.repeat(300) + '1'}})).join(), /graph.0.config.expr/);
  // Data nodes have no URL, path or header parameter: only catalog datasets reachable through the gateway.
  for (const t of NODE_TYPES.values()) for (const p of t.params) assert.doesNotMatch(p.name, /^(url|path|headers?|endpoint|host)$/i, `${t.type}.${p.name}`);
  for (const c of COMPONENT_TYPES.values()) for (const p of c.params) assert.doesNotMatch(p.name, /^(url|src|href|html|script|style|onclick)$/i, `${c.type}.${p.name}`);
});

test('permissions: wallet access and market data must be declared', () => {
  const wallet = base({sources: [{id: 'w', type: 'data.wallet'}], graph: [], ui: {type: 'grid', id: 'root', children: [{type: 'indicator', id: 'i', title: 'Signed in', condition: 'w.connected'}]}});
  assert.match(errors(wallet).join(), /permissions.wallet = "address"/);
  assert.deepEqual(errors({...wallet, permissions: {wallet: 'address'}}), []);
  assert.match(errors(base({permissions: {marketData: false}})).join(), /does not declare the market data permission/);
});

test('UI bindings are typed: candles need OHLC, controls edit matching input variables, buttons need events', () => {
  assert.match(errors(base({ui: {type: 'grid', id: 'root', children: [{type: 'candles', id: 'c', title: 'C', data: 'coins'}]}})).join(), /"Candles" accepts ohlcv, but this connection is table/);
  assert.match(errors(base({ui: {type: 'grid', id: 'root', children: [{type: 'toggle', id: 't', var: 'min'}]}})).join(), /Toggle cannot edit a number variable/);
  assert.match(errors(base({state: [{id: 'clicks', kind: 'number', initial: 0}], ui: {type: 'grid', id: 'root', children: [{type: 'slider', id: 't', var: 'clicks'}]}})).join(), /internal state/);
  assert.match(errors(base({ui: {type: 'grid', id: 'root', children: [{type: 'button', id: 'b', label: 'Go', event: 'nope'}]}})).join(), /Unknown event "nope"/);
  assert.match(errors(base({ui: {type: 'grid', id: 'root', children: [{type: 'bar', id: 'b', title: 'B', rows: 'up', value: 'name'}]}})).join(), /"name" is not numeric/);
  assert.match(errors(base({ui: {type: 'metric', id: 'm', title: 'x', value: 'n'}})).join(), /root component must be a layout/);
  assert.match(errors(base({ui: {type: 'grid', id: 'root', children: [{type: 'text', id: 't', text: 'Hi {{@ghost}}'}]}})).join(), /Unknown value "@ghost"/);
  assert.match(errors(base({ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'x', value: 'n', visibleWhen: '$min'}]}})).join(), /Visibility must be true\/false/);
});

test('events are type-checked', () => {
  const ev = (actions: unknown[]) => errors(base({state: [{id: 'flag', kind: 'boolean', initial: false}], events: [{id: 'e', actions}]}));
  assert.deepEqual(ev([{set: 'min', to: '$min + 1'}, {toggle: 'flag'}, {reset: 'all'}, {refresh: ['coins']}]), []);
  assert.match(ev([{set: 'min', to: '"x"'}]).join(), /holds number, but the formula produces string/);
  assert.match(ev([{toggle: 'min'}]).join(), /is not true\/false/);
  assert.match(ev([{refresh: ['up']}]).join(), /"up" is not a data source/);
});

test('unused nodes produce warnings, not errors; assertApp throws on errors', () => {
  const app = compileSpecV3(graph({id: 'lonely', type: 'formula', config: {expr: '1'}}));
  assert.equal(app.ok, true);
  assert.ok(app.diagnostics.some(d => d.severity === 'warning' && /not used/.test(d.message)));
  assert.throws(() => assertApp(compileApp(parseSpecV3(graph({id: 'x', type: 'javascript'})))), AppCompileError);
});

test('a price difference needs both prices in the same unit', () => {
  const spec = (b: string, extra: unknown[] = []) => base({sources: [{id: 'h', type: 'data.history', config: {asset: 'bitcoin'}}, {id: 'g', type: 'data.history', config: {asset: 'ethereum'}}],
    graph: [...extra, {id: 's', type: 'spread', inputs: {a: 'h.price', b}}], ui: {type: 'grid', id: 'root', children: []}});
  assert.deepEqual(errors(spec('g.price')), [], 'USD vs USD is a valid premium');
  const e = errors(spec('r.series', [{id: 'r', type: 'relative_return', inputs: {asset: 'h.price', benchmark: 'g.price'}}]));
  assert.equal(e.length, 1, e.join(' | '));
  assert.match(e[0]!, /Units differ \(USD vs %\): compare prices in the same currency/);
});
