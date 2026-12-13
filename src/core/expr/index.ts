import {type Expr, ExprError, type ValueType} from './ast.ts';
import {parse} from './parse.ts';
import {check, type CheckEnv, type CheckResult} from './check.ts';

export {parse, tokenize} from './parse.ts';
export {check} from './check.ts';
export {evaluate, type Scope} from './evaluate.ts';
export {FUNCTIONS} from './functions.ts';
export {ExprError, EXPR_LIMITS, type Expr, type ValueType} from './ast.ts';
export type {CheckEnv, CheckResult, Diagnostic} from './check.ts';

export interface Compiled { ast: Expr; check: CheckResult }

/** Parses and checks in one step; parse failures become diagnostics rather than exceptions. */
export function compileExpr(src: string, env: CheckEnv): Compiled | {ast: null; check: CheckResult} {
  try {
    const ast = parse(src);
    return {ast, check: check(ast, env)};
  } catch (e) {
    if (!(e instanceof ExprError)) throw e;
    return {ast: null, check: {type: 'null' as ValueType, errors: [{message: e.message, pos: e.pos}], fields: new Set(), inputs: new Set(), refs: new Set()}};
  }
}
