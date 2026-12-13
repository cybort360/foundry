// Market Object SDK: a typed, immutable, chainable API over normalized market data.
// It uses the same expression engine and aggregation code as the application runtime, so a query
// written with the SDK returns exactly what the equivalent published graph would show.
import type {Cell, MarketRow, Snapshot, SourceId, Unit} from '../types.ts';
import {calc, type Operation} from '../engine.ts';
import {compileExpr, evaluate, type ValueType} from '../expr/index.ts';
import {BASE_SCHEMA, type FieldInfo} from '../graph/compile.ts';

export interface Provenance {
  provider: string;
  source: SourceId;
  mode: Snapshot['mode'];
  /** Retrieval time (live) or null (synthetic fixture). */
  asOf: string | null;
  scenario?: string;
}

/** One market (an asset or a liquidity pool) with its fields and where they came from. */
export interface MarketObject {
  readonly id: string;
  readonly kind: 'asset' | 'pool';
  readonly name: string;
  readonly network: string | null;
  readonly fields: Readonly<Record<string, Cell>>;
  readonly provenance: Readonly<Provenance>;
  /** Field value; null when unavailable (never coerced to zero). */
  get(field: string): Cell;
}

export class SdkError extends Error {
  readonly diagnostics: {message: string; pos: number}[];
  constructor(context: string, diagnostics: {message: string; pos: number}[]) {
    super(`${context}: ${diagnostics.map(d => d.message).join('; ')}`);
    this.name = 'SdkError';
    this.diagnostics = diagnostics;
  }
}

type Inputs = Readonly<Record<string, Cell>>;

export class MarketObjectSet implements Iterable<MarketObject> {
  readonly #rows: readonly MarketRow[];
  readonly #schema: ReadonlyMap<string, FieldInfo>;
  readonly #provenance: Readonly<Provenance>;

  constructor(rows: readonly MarketRow[], provenance: Provenance, schema: ReadonlyMap<string, FieldInfo> = BASE_SCHEMA) {
    this.#rows = Object.freeze([...rows]);
    this.#schema = schema;
    this.#provenance = Object.freeze({...provenance});
  }

  get size(): number { return this.#rows.length; }
  get provenance(): Readonly<Provenance> { return this.#provenance; }
  /** Field names available on every object, with type, label and unit. */
  get schema(): ReadonlyMap<string, FieldInfo> { return this.#schema; }

  *[Symbol.iterator](): Iterator<MarketObject> { for (const r of this.#rows) yield this.#object(r); }
  toArray(): MarketObject[] { return [...this]; }
  find(id: string): MarketObject | undefined { const r = this.#rows.find(x => x.id === id); return r ? this.#object(r) : undefined; }

  #object(r: MarketRow): MarketObject {
    const fields = Object.freeze(Object.fromEntries([...this.#schema.keys()].map(k => [k, r[k] ?? null])));
    return Object.freeze({id: r.id, kind: this.#provenance.source === 'pools' ? 'pool' : 'asset', name: r.name, network: typeof r.network === 'string' ? r.network : null,
      fields, provenance: this.#provenance, get: (f: string) => Object.hasOwn(fields, f) ? fields[f]! : null}) as MarketObject;
  }

  #compile(src: string, context: string, expected: ValueType[], inputs: Inputs) {
    const c = compileExpr(src, {fields: new Map([...this.#schema].map(([k, v]) => [k, v.type])), inputs: new Map(Object.entries(inputs).map(([k, v]) => [k, (v === null ? 'null' : typeof v) as ValueType])), refs: new Map()});
    const errors = [...c.check.errors];
    if (!errors.length && !expected.includes(c.check.type) && c.check.type !== 'null') errors.push({message: `must produce ${expected.join(' or ')}, got ${c.check.type}`, pos: 0});
    if (!c.ast || errors.length) throw new SdkError(context, errors);
    return c.ast;
  }

  /** Keeps objects for which the condition is true (unavailable values never match). */
  where(condition: string, inputs: Inputs = {}): MarketObjectSet {
    const ast = this.#compile(condition, 'where()', ['boolean'], inputs);
    return new MarketObjectSet(this.#rows.filter(row => evaluate(ast, {row, inputs, refs: {}}) === true), this.#provenance, this.#schema);
  }

  /** Adds a computed field. */
  derive(field: string, formula: string, meta: {label?: string; unit?: Unit} = {}, inputs: Inputs = {}): MarketObjectSet {
    if (this.#schema.has(field)) throw new SdkError('derive()', [{message: `field "${field}" already exists`, pos: 0}]);
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(field)) throw new SdkError('derive()', [{message: `invalid field name "${field}"`, pos: 0}]);
    const ast = this.#compile(formula, 'derive()', ['number', 'boolean', 'string'], inputs);
    const rows = this.#rows.map(row => ({...row, [field]: evaluate(ast, {row, inputs, refs: {}})}));
    const sample = rows.find(r => r[field] !== null)?.[field];
    const schema = new Map(this.#schema).set(field, {type: sample === undefined ? 'number' : typeof sample as ValueType, label: meta.label ?? field, unit: meta.unit ?? '', derived: true});
    return new MarketObjectSet(rows, this.#provenance, schema);
  }

  /** Stable sort; unavailable values sort last in both directions. */
  sortBy(field: string, dir: 'asc' | 'desc' = 'desc'): MarketObjectSet {
    if (!this.#schema.has(field)) throw new SdkError('sortBy()', [{message: `unknown field "${field}"`, pos: 0}]);
    const sign = dir === 'desc' ? -1 : 1;
    const rows = this.#rows.map((r, i) => [r, i] as const).sort(([a, i], [b, j]) => {
      const x = a[field] ?? null, y = b[field] ?? null;
      if (x === null || y === null) return x === y ? i - j : x === null ? 1 : -1;
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
      return c * sign || i - j;
    }).map(([r]) => r);
    return new MarketObjectSet(rows, this.#provenance, this.#schema);
  }

  take(n: number): MarketObjectSet { return new MarketObjectSet(this.#rows.slice(0, Math.max(0, Math.floor(n))), this.#provenance, this.#schema); }
  values(field: string): Cell[] { return this.#rows.map(r => r[field] ?? null); }
  aggregate(fn: Operation, field: string): number | null { return calc(this.#rows, field, fn); }
  toRows(): MarketRow[] { return this.#rows.map(r => ({...r})); }
}

/** Wraps a snapshot (from `/api/market` or a provider) as Market Objects. */
export function fromSnapshot(snapshot: Snapshot): MarketObjectSet {
  return new MarketObjectSet(snapshot.rows, {provider: snapshot.provider, source: snapshot.source, mode: snapshot.mode, asOf: snapshot.asOf, ...(snapshot.scenario ? {scenario: snapshot.scenario} : {})});
}
