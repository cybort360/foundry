import type {Expr, ValueType} from './ast.ts';
import {FUNCTIONS} from './functions.ts';

export interface CheckEnv {
  /** Row fields in scope (absent in scalar context). */
  fields?: ReadonlyMap<string, ValueType>;
  inputs: ReadonlyMap<string, ValueType>;
  /** Scalar node outputs that may be referenced with `@name`. */
  refs: ReadonlyMap<string, ValueType>;
}

export interface Diagnostic { message: string; pos: number }

export interface CheckResult {
  type: ValueType;
  errors: Diagnostic[];
  fields: Set<string>;
  inputs: Set<string>;
  refs: Set<string>;
}

const compatible = (a: ValueType, b: ValueType) => a === b || a === 'null' || b === 'null';

/** Static type check. Reports every problem found instead of stopping at the first one. */
export function check(ast: Expr, env: CheckEnv): CheckResult {
  const errors: Diagnostic[] = [];
  const used = {fields: new Set<string>(), inputs: new Set<string>(), refs: new Set<string>()};
  const err = (message: string, pos: number): ValueType => { errors.push({message, pos}); return 'null'; };
  const want = (e: Expr, expected: ValueType, what: string) => {
    const t = visit(e);
    if (!compatible(t, expected)) err(`${what} must be ${expected}, got ${t}`, e.pos);
  };

  function visit(e: Expr): ValueType {
    switch (e.k) {
      case 'num': return 'number';
      case 'str': return 'string';
      case 'bool': return 'boolean';
      case 'null': return 'null';
      case 'field': {
        if (!env.fields) return err(`Row field "${e.name}" is not available here; aggregate it first`, e.pos);
        const t = env.fields.get(e.name);
        if (!t) return err(`Unknown field "${e.name}"`, e.pos);
        used.fields.add(e.name); return t;
      }
      case 'input': {
        const t = env.inputs.get(e.name);
        if (!t) return err(`Unknown input "$${e.name}"`, e.pos);
        used.inputs.add(e.name); return t;
      }
      case 'ref': {
        const t = env.refs.get(e.name);
        if (!t) return err(`Unknown or non-scalar node "@${e.name}"`, e.pos);
        used.refs.add(e.name); return t;
      }
      case 'unary':
        if (e.op === '-') { want(e.arg, 'number', 'Negation operand'); return 'number'; }
        want(e.arg, 'boolean', '"not" operand'); return 'boolean';
      case 'binary': {
        if (e.op === 'and' || e.op === 'or') { want(e.left, 'boolean', `"${e.op}" operand`); want(e.right, 'boolean', `"${e.op}" operand`); return 'boolean'; }
        if (e.op === '==' || e.op === '!=') {
          const l = visit(e.left), r = visit(e.right);
          if (!compatible(l, r)) err(`Cannot compare ${l} with ${r}`, e.pos);
          return 'boolean';
        }
        if (['<', '<=', '>', '>='].includes(e.op)) { want(e.left, 'number', 'Comparison operand'); want(e.right, 'number', 'Comparison operand'); return 'boolean'; }
        want(e.left, 'number', `"${e.op}" operand`); want(e.right, 'number', `"${e.op}" operand`); return 'number';
      }
      case 'call': {
        const fn = Object.hasOwn(FUNCTIONS, e.fn) ? FUNCTIONS[e.fn] : undefined;
        if (!fn) { e.args.forEach(visit); return err(`Unknown function "${e.fn}"`, e.pos); }
        const max = fn.variadic ? Infinity : fn.params.length;
        if (e.args.length < fn.minArgs || e.args.length > max) err(`${e.fn}() expects ${fn.minArgs === max ? fn.minArgs : `${fn.minArgs}${max === Infinity ? '+' : `–${max}`}`} argument(s)`, e.pos);
        const types = e.args.map((a, i) => {
          const t = visit(a);
          const expected = fn.params[Math.min(i, fn.params.length - 1)]!;
          if (expected !== 'any' && !compatible(t, expected)) err(`Argument ${i + 1} of ${e.fn}() must be ${expected}, got ${t}`, a.pos);
          return t;
        });
        if (e.fn === 'coalesce' || e.fn === 'if') {
          const branches = e.fn === 'if' ? types.slice(1) : types;
          const concrete = branches.filter(t => t !== 'null');
          if (concrete.some(t => t !== concrete[0])) err(`${e.fn}() branches must share one type`, e.pos);
        }
        return fn.returns(types);
      }
    }
  }

  const type = visit(ast);
  return {type, errors, ...used};
}
