// Reusable modules: immutable, numbered versions of validated transformations, Market Objects,
// application fragments and layouts. Apps pin a module version; a new version never changes an
// app that already uses an older one. Saving validates the definition structurally, resolves its
// own module references (rejecting cycles and deep nesting), and compiles it with typed inputs.
import {randomUUID} from 'node:crypto';
import {checkModule, compileStored, moduleRefs, parseModule, resolveModules, ModuleError, MODULE_KINDS, asV3, type CompiledApp, type ModuleDefinition, type ModuleRef, type ModuleSet, type StoredSpec} from '../../core/app/index.ts';
import {SpecError} from '../../core/spec/common.ts';
import {AppError, badRequest, notFound, unauthenticated} from '../errors.ts';
import {contentHash} from '../hash.ts';
import {can, type Actor, type PolicyOptions} from '../auth/policy.ts';
import type {ModuleVersion, Store} from '../persistence/types.ts';

export interface ModuleSummary { id: string; version: number; kind: string; title: string; description: string; creatorId: string | null; contentHash: string; createdAt: string; ports: {name: string; label: string; kind: string}[]; outputs: {name: string; label: string}[] }
export interface ModuleDependency { id: string; version: number; title: string; kind: string; depth: number; latest: number }

export const MAX_MODULES_PER_CREATOR = 100;
const MAX_VERSIONS = 200;

const summary = (m: ModuleVersion): ModuleSummary => {
  const d = m.definition as ModuleDefinition;
  return {id: m.id, version: m.version, kind: m.kind, title: m.title, description: m.description, creatorId: m.creatorId, contentHash: m.contentHash, createdAt: m.createdAt,
    ports: (d.ports ?? []).map(p => ({name: p.name, label: p.label, kind: p.kind})), outputs: (d.outputs ?? []).map(o => ({name: o.name, label: o.label}))};
};

export function createModuleService(store: Store, policy: PolicyOptions) {
  /** Fetches a definition for resolution; unknown references resolve to undefined. */
  const fetchDef = async (r: ModuleRef) => (await store.getModuleVersion(r.id, r.version))?.definition;

  /** Every module version an app or module uses, transitively. Throws 400 on cycles or missing versions. */
  async function resolve(nodes: Parameters<typeof resolveModules>[0], self?: string): Promise<Map<string, ModuleDefinition>> {
    try { return await resolveModules(nodes, fetchDef, self); }
    catch (e) { if (e instanceof ModuleError) throw new AppError(400, 'validation_failed', e.message, {details: [{severity: 'error', path: 'graph', message: e.message}]}); throw e; }
  }

  return {
    resolve,

    /** Compiles a stored spec with its modules (used by validation and publishing). */
    async compile(spec: StoredSpec): Promise<CompiledApp> {
      const v3 = asV3(spec);
      return compileStored(spec, moduleRefs(v3.graph).length ? await resolve(v3.graph) : new Map());
    },

    async list(q: {limit?: number; creatorId?: string; kind?: string; search?: string}) {
      const kind = q.kind && (MODULE_KINDS as readonly string[]).includes(q.kind) ? q.kind : undefined;
      return (await store.listModules({limit: Math.min(Math.max(q.limit ?? 50, 1), 100), ...(q.creatorId ? {creatorId: q.creatorId} : {}), ...(kind ? {kind} : {}), ...(q.search ? {search: q.search.slice(0, 80)} : {})})).map(summary);
    },

    async versions(id: string) {
      const list = await store.listModuleVersions(id);
      if (!list.length) throw notFound('Module not found');
      return list.map(summary);
    },

    async get(id: string, version: number) {
      const m = Number.isInteger(version) && version >= 1 ? await store.getModuleVersion(id, version) : null;
      if (!m) throw notFound('Module version not found');
      return {...summary(m), definition: m.definition};
    },

    /** Transitive dependencies of one version, with each dependency's latest version (to show upgrades). */
    async dependencies(id: string, version: number): Promise<ModuleDependency[]> {
      const root = await store.getModuleVersion(id, version);
      if (!root) throw notFound('Module version not found');
      const out: ModuleDependency[] = [], seen = new Set<string>();
      const walk = async (def: ModuleDefinition, depth: number) => {
        for (const r of moduleRefs(def.graph)) {
          const key = `${r.id}@${r.version}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const m = await store.getModuleVersion(r.id, r.version);
          const all = await store.listModuleVersions(r.id);
          out.push({id: r.id, version: r.version, title: m?.title ?? '(missing)', kind: m?.kind ?? 'transform', depth, latest: all.at(-1)?.version ?? r.version});
          if (m && depth < 4) await walk(m.definition as ModuleDefinition, depth + 1);
        }
      };
      await walk(root.definition as ModuleDefinition, 1);
      return out;
    },

    /** Saves a new module (no id) or a new version of the caller's module. Identical content is not re-versioned. */
    async save(actor: Actor, body: {id?: unknown; definition?: unknown}): Promise<{module: ModuleSummary; created: boolean}> {
      if (!can(actor, {type: 'publish'}, policy) || !actor) throw unauthenticated('Sign in with a Solana wallet to save modules');
      let def: ModuleDefinition;
      try { def = parseModule(body.definition); }
      catch (e) { if (e instanceof SpecError) throw new AppError(400, 'validation_failed', e.message, {details: e.issues.map(i => ({severity: 'error', ...i}))}); throw e; }
      let id: string, existing: ModuleVersion[] = [];
      if (body.id !== undefined) {
        if (typeof body.id !== 'string') throw badRequest('Invalid module id');
        existing = await store.listModuleVersions(body.id);
        if (!existing.length || existing[0]!.creatorId !== actor.id) throw notFound('Module not found');
        if (existing.length >= MAX_VERSIONS) throw new AppError(409, 'conflict', `Version limit reached (${MAX_VERSIONS})`);
        if (existing.at(-1)!.kind !== def.kind) throw badRequest(`A new version must keep the kind "${existing.at(-1)!.kind}"`);
        id = body.id;
      } else {
        if ((await store.listModules({limit: MAX_MODULES_PER_CREATOR + 1, creatorId: actor.id})).length >= MAX_MODULES_PER_CREATOR) throw new AppError(409, 'conflict', `Module limit reached (${MAX_MODULES_PER_CREATOR})`);
        id = randomUUID();
      }
      const deps: ModuleSet = await resolve(def.graph, id);
      const errors = checkModule(def, deps);
      if (errors.length) throw new AppError(400, 'validation_failed', errors[0]!.message, {details: errors});
      const hash = contentHash(def), latest = existing.at(-1);
      if (latest && latest.contentHash === hash) return {module: summary(latest), created: false};
      const record: ModuleVersion = {id, version: (latest?.version ?? 0) + 1, creatorId: actor.id, kind: def.kind, title: def.title, description: def.description, definition: def, contentHash: hash, createdAt: new Date().toISOString()};
      await store.insertModuleVersion(record);
      return {module: summary(record), created: true};
    },
  };
}
export type ModuleService = ReturnType<typeof createModuleService>;
