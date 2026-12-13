// Imports a JSON store directory (v0.2 `publications.json`, optional v0.3 `accounts.json`) into
// PostgreSQL. Idempotent: records already present with the same content hash are skipped, so the
// import can be re-run safely. Parents are always inserted before their remixes.
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {eq, inArray} from 'drizzle-orm';
import {validateStoredSpec} from '../../core/app/index.ts';
import {contentHash} from '../hash.ts';
import {upgradeLegacyRecord} from './json-store.ts';
import {publicationRow, type createPostgresStore} from './postgres/store.ts';
import {creators, publications} from './postgres/schema.ts';
import type {Creator, Publication} from './types.ts';

export interface ImportReport {
  source: string;
  total: number;
  imported: number;
  alreadyPresent: number;
  creatorsImported: number;
  problems: {id: string; reason: string}[];
  dryRun: boolean;
}

type PgStore = ReturnType<typeof createPostgresStore>;

export async function importJsonStore(store: PgStore, dir: string, {dryRun = false} = {}): Promise<ImportReport> {
  const file = path.join(dir, 'publications.json');
  if (!existsSync(file)) throw new Error(`No publications.json in ${dir}`);
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(raw)) throw new Error(`${file} is not a publication array`);
  const report: ImportReport = {source: file, total: raw.length, imported: 0, alreadyPresent: 0, creatorsImported: 0, problems: [], dryRun};

  // 1. Validate every record; keep the stored spec exactly as published (validation only checks it).
  const valid = new Map<string, Publication>();
  for (const item of raw as Record<string, unknown>[]) {
    const id = typeof item?.id === 'string' ? item.id : '(missing id)';
    try {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('id is not a UUID');
      if (typeof item.createdAt !== 'string' || Number.isNaN(Date.parse(item.createdAt))) throw new Error('invalid createdAt');
      validateStoredSpec(item.spec);
      const p = upgradeLegacyRecord(item as Parameters<typeof upgradeLegacyRecord>[0]);
      if (p.contentHash !== contentHash(p.spec)) throw new Error('stored content hash does not match the specification');
      if (valid.has(id)) throw new Error('duplicate id');
      valid.set(id, p);
    } catch (e) { report.problems.push({id, reason: (e as Error).message}); }
  }

  // 2. Creators (accounts.json from v0.3 JSON mode) are matched by wallet address.
  const creatorMap = new Map<string, string>();
  const accountsFile = path.join(dir, 'accounts.json');
  if (existsSync(accountsFile)) {
    const accounts = JSON.parse(readFileSync(accountsFile, 'utf8')) as {creators?: Creator[]};
    for (const c of accounts.creators ?? []) {
      const [existing] = await store.db.select().from(creators).where(eq(creators.walletAddress, c.wallet));
      if (existing) { creatorMap.set(c.id, existing.id); continue; }
      if (dryRun) { creatorMap.set(c.id, c.id); report.creatorsImported++; continue; }
      const [row] = await store.db.insert(creators).values({walletAddress: c.wallet, displayName: c.displayName.slice(0, 40) || 'Creator', bio: (c.bio ?? '').slice(0, 280), role: c.role === 'admin' ? 'admin' : 'creator', createdAt: c.createdAt}).returning();
      creatorMap.set(c.id, row!.id);
      report.creatorsImported++;
    }
  }

  // 3. What is already in the database?
  const ids = [...valid.keys()];
  const present = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 500) {
    for (const r of await store.db.select({id: publications.id, hash: publications.contentHash}).from(publications).where(inArray(publications.id, ids.slice(i, i + 500)))) present.set(r.id, r.hash);
  }

  // 4. Insert parents before children; a missing parent is reported rather than silently dropped.
  const done = new Set(present.keys());
  const pending = [...valid.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (let i = 0; i < pending.length; i++) {
      const p = pending[i]!;
      if (p.parent && !done.has(p.parent) && valid.has(p.parent)) continue; // parent not inserted yet
      pending.splice(i--, 1);
      progress = true;
      if (present.has(p.id)) {
        if (present.get(p.id) === p.contentHash) report.alreadyPresent++;
        else report.problems.push({id: p.id, reason: 'a different publication with this id already exists'});
        continue;
      }
      if (p.parent && !done.has(p.parent)) { report.problems.push({id: p.id, reason: `parent ${p.parent} is missing or invalid`}); continue; }
      const record: Publication = {...p, creatorId: p.creatorId ? creatorMap.get(p.creatorId) ?? null : null};
      if (!dryRun) await store.db.insert(publications).values(publicationRow(record, 'json'));
      done.add(p.id);
      report.imported++;
    }
  }
  for (const p of pending) report.problems.push({id: p.id, reason: 'parent chain could not be resolved'});
  return report;
}
