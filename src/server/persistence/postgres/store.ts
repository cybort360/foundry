// PostgreSQL store (Drizzle ORM + node-postgres).
import pg from 'pg';
import {attachDatabasePool} from '@vercel/functions';
import {drizzle, type NodePgDatabase} from 'drizzle-orm/node-postgres';
import {migrate} from 'drizzle-orm/node-postgres/migrator';
import {and, arrayContains, desc, eq, gt, ilike, inArray, isNull, or, sql, type SQL} from 'drizzle-orm';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {storedSources, type StoredSpec, type SpecVersion} from '../../../core/app/index.ts';
import * as schema from './schema.ts';
import {createPostgresRepo} from './repo.ts';
import type {Attestation, Creator, Draft, ModuleVersion, Publication, PublicationStatus, Store} from '../types.ts';

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../drizzle');
const {creators, sessions, authChallenges, publications, drafts, moderationEvents, marketObjects, moduleVersions} = schema;
const moduleRow = (m: typeof moduleVersions.$inferSelect): ModuleVersion => ({id: m.id, version: m.version, creatorId: m.creatorId, kind: m.kind, title: m.title, description: m.description, definition: m.definition, contentHash: m.contentHash, createdAt: new Date(m.createdAt).toISOString()});

type PubRow = typeof publications.$inferSelect;
type CreatorRow = typeof creators.$inferSelect;
const iso = (s: string) => new Date(s).toISOString();

const toPublication = (r: PubRow): Publication => ({
  id: r.id, createdAt: iso(r.createdAt), parent: r.parentId, spec: r.spec as StoredSpec, specVersion: r.specVersion as SpecVersion, contentHash: r.contentHash,
  creatorId: r.creatorId, status: r.status as PublicationStatus, attestation: (r.attestation as Attestation | null) ?? null,
});
const toCreator = (r: CreatorRow): Creator => ({id: r.id, wallet: r.walletAddress, displayName: r.displayName, bio: r.bio, role: r.role as Creator['role'], status: r.status as Creator['status'], createdAt: iso(r.createdAt)});
const toObject = (o: typeof marketObjects.$inferSelect) => ({id: o.id, creatorId: o.creatorId, title: o.title, definition: o.definition, visibility: o.visibility as 'private' | 'public', createdAt: iso(o.createdAt), updatedAt: iso(o.updatedAt)});
const toDraft = (d: typeof drafts.$inferSelect): Draft => ({id: d.id, creatorId: d.creatorId, projectId: d.projectId, revision: d.revision, title: d.title, spec: d.spec, createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt)});

export function publicationRow(p: Publication, importedFrom: string | null = null): typeof publications.$inferInsert {
  return {id: p.id, createdAt: p.createdAt, parentId: p.parent, creatorId: p.creatorId, spec: p.spec, specVersion: p.specVersion, contentHash: p.contentHash,
    title: p.spec.title, author: p.spec.author, description: p.spec.description, sources: storedSources(p.spec), status: p.status, attestation: p.attestation, importedFrom};
}

export interface PostgresOptions { url: string; poolMax?: number; ssl?: boolean; migrate?: boolean }

export function createPostgresStore(opts: PostgresOptions): Store & {db: NodePgDatabase<typeof schema>; pool: pg.Pool} {
  const pool = new pg.Pool({connectionString: opts.url, max: opts.poolMax ?? 10, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 10_000, ...(opts.ssl ? {ssl: {rejectUnauthorized: true}} : {})});
  // Fluid compute suspends idle instances. Release idle clients before suspension.
  attachDatabasePool(pool);
  const db = drizzle({client: pool, schema});

  return {
    driver: 'postgres', db, pool, repo: createPostgresRepo(db),
    async init() { if (opts.migrate !== false) await migrate(db, {migrationsFolder: MIGRATIONS_DIR}); },
    async close() { await pool.end(); },
    async health() { try { await db.execute(sql`select 1`); return true; } catch { return false; } },

    async insertPublication(p) { await db.insert(publications).values(publicationRow(p)); return p; },
    async getPublication(id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const [r] = await db.select().from(publications).where(eq(publications.id, id));
      return r ? toPublication(r) : null;
    },
    async listPublications(q) {
      const where: SQL[] = [inArray(publications.status, q.statuses ?? ['listed'])];
      if (q.creatorId) where.push(eq(publications.creatorId, q.creatorId));
      if (q.source) where.push(arrayContains(publications.sources, [q.source]));
      if (q.search) {
        const like = `%${q.search.replace(/[\\%_]/g, c => '\\' + c)}%`;
        where.push(or(ilike(publications.title, like), ilike(publications.description, like), ilike(publications.author, like))!);
      }
      const remixes = sql<number>`(select count(*) from ${publications} c where c.parent_id = ${publications.id})`;
      const rows = await db.select().from(publications).where(and(...where))
        .orderBy(...(q.sort === 'remixed' ? [desc(remixes), desc(publications.createdAt)] : [desc(publications.createdAt)]))
        .limit(q.limit).offset(q.offset ?? 0);
      return rows.map(toPublication);
    },
    async countPublications() { const [r] = await db.select({n: sql<number>`count(*)::int`}).from(publications); return r?.n ?? 0; },
    async remixCounts(ids) {
      const out = new Map(ids.map(id => [id, 0]));
      if (!ids.length) return out;
      const rows = await db.select({id: publications.parentId, n: sql<number>`count(*)::int`}).from(publications).where(inArray(publications.parentId, ids)).groupBy(publications.parentId);
      for (const r of rows) if (r.id) out.set(r.id, r.n);
      return out;
    },
    async children(id) { return (await db.select().from(publications).where(eq(publications.parentId, id)).orderBy(desc(publications.createdAt))).map(toPublication); },
    async setPublicationStatus(id, status, event) {
      await db.transaction(async tx => {
        await tx.update(publications).set({status}).where(eq(publications.id, id));
        await tx.insert(moderationEvents).values({publicationId: id, actorId: event.actorId, action: event.action, reason: event.reason});
      });
    },
    async setAttestation(id, attestation) {
      const r = await db.update(publications).set({attestation}).where(and(eq(publications.id, id), isNull(publications.attestation))).returning({id: publications.id});
      return r.length === 1;
    },
    async moderationEvents(id) {
      return (await db.select().from(moderationEvents).where(eq(moderationEvents.publicationId, id)).orderBy(moderationEvents.createdAt))
        .map(e => ({id: e.id, publicationId: e.publicationId, actorId: e.actorId, action: e.action, reason: e.reason, createdAt: iso(e.createdAt)}));
    },

    async getCreator(id) { if (!/^[0-9a-f-]{36}$/i.test(id)) return null; const [r] = await db.select().from(creators).where(eq(creators.id, id)); return r ? toCreator(r) : null; },
    async getCreatorByWallet(wallet) { const [r] = await db.select().from(creators).where(eq(creators.walletAddress, wallet)); return r ? toCreator(r) : null; },
    async getCreators(ids) { if (!ids.length) return new Map(); return new Map((await db.select().from(creators).where(inArray(creators.id, ids))).map(r => [r.id, toCreator(r)])); },
    async createCreator(c) {
      const [r] = await db.insert(creators).values({walletAddress: c.wallet, displayName: c.displayName, bio: c.bio, role: c.role, status: c.status ?? 'active'}).returning();
      return toCreator(r!);
    },
    async updateCreator(id, patch) {
      const {wallet, ...rest} = patch;
      const [r] = await db.update(creators).set({...rest, ...(wallet ? {walletAddress: wallet} : {}), updatedAt: sql`now()`}).where(eq(creators.id, id)).returning();
      return r ? toCreator(r) : null;
    },
    async deleteSessionsOf(creatorId) { await db.delete(sessions).where(eq(sessions.creatorId, creatorId)); },
    async listPublicMarketObjects(limit) { return (await db.select().from(marketObjects).where(eq(marketObjects.visibility, 'public')).orderBy(desc(marketObjects.updatedAt)).limit(limit)).map(toObject); },

    async createSession(s) {
      await db.delete(sessions).where(sql`${sessions.expiresAt} < now()`);
      await db.insert(sessions).values({tokenHash: s.tokenHash, creatorId: s.creatorId, createdAt: s.createdAt, expiresAt: s.expiresAt});
    },
    async getSession(tokenHash) {
      const [r] = await db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash));
      return r ? {tokenHash: r.tokenHash, creatorId: r.creatorId, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt)} : null;
    },
    async deleteSession(tokenHash) { await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)); },

    async createChallenge(c) {
      await db.delete(authChallenges).where(sql`${authChallenges.expiresAt} < now()`);
      await db.insert(authChallenges).values({nonce: c.nonce, walletAddress: c.wallet, message: c.message, purpose: c.purpose ?? 'signin', creatorId: c.creatorId ?? null, createdAt: c.createdAt, expiresAt: c.expiresAt});
    },
    async consumeChallenge(nonce, now) {
      // DELETE … RETURNING makes consumption atomic: two concurrent verifications cannot both succeed.
      const [r] = await db.delete(authChallenges).where(and(eq(authChallenges.nonce, nonce), gt(authChallenges.expiresAt, now.toISOString()))).returning();
      return r ? {nonce: r.nonce, wallet: r.walletAddress, message: r.message, purpose: r.purpose as 'signin' | 'link', creatorId: r.creatorId, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt)} : null;
    },

    async listDrafts(creatorId) {
      return (await db.select().from(drafts).where(and(eq(drafts.creatorId, creatorId), isNull(drafts.projectId))).orderBy(desc(drafts.updatedAt))).map(toDraft);
    },
    async getDraft(id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const [d] = await db.select().from(drafts).where(eq(drafts.id, id));
      return d ? toDraft(d) : null;
    },
    async addProviderCredits(provider, periods, delta, at) {
      const rows = await db.insert(schema.providerUsage).values(periods.map(period => ({provider, period, credits: delta, updatedAt: at})))
        .onConflictDoUpdate({target: [schema.providerUsage.provider, schema.providerUsage.period], set: {credits: sql`${schema.providerUsage.credits} + excluded.credits`, updatedAt: sql`excluded.updated_at`}})
        .returning({period: schema.providerUsage.period, credits: schema.providerUsage.credits});
      return Object.fromEntries(rows.map(r => [r.period, r.credits]));
    },
    async saveDraft(d: Draft) {
      await db.insert(drafts).values({...d, projectId: d.projectId ?? null, revision: d.revision ?? 1}).onConflictDoUpdate({target: drafts.id, set: {title: d.title, spec: d.spec, updatedAt: d.updatedAt, revision: d.revision ?? 1}});
      return d;
    },
    async deleteDraft(id) { await db.delete(drafts).where(eq(drafts.id, id)); },

    async listMarketObjects(creatorId) {
      return (await db.select().from(marketObjects).where(eq(marketObjects.creatorId, creatorId)).orderBy(desc(marketObjects.updatedAt))).map(toObject);
    },
    async getMarketObject(id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const [o] = await db.select().from(marketObjects).where(eq(marketObjects.id, id));
      return o ? toObject(o) : null;
    },
    async saveMarketObject(o) {
      await db.insert(marketObjects).values({...o, visibility: o.visibility ?? 'private'}).onConflictDoUpdate({target: marketObjects.id, set: {title: o.title, definition: o.definition, visibility: o.visibility ?? 'private', updatedAt: o.updatedAt}});
      return o;
    },
    async deleteMarketObject(id) { await db.delete(marketObjects).where(eq(marketObjects.id, id)); },

    async listModules(q) {
      const filters: SQL[] = [sql`${moduleVersions.version} = (select max(v.version) from module_versions v where v.id = ${moduleVersions.id})`];
      if (q.creatorId) filters.push(eq(moduleVersions.creatorId, q.creatorId));
      if (q.kind) filters.push(eq(moduleVersions.kind, q.kind));
      if (q.search) filters.push(or(ilike(moduleVersions.title, `%${q.search.replace(/[%_\\]/g, '\\$&')}%`), ilike(moduleVersions.description, `%${q.search.replace(/[%_\\]/g, '\\$&')}%`))!);
      return (await db.select().from(moduleVersions).where(and(...filters)).orderBy(desc(moduleVersions.createdAt)).limit(q.limit)).map(moduleRow);
    },
    async getModuleVersion(id, version) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const [m] = await db.select().from(moduleVersions).where(and(eq(moduleVersions.id, id), eq(moduleVersions.version, version)));
      return m ? moduleRow(m) : null;
    },
    async listModuleVersions(id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return [];
      return (await db.select().from(moduleVersions).where(eq(moduleVersions.id, id)).orderBy(moduleVersions.version)).map(moduleRow);
    },
    async insertModuleVersion(m) { await db.insert(moduleVersions).values(m); return m; },
  };
}
