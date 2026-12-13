// Bridges the no-code condition editor and filter expressions. A filter is always stored as an
// expression; when it has the simple shape `field op value and …` the editor shows rows instead.
import {parse, type Expr} from '../expr/index.ts';

export type ConditionOp = '>=' | '<=' | '==' | '!=' | '>' | '<';
export interface Condition { field: string; op: ConditionOp; value: number | string }
export const CONDITION_OPS: readonly ConditionOp[] = ['>=', '<=', '>', '<', '==', '!='];

const literal = (v: number | string) => typeof v === 'number' ? String(v) : v.startsWith('$') ? v : JSON.stringify(v);

export function fromConditions(conditions: Condition[]): string {
  return conditions.map(c => `${c.field} ${c.op} ${literal(c.value)}`).join(' and ') || 'true';
}

/** Returns the condition rows for a simple expression, or null when it needs the formula editor. */
export function toConditions(where: string): Condition[] | null {
  let ast: Expr;
  try { ast = parse(where); } catch { return null; }
  if (ast.k === 'bool' && ast.v) return [];
  const out: Condition[] = [];
  const walk = (e: Expr): boolean => {
    if (e.k === 'binary' && e.op === 'and') return walk(e.left) && walk(e.right);
    if (e.k !== 'binary' || !(CONDITION_OPS as readonly string[]).includes(e.op) || e.left.k !== 'field') return false;
    const r = e.right;
    const value = r.k === 'num' ? r.v : r.k === 'unary' && r.op === '-' && r.arg.k === 'num' ? -r.arg.v : r.k === 'input' ? `$${r.name}` : r.k === 'str' ? r.v : null;
    if (value === null) return false;
    out.push({field: e.left.name, op: e.op as ConditionOp, value});
    return true;
  };
  return walk(ast) ? out : null;
}
