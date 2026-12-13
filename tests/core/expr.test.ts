import test from 'node:test';
import assert from 'node:assert/strict';
import {parse, check, evaluate, compileExpr, ExprError, EXPR_LIMITS, type ValueType} from '../../src/core/expr/index.ts';

const fields = new Map<string, ValueType>([['price', 'number'], ['change', 'number'], ['liquidity', 'number'], ['name', 'string']]);
const env = {fields, inputs: new Map<string, ValueType>([['min', 'number'], ['on', 'boolean']]), refs: new Map<string, ValueType>([['avg', 'number']])};
const run = (src: string, row: Record<string, unknown> = {}, inputs = {}, refs = {}) => {
  const c = compileExpr(src, env);
  assert.deepEqual(c.check.errors, [], `${src} should type-check`);
  return evaluate(c.ast!, {row: row as never, inputs, refs});
};

test('arithmetic, precedence and unary minus', () => {
  assert.equal(run('1 + 2 * 3'), 7);
  assert.equal(run('(1 + 2) * 3'), 9);
  assert.equal(run('-2 * -3'), 6);
  assert.equal(run('10 % 4'), 2);
  assert.equal(run('1e3 + .5'), 1000.5);
});

test('unavailable values propagate as null and never become zero', () => {
  assert.equal(run('price * 2', {price: null}), null);
  assert.equal(run('price > 0', {price: null}), null);
  assert.equal(run('price / 0', {price: 5}), null);
  assert.equal(run('coalesce(price, 0)', {price: null}), 0);
  assert.equal(run('is_null(price)', {price: null}), true);
  assert.equal(run('price', {}), null, 'missing field reads as unavailable');
});

test('three-valued logic', () => {
  assert.equal(run('price > 0 and change > 0', {price: null, change: -1}), false);
  assert.equal(run('price > 0 or change > 0', {price: null, change: 1}), true);
  assert.equal(run('price > 0 and change > 0', {price: null, change: 1}), null);
  assert.equal(run('not (price > 0)', {price: 1}), false);
  assert.equal(run('price > 0 && !(change < 0)', {price: 1, change: 1}), true);
});

test('inputs, refs, functions and text', () => {
  assert.equal(run('liquidity >= $min', {liquidity: 5}, {min: 5}), true);
  assert.equal(run('@avg * 2', {}, {}, {avg: 2.5}), 5);
  assert.equal(run('round(ratio(price, 3), 2)', {price: 10}), 3.33);
  assert.equal(run('pct_change(price, 100)', {price: 110}), 10);
  assert.equal(run('if($on, 1, 2)', {}, {on: false}), 2);
  assert.equal(run('contains(name, "sol")', {name: 'SOL / USDC'}), true);
  assert.equal(run("upper('abc') == 'ABC'"), true);
  assert.equal(run('max(1, price, 3)', {price: null}), null);
  assert.equal(run('clamp(price, 0, 10)', {price: 50}), 10);
  assert.equal(run('sqrt(price)', {price: -4}), null);
});

test('static checker reports unknown names, wrong types and arity — all at once', () => {
  const r = check(parse('foo + $bar + @baz + nope(1) + abs()'), env);
  const messages = r.errors.map(e => e.message);
  assert.ok(messages.some(m => /Unknown field "foo"/.test(m)));
  assert.ok(messages.some(m => /Unknown input "\$bar"/.test(m)));
  assert.ok(messages.some(m => /@baz/.test(m)));
  assert.ok(messages.some(m => /Unknown function "nope"/.test(m)));
  assert.ok(messages.some(m => /abs\(\) expects 1/.test(m)));
  assert.match(check(parse('name > 1'), env).errors[0]!.message, /must be number/);
  assert.match(check(parse('price + true'), env).errors[0]!.message, /must be number/);
  assert.match(check(parse('if(true, 1, "x")'), env).errors[0]!.message, /share one type/);
  assert.match(check(parse('price'), {...env, fields: undefined}).errors[0]!.message, /not available here/);
});

test('parser rejects malformed, oversized and pathological input', () => {
  for (const bad of ['1 +', '(1', '1 2', 'a < b < c', '"open', '$', '#', 'and 1']) assert.throws(() => parse(bad), ExprError, bad);
  assert.throws(() => parse('1+'.repeat(200) + '1'), /too complex/, '401 nodes in 401 characters');
  assert.throws(() => parse('('.repeat(40) + '1' + ')'.repeat(40)), /nested too deeply/);
  assert.throws(() => parse('x'.repeat(EXPR_LIMITS.maxLength + 1)), /exceeds/);
  assert.doesNotThrow(() => parse('(a < b) == true'), 'parenthesized comparison is allowed');
});

test('no prototype access or code execution is possible', () => {
  const c = compileExpr('constructor', {...env, fields: new Map([['constructor', 'number']])});
  assert.equal(evaluate(c.ast!, {row: {} as never, inputs: {}, refs: {}}), null);
  assert.equal(compileExpr('__proto__.polluted', env).check.errors.length > 0, true);
  assert.equal(compileExpr('constructor(1)', env).check.errors[0]!.message, 'Unknown function "constructor"');
});
