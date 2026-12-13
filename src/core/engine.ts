// Legacy deterministic engine API (v0.2). Kept stable because publications and tests depend on
// its exact semantics; the graph runtime reuses `calc` so both paths produce identical numbers.
export {metrics} from './metrics.ts';

export type FilterOp = 'gte' | 'lte' | 'eq';
export interface Filter { metric: string; op: FilterOp; value: number }
export type Operation = 'count' | 'average' | 'sum' | 'max' | 'min' | 'median';
export const OPERATIONS: readonly Operation[] = ['count', 'average', 'sum', 'max', 'min', 'median'];

export const clamp = (x: number, a: number, b: number): number => Math.max(a, Math.min(b, x));

export function normalize(value: unknown, min: number, max: number): number | null {
  if (![value, min, max].every(Number.isFinite) || max <= min) return null;
  return clamp(((value as number) - min) / (max - min) * 100, 0, 100);
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function filterRows<R extends object>(rows: R[], filters: Filter[]): R[] {
  return rows.filter(row => filters.every(f => {
    const x = (row as Record<string, unknown>)[f.metric];
    return finite(x) && (f.op === 'gte' ? x >= f.value : f.op === 'lte' ? x <= f.value : x === f.value);
  }));
}

/** Aggregates one field. `count` counts rows; every other operation ignores unavailable values. */
export function calc(rows: ReadonlyArray<object>, metric: string, operation: Operation): number | null {
  const nums = rows.map(x => (x as Record<string, unknown>)[metric]).filter(finite);
  if (operation === 'count') return rows.length;
  if (!nums.length) return null;
  if (operation === 'sum') return nums.reduce((a, b) => a + b, 0);
  if (operation === 'max') return Math.max(...nums);
  if (operation === 'min') return Math.min(...nums);
  if (operation === 'median') {
    const s = [...nums].sort((a, b) => a - b), mid = s.length >> 1;
    return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  }
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

/** Deterministic LCG used by fixtures so demo data is identical across runs and platforms. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; };
}
