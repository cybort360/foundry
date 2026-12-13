import type {Cell} from '../types.ts';
import type {ValueType} from './ast.ts';

type ArgType = ValueType | 'any';
export interface FnSpec {
  /** Parameter types; the last one repeats when `variadic` is set. */
  params: ArgType[];
  minArgs: number;
  variadic?: boolean;
  /** Result type given argument types (lets `if`/`coalesce` stay typed). */
  returns: (args: ValueType[]) => ValueType;
  /** Functions with `lazy` receive unevaluated thunks (for `if` and `coalesce`). */
  lazy?: boolean;
  doc: string;
  impl: (args: Cell[]) => Cell;
}

const num = (x: Cell): x is number => typeof x === 'number' && Number.isFinite(x);
const out = (x: number): number | null => Number.isFinite(x) ? x : null;
const unary = (f: (x: number) => number, doc: string): FnSpec => ({params: ['number'], minArgs: 1, returns: () => 'number', doc, impl: ([x]) => num(x!) ? out(f(x as number)) : null});
const firstNonNull = (types: ValueType[]): ValueType => types.find(t => t !== 'null') ?? 'null';

/** Allowlisted pure functions. Any null numeric argument yields null (unavailable stays unavailable). */
export const FUNCTIONS: Record<string, FnSpec> = {
  abs: unary(Math.abs, 'Absolute value'),
  floor: unary(Math.floor, 'Round down'),
  ceil: unary(Math.ceil, 'Round up'),
  sqrt: unary(x => x < 0 ? NaN : Math.sqrt(x), 'Square root; null for negative input'),
  ln: unary(x => x <= 0 ? NaN : Math.log(x), 'Natural logarithm; null for non-positive input'),
  log10: unary(x => x <= 0 ? NaN : Math.log10(x), 'Base-10 logarithm; null for non-positive input'),
  round: {params: ['number', 'number'], minArgs: 1, returns: () => 'number', doc: 'round(x, digits = 0)',
    impl: ([x, d = 0]) => num(x!) && num(d) && d >= 0 && d <= 12 ? out(Math.round(x * 10 ** d) / 10 ** d) : null},
  pow: {params: ['number', 'number'], minArgs: 2, returns: () => 'number', doc: 'pow(base, exponent)',
    impl: ([a, b]) => num(a!) && num(b!) ? out(a ** b) : null},
  min: {params: ['number'], minArgs: 1, variadic: true, returns: () => 'number', doc: 'Smallest argument; null if any is null',
    impl: args => args.every(num) ? Math.min(...(args as number[])) : null},
  max: {params: ['number'], minArgs: 1, variadic: true, returns: () => 'number', doc: 'Largest argument; null if any is null',
    impl: args => args.every(num) ? Math.max(...(args as number[])) : null},
  clamp: {params: ['number', 'number', 'number'], minArgs: 3, returns: () => 'number', doc: 'clamp(x, low, high)',
    impl: ([x, lo, hi]) => num(x!) && num(lo!) && num(hi!) && lo <= hi ? Math.min(hi, Math.max(lo, x)) : null},
  ratio: {params: ['number', 'number'], minArgs: 2, returns: () => 'number', doc: 'a / b; null when b is zero',
    impl: ([a, b]) => num(a!) && num(b!) && b !== 0 ? out(a / b) : null},
  pct_change: {params: ['number', 'number'], minArgs: 2, returns: () => 'number', doc: 'pct_change(new, old) = (new - old) / |old| × 100',
    impl: ([a, b]) => num(a!) && num(b!) && b !== 0 ? out((a - b) / Math.abs(b) * 100) : null},
  is_null: {params: ['any'], minArgs: 1, returns: () => 'boolean', doc: 'True when the value is unavailable', impl: ([x]) => x === null},
  coalesce: {params: ['any'], minArgs: 1, variadic: true, lazy: true, returns: firstNonNull, doc: 'First available argument', impl: () => null},
  if: {params: ['boolean', 'any', 'any'], minArgs: 3, lazy: true, returns: types => firstNonNull(types.slice(1)), doc: 'if(condition, then, else)', impl: () => null},
  contains: {params: ['string', 'string'], minArgs: 2, returns: () => 'boolean', doc: 'Case-insensitive substring test',
    impl: ([s, sub]) => typeof s === 'string' && typeof sub === 'string' ? s.toLowerCase().includes(sub.toLowerCase()) : null},
  starts_with: {params: ['string', 'string'], minArgs: 2, returns: () => 'boolean', doc: 'Case-insensitive prefix test',
    impl: ([s, sub]) => typeof s === 'string' && typeof sub === 'string' ? s.toLowerCase().startsWith(sub.toLowerCase()) : null},
  lower: {params: ['string'], minArgs: 1, returns: () => 'string', doc: 'Lowercase text', impl: ([s]) => typeof s === 'string' ? s.toLowerCase() : null},
  upper: {params: ['string'], minArgs: 1, returns: () => 'string', doc: 'Uppercase text', impl: ([s]) => typeof s === 'string' ? s.toUpperCase() : null},
};
