import {type BinaryOp, type Expr, ExprError, EXPR_LIMITS} from './ast.ts';

type Tok =
  | {t: 'num'; v: number; pos: number}
  | {t: 'str'; v: string; pos: number}
  | {t: 'id'; v: string; pos: number}
  | {t: 'input'; v: string; pos: number}
  | {t: 'ref'; v: string; pos: number}
  | {t: 'op'; v: string; pos: number}
  | {t: 'eof'; pos: number};

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y;
const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const OPS = ['==', '!=', '<=', '>=', '&&', '||', '+', '-', '*', '/', '%', '<', '>', '(', ')', ',', '!', '='];

export function tokenize(src: string): Tok[] {
  if (src.length > EXPR_LIMITS.maxLength) throw new ExprError(`Expression exceeds ${EXPR_LIMITS.maxLength} characters`, EXPR_LIMITS.maxLength);
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    NUMBER.lastIndex = i;
    const num = /[\d.]/.test(c) ? NUMBER.exec(src) : null;
    if (num) { out.push({t: 'num', v: Number(num[0]), pos: i}); i += num[0].length; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1, v = '';
      while (j < src.length && src[j] !== c) { if (src[j] === '\\' && j + 1 < src.length) j++; v += src[j]; j++; }
      if (j >= src.length) throw new ExprError('Unterminated string', i);
      out.push({t: 'str', v, pos: i}); i = j + 1; continue;
    }
    if (c === '$' || c === '@') {
      IDENT.lastIndex = i + 1;
      const m = IDENT.exec(src);
      if (!m) throw new ExprError(`Expected a name after ${c}`, i);
      out.push({t: c === '$' ? 'input' : 'ref', v: m[0], pos: i}); i += 1 + m[0].length; continue;
    }
    IDENT.lastIndex = i;
    const id = IDENT.exec(src);
    if (id) { out.push({t: 'id', v: id[0], pos: i}); i += id[0].length; continue; }
    const op = OPS.find(o => src.startsWith(o, i));
    if (!op) throw new ExprError(`Unexpected character "${c}"`, i);
    out.push({t: 'op', v: op, pos: i}); i += op.length;
  }
  out.push({t: 'eof', pos: src.length});
  return out;
}

// Binding powers for infix operators (higher binds tighter).
const INFIX: Record<string, [BinaryOp, number]> = {
  or: ['or', 1], '||': ['or', 1], and: ['and', 2], '&&': ['and', 2],
  '==': ['==', 4], '=': ['==', 4], '!=': ['!=', 4], '<': ['<', 4], '<=': ['<=', 4], '>': ['>', 4], '>=': ['>=', 4],
  '+': ['+', 5], '-': ['-', 5], '*': ['*', 6], '/': ['/', 6], '%': ['%', 6],
};

/** Parses an expression into an AST, enforcing size and nesting limits. */
export function parse(src: string): Expr {
  const toks = tokenize(src);
  let p = 0, nodes = 0;
  const peek = () => toks[p]!;
  const next = () => toks[p++]!;
  const count = (pos: number) => { if (++nodes > EXPR_LIMITS.maxNodes) throw new ExprError('Expression is too complex', pos); };
  const expectOp = (v: string) => { const t = next(); if (t.t !== 'op' || t.v !== v) throw new ExprError(`Expected "${v}"`, t.pos); };

  function prefix(depth: number): Expr {
    if (depth > EXPR_LIMITS.maxDepth) throw new ExprError('Expression is nested too deeply', peek().pos);
    const t = next();
    count(t.pos);
    switch (t.t) {
      case 'num': return {k: 'num', v: t.v, pos: t.pos};
      case 'str': return {k: 'str', v: t.v, pos: t.pos};
      case 'input': return {k: 'input', name: t.v, pos: t.pos};
      case 'ref': return {k: 'ref', name: t.v, pos: t.pos};
      case 'eof': throw new ExprError('Unexpected end of expression', t.pos);
      case 'op':
        if (t.v === '(') { const e = expr(0, depth + 1); expectOp(')'); return e; }
        if (t.v === '-') return {k: 'unary', op: '-', arg: expr(7, depth + 1), pos: t.pos};
        if (t.v === '!') return {k: 'unary', op: 'not', arg: expr(3, depth + 1), pos: t.pos};
        throw new ExprError(`Unexpected "${t.v}"`, t.pos);
      case 'id': {
        const lower = t.v.toLowerCase();
        if (lower === 'true' || lower === 'false') return {k: 'bool', v: lower === 'true', pos: t.pos};
        if (lower === 'null') return {k: 'null', pos: t.pos};
        if (lower === 'not') return {k: 'unary', op: 'not', arg: expr(3, depth + 1), pos: t.pos};
        if (lower === 'and' || lower === 'or') throw new ExprError(`Unexpected "${t.v}"`, t.pos);
        const after = peek();
        if (after.t === 'op' && after.v === '(') {
          next();
          const args: Expr[] = [];
          const isOp = (v: string) => { const n = peek(); return n.t === 'op' && n.v === v; };
          if (!isOp(')')) {
            args.push(expr(0, depth + 1));
            while (isOp(',')) { next(); args.push(expr(0, depth + 1)); }
          }
          expectOp(')');
          return {k: 'call', fn: lower, args, pos: t.pos};
        }
        return {k: 'field', name: t.v, pos: t.pos};
      }
    }
  }

  function expr(minBp: number, depth: number): Expr {
    let left = prefix(depth);
    let previousWasComparison = false;
    for (;;) {
      const t = peek();
      const key = t.t === 'op' ? t.v : t.t === 'id' ? t.v.toLowerCase() : '';
      const info = INFIX[key];
      if (!info || info[1] <= minBp) return left;
      const isComparison = info[1] === 4;
      // Comparisons are non-associative: `a < b < c` is rejected rather than silently misread.
      if (isComparison && previousWasComparison) throw new ExprError('Chain comparisons with "and"', t.pos);
      next();
      count(t.pos);
      const right = expr(info[1], depth + 1);
      left = {k: 'binary', op: info[0], left, right, pos: t.pos};
      previousWasComparison = isComparison;
    }
  }

  const result = expr(0, 0);
  const tail = peek();
  if (tail.t !== 'eof') throw new ExprError(`Unexpected ${tail.t === 'op' || tail.t === 'id' ? `"${tail.v}"` : 'token'}`, tail.pos);
  return result;
}
