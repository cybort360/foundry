/** Expression AST. Expressions are data: parsed once, checked statically, evaluated without `eval`. */

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';
export type UnaryOp = '-' | 'not';

export type Expr =
  | {k: 'num'; v: number; pos: number}
  | {k: 'str'; v: string; pos: number}
  | {k: 'bool'; v: boolean; pos: number}
  | {k: 'null'; pos: number}
  /** Row field, e.g. `liquidity`. */
  | {k: 'field'; name: string; pos: number}
  /** User-controlled input, e.g. `$minLiquidity`. */
  | {k: 'input'; name: string; pos: number}
  /** Scalar output of another graph node, e.g. `@avgChange`. */
  | {k: 'ref'; name: string; pos: number}
  | {k: 'unary'; op: UnaryOp; arg: Expr; pos: number}
  | {k: 'binary'; op: BinaryOp; left: Expr; right: Expr; pos: number}
  | {k: 'call'; fn: string; args: Expr[]; pos: number};

export type ValueType = 'number' | 'string' | 'boolean' | 'null';

export class ExprError extends Error {
  readonly pos: number;
  constructor(message: string, pos: number) { super(message); this.name = 'ExprError'; this.pos = pos; }
}

/** Hard limits keep evaluation cost bounded for any published specification. */
export const EXPR_LIMITS = {maxLength: 500, maxDepth: 32, maxNodes: 200} as const;
