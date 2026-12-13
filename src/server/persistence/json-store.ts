// File-backed store for local development and single-node demos. `publications.json` keeps the
// v0.2 layout (an array of records) so files written by v0.2 load unchanged, and files written
// here remain readable by v0.2. Writes are atomic (temp file + rename) and serialized.
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {rename, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {storedSpecVersion, storedSources, type StoredSpec} from '../../core/app/index.ts';
import {contentHash} from '../hash.ts';
import {createJsonRepo} from './repo.ts';
import type {Attestation, Challenge, Creator, Draft, ModerationEvent, ModuleVersion, SavedMarketObject, Publication, PublicationQuery, PublicationStatus, Session, Store} from './types.ts';

interface Accounts { providerUsage?: Record<string, number>; creators: Creator[]; sessions: Session[]; challenges: Challenge[]; drafts: Draft[]; moderation: ModerationEvent[]; marketObjects: SavedMarketObject[]; modules: ModuleVersion[] }
type RawPublication = Partial<Publication> & {id: string; createdAt: string; parent: string | null; spec: StoredSpec};

/** Fills fields that v0.2 records do not have. Pure; used by the JSON store and the importer. */
export function upgradeLegacyRecord(r: RawPublication): Publication {
  return {id: r.id, createdAt: r.createdAt, parent: r.parent ?? null, spec: r.spec, specVersion: r.specVersion ?? storedSpecVersion(r.spec), contentHash: r.contentHash ?? contentHash(r.spec),
    creatorId: r.creatorId ?? null, status: r.status ?? 'listed', attestation: r.attestation ?? null};
}

const matches = (p: Publication, q: PublicationQuery) => {
  if (!(q.statuses ?? ['listed']).includes(p.status)) return false;
  if (q.creatorId && p.creatorId !== q.creatorId) return false;
  if (q.source && !storedSources(p.spec).includes(q.source)) return false;
  if (q.search) {
    const s = q.search.toLowerCase();
    if (![p.spec.title, p.spec.description, p.spec.author].some(x => x.toLowerCase().includes(s))) return false;
  }
  return true;
};

export function createJsonStore(dir: string): Store {
  const pubFile = path.join(dir, 'publications.json');
  const accFile = path.join(dir, 'accounts.json');
  let publications: Publication[] = [];
  let accounts: Accounts = {creators: [], sessions: [], challenges: [], drafts: [], moderation: [], marketObjects: [], modules: []};
  let queue: Promise<void> = Promise.resolve();
  const repo = createJsonRepo(dir);

  const write = (file: string, data: unknown) => {
    // Serialize writes so concurrent requests can never interleave partial files.
    queue = queue.then(async () => { await writeFile(file + '.tmp', JSON.stringify(data, null, 2)); await rename(file + '.tmp', file); });
    return queue;
  };
  const savePublications = () => write(pubFile, publications);
  const saveAccounts = () => write(accFile, accounts);
  const remix = () => { const m = new Map<string, number>(); for (const p of publications) if (p.parent) m.set(p.parent, (m.get(p.parent) ?? 0) + 1); return m; };

  return {
    driver: 'json', repo,
    async init() {
      mkdirSync(dir, {recursive: true});
      repo.init();
      if (existsSync(pubFile)) {
        const raw = JSON.parse(readFileSync(pubFile, 'utf8'));
        if (!Array.isArray(raw)) throw new Error(`${pubFile} is not a publication array`);
        publications = raw.map(upgradeLegacyRecord);
      }
      if (existsSync(accFile)) accounts = {...accounts, ...JSON.parse(readFileSync(accFile, 'utf8'))};
      accounts.creators = accounts.creators.map(c => ({...c, status: c.status ?? 'active'}));
    },
    async close() { await queue; await repo.flush(); },
    async health() { return true; },

    async insertPublication(p) {
      if (publications.some(x => x.id === p.id)) throw new Error('Duplicate publication id');
      publications = [...publications, p];
      await savePublications();
      return p;
    },
    async getPublication(id) { return publications.find(x => x.id === id) ?? null; },
    async listPublications(q) {
      let list = publications.filter(p => matches(p, q)).reverse();
      if (q.sort === 'remixed') { const counts = remix(); list = list.map((p, i) => [p, i] as const).sort(([a, i], [b, j]) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || i - j).map(([p]) => p); }
      return list.slice(q.offset ?? 0, (q.offset ?? 0) + q.limit);
    },
    async countPublications() { return publications.length; },
    async remixCounts(ids) { const all = remix(); return new Map(ids.map(id => [id, all.get(id) ?? 0])); },
    async children(id) { return publications.filter(p => p.parent === id); },
    async setPublicationStatus(id, status: PublicationStatus, event) {
      publications = publications.map(p => p.id === id ? {...p, status} : p);
      accounts.moderation.push({id: randomUUID(), publicationId: id, createdAt: new Date().toISOString(), ...event});
      await savePublications(); await saveAccounts();
    },
    async setAttestation(id, attestation: Attestation) {
      const p = publications.find(x => x.id === id);
      if (!p || p.attestation) return false;
      publications = publications.map(x => x.id === id ? {...x, attestation} : x);
      await savePublications();
      return true;
    },
    async moderationEvents(id) { return accounts.moderation.filter(e => e.publicationId === id); },

    async getCreator(id) { return accounts.creators.find(c => c.id === id) ?? null; },
    async getCreatorByWallet(wallet) { return accounts.creators.find(c => c.wallet === wallet) ?? null; },
    async getCreators(ids) { return new Map(accounts.creators.filter(c => ids.includes(c.id)).map(c => [c.id, c])); },
    async createCreator(c) {
      if (accounts.creators.some(x => x.wallet === c.wallet)) throw new Error('Wallet already registered');
      const creator: Creator = {...c, status: c.status ?? 'active', id: randomUUID(), createdAt: new Date().toISOString()};
      accounts.creators.push(creator); await saveAccounts(); return creator;
    },
    async updateCreator(id, patch) {
      const i = accounts.creators.findIndex(c => c.id === id);
      if (i < 0) return null;
      accounts.creators[i] = {...accounts.creators[i]!, ...patch};
      await saveAccounts(); return accounts.creators[i]!;
    },
    async deleteSessionsOf(creatorId) { accounts.sessions = accounts.sessions.filter(s => s.creatorId !== creatorId); await saveAccounts(); },
    async listPublicMarketObjects(limit) { return accounts.marketObjects.filter(o => o.visibility === 'public').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit); },

    async createSession(s) { accounts.sessions = [...accounts.sessions.filter(x => Date.parse(x.expiresAt) > Date.now()), s]; await saveAccounts(); },
    async getSession(tokenHash) { return accounts.sessions.find(s => s.tokenHash === tokenHash) ?? null; },
    async deleteSession(tokenHash) { accounts.sessions = accounts.sessions.filter(s => s.tokenHash !== tokenHash); await saveAccounts(); },

    async createChallenge(c) { accounts.challenges = [...accounts.challenges.filter(x => Date.parse(x.expiresAt) > Date.now()), c]; await saveAccounts(); },
    async consumeChallenge(nonce, now) {
      const c = accounts.challenges.find(x => x.nonce === nonce);
      if (!c) return null;
      accounts.challenges = accounts.challenges.filter(x => x.nonce !== nonce);
      await saveAccounts();
      return Date.parse(c.expiresAt) > now.getTime() ? c : null;
    },

    async listDrafts(creatorId) { return accounts.drafts.filter(d => d.creatorId === creatorId && !d.projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); },
    async getDraft(id) { return accounts.drafts.find(d => d.id === id) ?? null; },
    async addProviderCredits(provider, periods, delta) {
      const usage = accounts.providerUsage ??= {};
      const out: Record<string, number> = {};
      for (const p of periods) out[p] = usage[`${provider}|${p}`] = (usage[`${provider}|${p}`] ?? 0) + delta;
      if (delta) await saveAccounts();
      return out;
    },
    async saveDraft(d) { accounts.drafts = [...accounts.drafts.filter(x => x.id !== d.id), d]; await saveAccounts(); return d; },
    async deleteDraft(id) { accounts.drafts = accounts.drafts.filter(d => d.id !== id); await saveAccounts(); },

    async listMarketObjects(creatorId) { return accounts.marketObjects.filter(o => o.creatorId === creatorId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); },
    async getMarketObject(id) { return accounts.marketObjects.find(o => o.id === id) ?? null; },
    async saveMarketObject(o) { accounts.marketObjects = [...accounts.marketObjects.filter(x => x.id !== o.id), o]; await saveAccounts(); return o; },
    async deleteMarketObject(id) { accounts.marketObjects = accounts.marketObjects.filter(o => o.id !== id); await saveAccounts(); },

    async listModules(q) {
      const latest = new Map<string, ModuleVersion>();
      for (const m of accounts.modules) if ((latest.get(m.id)?.version ?? 0) < m.version) latest.set(m.id, m);
      const s = q.search?.toLowerCase();
      return [...latest.values()].filter(m => (!q.creatorId || m.creatorId === q.creatorId) && (!q.kind || m.kind === q.kind) && (!s || `${m.title} ${m.description}`.toLowerCase().includes(s)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, q.limit);
    },
    async getModuleVersion(id, version) { return accounts.modules.find(m => m.id === id && m.version === version) ?? null; },
    async listModuleVersions(id) { return accounts.modules.filter(m => m.id === id).sort((a, b) => a.version - b.version); },
    async insertModuleVersion(m) {
      if (accounts.modules.some(x => x.id === m.id && x.version === m.version)) throw new Error('Module version already exists');
      accounts.modules = [...accounts.modules, m];
      await saveAccounts();
      return m;
    },
  };
}
