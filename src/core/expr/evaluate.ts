import type {Cell} from '../types.ts';
import type {Expr} from './ast.ts';
import {FUNCTIONS} from './functions.ts';

export interface Scope {
  row?: Readonly<Record<string, Cell | undefined>>;
  inputs: Readonly<Record<string, Cell>>;
  refs: Readonly<Record<string, Cell>>;
}

const num = (x: Cell): x is number => typeof x === 'number' && Number.isFinite(x);
const own = (o: Readonly<Record<string, Cell | undefined>> | undefined, k: string): Cell => o && Object.hasOwn(o, k) ? o[k] ?? null : null;

/**
 * Evaluates a checked expression. Semantics:
 * - arithmetic and comparisons with an unavailable (null) operand yield null;
 * - division or modulo by zero and non-finite results yield null;
 * - `and` / `or` use three-valued logic (false and null = false, true or null = true).
 * Lookups only read own properties, so prototype members are never reachable.
 */
export function evaluate(e: Expr, scope: Scope): Cell {
  switch (e.k) {
    case 'num': case 'str': case 'bool': return e.v;
    case 'null': return null;
    case 'field': return own(scope.row, e.name);
    case 'input': return own(scope.inputs, e.name);
    case 'ref': return own(scope.refs, e.name);
    case 'unary': {
      const v = evaluate(e.arg, scope);
      if (e.op === '-') return num(v) ? -v : null;
      return typeof v === 'boolean' ? !v : null;
    }
    case 'binary': {
      if (e.op === 'and' || e.op === 'or') {
        const l = evaluate(e.left, scope);
        if (e.op === 'and' && l === false) return false;
        if (e.op === 'or' && l === true) return true;
        const r = evaluate(e.right, scope);
        const lb = typeof l === 'boolean' ? l : null, rb = typeof r === 'boolean' ? r : null;
        if (e.op === 'and') return rb === false ? false : lb === true && rb === true ? true : null;
        return rb === true ? true : lb === false && rb === false ? false : null;
      }
      const l = evaluate(e.left, scope), r = evaluate(e.right, scope);
      if (l === null || r === null) return null;
      switch (e.op) {
        case '==': return l === r;
        case '!=': return l !== r;
      }
      if (!num(l) || !num(r)) return null;
      let v: number | boolean;
      switch (e.op) {
        case '<': return l < r;
        case '<=': return l <= r;
        case '>': return l > r;
        case '>=': return l >= r;
        case '+': v = l + r; break;
        case '-': v = l - r; break;
        case '*': v = l * r; break;
        case '/': if (r === 0) return null; v = l / r; break;
        case '%': if (r === 0) return null; v = l % r; break;
      }
      return Number.isFinite(v) ? v : null;
    }
    case 'call': {
      const fn = FUNCTIONS[e.fn];
      if (!fn) return null;
      if (e.fn === 'if') return evaluate(e.args[0]!, scope) === true ? evaluate(e.args[1]!, scope) : evaluate(e.args[2]!, scope);
      if (e.fn === 'coalesce') { for (const a of e.args) { const v = evaluate(a, scope); if (v !== null) return v; } return null; }
      return fn.impl(e.args.map(a => evaluate(a, scope)));
    }
  }
}
