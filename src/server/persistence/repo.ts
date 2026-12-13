// Typed table repository for the creator ecosystem. The Drizzle schema is the single source of
// truth for both drivers: Postgres runs real SQL against it, and the JSON driver keeps rows of the
// same shape in a file and enforces the same primary keys and unique constraints (read from the
// schema), so every service is written once and behaves the same in development and production.
import {existsSync, readFileSync} from 'node:fs';
import {rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {getTableConfig, type PgTable} from 'drizzle-orm/pg-core';
import * as schema from './postgres/schema.ts';

export const TABLES = {
  creatorProfiles: schema.creatorProfiles, workspaces: schema.workspaces, workspaceMembers: schema.workspaceMembers,
  projects: schema.projects, applications: schema.applications, applicationVersions: schema.applicationVersions,
  remixes: schema.remixes, collections: schema.collections, collectionItems: schema.collectionItems,
  favourites: schema.favourites, reviews: schema.reviews, comments: schema.comments, usageEvents: schema.usageEvents,
  moderationReports: schema.moderationReports, reusableComponents: schema.reusableComponents,
  marketplaceListings: schema.marketplaceListings, paymentRecords: schema.paymentRecords,
  walletLinks: schema.walletLinks, solanaAttestations: schema.solanaAttestations, paymentIntents: schema.paymentIntents,
} as const;
export type TableName = keyof typeof TABLES;
export type Row<T extends TableName> = (typeof TABLES)[T]['$inferSelect'];

/** Append-only tables: rows can be inserted but never updated or deleted (also enforced by triggers). */
export const IMMUTABLE: ReadonlySet<TableName> = new Set(['applicationVersions', 'paymentRecords']);

export type Cond<V> = V | null | readonly V[] | {gte?: V; lte?: V; gt?: V; lt?: V; ne?: V | null};
export type Where<T extends TableName> = {[K in keyof Row<T>]?: Cond<NonNullable<Row<T>[K]>>};
export interface FindOptions<T extends TableName> {
  order?: [keyof Row<T> & string, 'asc' | 'desc'][];
  limit?: number;
  offset?: number;
  /** Case-insensitive substring match on any of the fields. */
  search?: {fields: (keyof Row<T> & string)[]; term: string};
}

export interface Repo {
  insert<T extends TableName>(table: T, row: Row<T>): Promise<Row<T>>;
  /** Updates matching rows; returns the updated rows. */
  update<T extends TableName>(table: T, where: Where<T>, patch: Partial<Row<T>>): Promise<Row<T>[]>;
  remove<T extends TableName>(table: T, where: Where<T>): Promise<number>;
  find<T extends TableName>(table: T, where?: Where<T>, opts?: FindOptions<T>): Promise<Row<T>[]>;
  get<T extends TableName>(table: T, where: Where<T>): Promise<Row<T> | null>;
  count<T extends TableName>(table: T, where?: Where<T>): Promise<number>;
  /** Counts rows grouped by one column. */
  countBy<T extends TableName, K extends keyof Row<T> & string>(table: T, by: K, where?: Where<T>): Promise<Map<Row<T>[K], number>>;
  /** Runs `fn` atomically (a database transaction; the JSON driver restores its state on error). */
  tx<R>(fn: (repo: Repo) => Promise<R>): Promise<R>;
}

export class ConstraintError extends Error {
  readonly constraint: string;
  constructor(constraint: string, message: string) { super(message); this.constraint = constraint; }
}

// ── Shared predicate logic (used by the JSON driver; mirrors the SQL the Postgres driver emits) ──
const isOps = (c: unknown): c is {gte?: unknown; lte?: unknown; gt?: unknown; lt?: unknown; ne?: unknown} =>
  !!c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).every(k => ['gte', 'lte', 'gt', 'lt', 'ne'].includes(k)) && Object.keys(c).length > 0;
const cmp = (a: unknown, b: unknown) => (a as number | string) < (b as number | string) ? -1 : (a as number | string) > (b as number | string) ? 1 : 0;

export function matches(row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean {
  for (const [k, c] of Object.entries(where)) {
    if (c === undefined) continue;
    const v = row[k] ?? null;
    if (c === null) { if (v !== null) return false; }
    else if (Array.isArray(c)) { if (!c.includes(v)) return false; }
    else if (isOps(c)) {
      if ('ne' in c && (c.ne === null ? v === null : v === c.ne)) return false;
      if (v === null && Object.keys(c).some(k2 => k2 !== 'ne')) return false;
      if (c.gte !== undefined && cmp(v, c.gte) < 0) return false;
      if (c.lte !== undefined && cmp(v, c.lte) > 0) return false;
      if (c.gt !== undefined && cmp(v, c.gt) <= 0) return false;
      if (c.lt !== undefined && cmp(v, c.lt) >= 0) return false;
    } else if (v !== c) return false;
  }
  return true;
}

/** Column property names (TS keys) of each unique constraint and the primary key, from the schema. */
export function uniqueKeys(table: PgTable): {name: string; keys: string[]}[] {
  const cfg = getTableConfig(table);
  const byDbName = new Map(Object.entries(table as unknown as Record<string, {name?: string}>).flatMap(([k, c]) => c && typeof c === 'object' && typeof c.name === 'string' && 'columnType' in c ? [[c.name, k] as const] : []));
  const key = (col: {name: string}): string => byDbName.get(col.name) ?? col.name;
  const out: {name: string; keys: string[]}[] = [];
  const pkCols = cfg.columns.filter(c => c.primary);
  if (pkCols.length) out.push({name: `${cfg.name}_pkey`, keys: pkCols.map(key)});
  for (const pk of cfg.primaryKeys) out.push({name: pk.getName(), keys: pk.columns.map(key)});
  for (const c of cfg.columns) if (c.isUnique) out.push({name: `${cfg.name}_${c.name}_unique`, keys: [key(c)]});
  for (const ix of cfg.indexes) if (ix.config.unique) out.push({name: ix.config.name ?? `${cfg.name}_unique`, keys: ix.config.columns.map(c => key(c as {name: string}))});
  for (const u of cfg.uniqueConstraints) out.push({name: u.getName() ?? `${cfg.name}_unique`, keys: u.columns.map(key)});
  return out;
}

const sortRows = <R extends Record<string, unknown>>(rows: R[], order: [string, 'asc' | 'desc'][] = []) =>
  order.length ? [...rows].sort((a, b) => { for (const [k, d] of order) { const x = a[k] ?? null, y = b[k] ?? null; if (x === y) continue; if (x === null) return 1; if (y === null) return -1; const r = cmp(x, y); if (r) return d === 'asc' ? r : -r; } return 0; }) : rows;

// ── JSON driver ─────────────────────────────────────────────────────────────
export function createJsonRepo(dir: string | null): Repo & {init(): void; flush(): Promise<void>} {
  const file = dir ? path.join(dir, 'ecosystem.json') : null;
  let data: Record<string, Record<string, unknown>[]> = Object.fromEntries(Object.keys(TABLES).map(t => [t, []]));
  const keys = Object.fromEntries(Object.entries(TABLES).map(([t, table]) => [t, uniqueKeys(table)]));
  let queue: Promise<void> = Promise.resolve();
  let depth = 0;
  const save = () => {
    if (!file || depth > 0) return queue;
    const snapshot = JSON.stringify(data);
    queue = queue.then(async () => { await writeFile(file + '.tmp', snapshot); await rename(file + '.tmp', file); });
    return queue;
  };
  const clone = <R>(r: R): R => structuredClone(r);
  const checkUnique = (table: string, row: Record<string, unknown>, ignore?: Record<string, unknown>) => {
    for (const u of keys[table]!) {
      if (u.keys.some(k => row[k] === null || row[k] === undefined)) continue;
      if (data[table]!.some(r => r !== ignore && u.keys.every(k => r[k] === row[k]))) throw new ConstraintError(u.name, `Duplicate value for ${u.keys.join(', ')}`);
    }
  };
  const immutable = (table: string) => { if (IMMUTABLE.has(table as TableName)) throw new ConstraintError(`${table}_immutable`, `${table} rows are immutable`); };

  const repo: Repo & {init(): void; flush(): Promise<void>} = {
    init() {
      if (file && existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>[]>;
        data = {...data, ...raw};
      }
    },
    flush: () => queue,
    async insert(table, row) {
      const r = clone(row) as Record<string, unknown>;
      checkUnique(table, r);
      data[table]!.push(r);
      await save();
      return clone(r) as never;
    },
    async update(table, where, patch) {
      const hits = data[table]!.filter(r => matches(r, where as Record<string, unknown>));
      if (hits.length) immutable(table);
      for (const r of hits) checkUnique(table, {...r, ...patch}, r);
      for (const r of hits) Object.assign(r, clone(patch));
      if (hits.length) await save();
      return hits.map(clone) as never;
    },
    async remove(table, where) {
      const before = data[table]!.length;
      const kept = data[table]!.filter(r => !matches(r, where as Record<string, unknown>));
      if (kept.length !== before) { immutable(table); data[table] = kept; await save(); }
      return before - kept.length;
    },
    async find(table, where = {}, opts = {}) {
      let rows = data[table]!.filter(r => matches(r, where as Record<string, unknown>));
      if (opts.search?.term) { const t = opts.search.term.toLowerCase(); rows = rows.filter(r => opts.search!.fields.some(f => String(r[f] ?? '').toLowerCase().includes(t))); }
      rows = sortRows(rows, opts.order);
      return rows.slice(opts.offset ?? 0, opts.limit === undefined ? undefined : (opts.offset ?? 0) + opts.limit).map(clone) as never;
    },
    async get(table, where) { return (await repo.find(table, where, {limit: 1}))[0] ?? null; },
    async count(table, where = {}) { return data[table]!.filter(r => matches(r, where as Record<string, unknown>)).length; },
    async countBy(table, by, where = {}) {
      const m = new Map();
      for (const r of data[table]!) if (matches(r, where as Record<string, unknown>)) m.set(r[by] ?? null, (m.get(r[by] ?? null) ?? 0) + 1);
      return m;
    },
    async tx(fn) {
      const snapshot = structuredClone(data);
      depth++;
      try { const out = await fn(repo); depth--; await save(); return out; }
      catch (e) { depth--; data = snapshot; throw e; }
    },
  };
  return repo;
}
