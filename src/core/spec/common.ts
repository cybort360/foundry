// Schema helpers built on `zod/mini` (≈12 KB in the browser instead of ≈450 KB for classic Zod),
// because these schemas ship inside every published application.
import * as z from 'zod/mini';

/** Thrown for any invalid specification. `message` is the first issue (v0.2-compatible); `issues` lists all. */
export class SpecError extends Error {
  readonly issues: {path: string; message: string}[];
  constructor(issues: {path: string; message: string}[]) {
    super(issues[0]?.message ?? 'Invalid specification');
    this.name = 'SpecError';
    this.issues = issues;
  }
}

export const THEMES = ['violet', 'amber', 'mint', 'blue'] as const;
export type Theme = (typeof THEMES)[number];

/** Non-empty trimmed text with the v0.2 rule: length checked before trimming. */
export const text = (name: string, max: number) => z.pipe(
  z.string({error: `Invalid ${name}`}).check(z.refine(v => v.trim().length > 0 && v.length <= max, {error: `Invalid ${name}`})),
  z.transform((v: string) => v.trim()),
);

export const choice = <const T extends readonly [string, ...string[]]>(values: T, name: string) => z.enum(values, {error: `Invalid ${name}`});

export const finiteNumber = (name: string, min = -1e15, max = 1e15) =>
  z.number({error: `Invalid ${name}`}).check(z.refine(v => Number.isFinite(v) && v >= min && v <= max, {error: `Invalid ${name}`}));

/** Array whose length is checked before its items, matching the v0.2 validation order. */
export const list = <T extends z.ZodMiniType>(item: T, name: string, max: number) =>
  z.pipe(z.array(z.unknown(), {error: `Invalid ${name}`}).check(z.maxLength(max, {error: `Invalid ${name}`})), z.array(item));

/** Like `list`, but an oversize list says which limit it hit. v1/v2 keep `list`: their messages are frozen by the golden tests. */
export const cappedList = <T extends z.ZodMiniType>(item: T, name: string, max: number) =>
  z.pipe(z.array(z.unknown(), {error: `Invalid ${name}`}).check(z.maxLength(max, {error: `Too many ${name}: the limit is ${max}`})), z.array(item));

export function parseWith<T extends z.ZodMiniType>(schema: T, value: unknown): z.output<T> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw new SpecError(r.error.issues.map(i => ({path: i.path.join('.'), message: i.message})));
}
