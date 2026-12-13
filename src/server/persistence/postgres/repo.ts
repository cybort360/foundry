// Postgres implementation of the ecosystem repository: the same Where/FindOptions vocabulary,
// compiled to Drizzle SQL. Timestamps are normalized to ISO strings, like the JSON driver stores them.
import {and, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL} from 'drizzle-orm';
import type {NodePgDatabase} from 'drizzle-orm/node-postgres';
import type {PgColumn, PgTable} from 'drizzle-orm/pg-core';
import {ConstraintError, TABLES, type Repo, type TableName} from '../repo.ts';
import type * as schema from './schema.ts';

type Db = NodePgDatabase<typeof schema>;
type Cols = Record<string, PgColumn>;
const cols = (t: TableName) => TABLES[t] as unknown as Cols & PgTable;

function predicate(t: TableName, where: Record<string, unknown> = {}): SQL | undefined {
  const c = cols(t), parts: SQL[] = [];
  for (const [k, v] of Object.entries(where)) {
    if (v === undefined) continue;
    const col = c[k];
    if (!col) throw new Error(`Unknown column ${t}.${k}`);
    if (v === null) parts.push(isNull(col));
    else if (Array.isArray(v)) parts.push(v.length ? inArray(col, v) : sql`false`);
    else if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if ('ne' in o) parts.push(o.ne === null ? isNotNull(col) : or(ne(col, o.ne), isNull(col))!);
      if (o.gte !== undefined) parts.push(gte(col, o.gte));
      if (o.lte !== undefined) parts.push(lte(col, o.lte));
      if (o.gt !== undefined) parts.push(gt(col, o.gt));
      if (o.lt !== undefined) parts.push(lt(col, o.lt));
    } else parts.push(eq(col, v));
  }
  return parts.length ? and(...parts) : undefined;
}

/** Postgres returns `timestamptz` text as `2026-12-10 09:00:00.123+00`; normalize to ISO 8601. */
function normalize(t: TableName, row: Record<string, unknown>) {
  const c = cols(t);
  for (const [k, v] of Object.entries(row)) if (typeof v === 'string' && c[k]?.columnType === 'PgTimestampString') row[k] = new Date(v).toISOString();
  return row;
}

function wrap(e: unknown): never {
  const err = e as {code?: string; constraint?: string; message?: string; cause?: {code?: string; constraint?: string; message?: string}};
  const pg = err.code ? err : err.cause;
  if (pg?.code === '23505') throw new ConstraintError(pg.constraint ?? 'unique', 'Duplicate value');
  if (pg?.code === '23503') throw new ConstraintError(pg.constraint ?? 'foreign_key', 'Referenced row does not exist or is still referenced');
  if (pg?.code === '23001' || pg?.code === '23514') throw new ConstraintError(pg.constraint ?? 'restrict', pg.message ?? 'Constraint violated');
  throw e;
}

export function createPostgresRepo(db: Db): Repo {
  const make = (d: Db): Repo => {
    const repo: Repo = {
      async insert(t, row) {
        try { const [r] = await d.insert(cols(t)).values(row as never).returning(); return normalize(t, r as Record<string, unknown>) as never; }
        catch (e) { return wrap(e); }
      },
      async update(t, where, patch) {
        try { return (await d.update(cols(t)).set(patch as never).where(predicate(t, where as Record<string, unknown>)).returning()).map(r => normalize(t, r as Record<string, unknown>)) as never; }
        catch (e) { return wrap(e); }
      },
      async remove(t, where) {
        try { return (await d.delete(cols(t)).where(predicate(t, where as Record<string, unknown>)).returning()).length; }
        catch (e) { return wrap(e); }
      },
      async find(t, where = {}, opts = {}) {
        const c = cols(t);
        const filters = [predicate(t, where as Record<string, unknown>)];
        if (opts.search?.term) {
          const like = `%${opts.search.term.replace(/[\\%_]/g, x => '\\' + x)}%`;
          filters.push(or(...opts.search.fields.map(f => ilike(c[f]!, like))));
        }
        let q = d.select().from(c).where(and(...filters.filter(Boolean) as SQL[])).$dynamic();
        if (opts.order?.length) q = q.orderBy(...opts.order.map(([k, dir]) => dir === 'asc' ? sql`${c[k]!} asc nulls last` : sql`${c[k]!} desc nulls last`));
        if (opts.limit !== undefined) q = q.limit(opts.limit);
        if (opts.offset) q = q.offset(opts.offset);
        return (await q).map(r => normalize(t, r as Record<string, unknown>)) as never;
      },
      async get(t, where) { return (await repo.find(t, where, {limit: 1}))[0] ?? null; },
      async count(t, where = {}) {
        const [r] = await d.select({n: sql<number>`count(*)::int`}).from(cols(t)).where(predicate(t, where as Record<string, unknown>));
        return r?.n ?? 0;
      },
      async countBy(t, by, where = {}) {
        const c = cols(t);
        const rows = await d.select({k: c[by]!, n: sql<number>`count(*)::int`}).from(c).where(predicate(t, where as Record<string, unknown>)).groupBy(c[by]!);
        return new Map(rows.map(r => [r.k, r.n])) as never;
      },
      async tx(fn) { return d.transaction(tx => fn(make(tx as unknown as Db))); },
    };
    return repo;
  };
  return make(db);
}
