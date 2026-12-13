// Assembles the creator ecosystem services over one store.
import {randomUUID} from 'node:crypto';
import {COMPONENT_TYPES, type CompiledApp, type StoredSpec} from '../../../core/app/index.ts';
import {findSecrets} from '../../../core/app/compare.ts';
import {AppError, badRequest, notFound} from '../../errors.ts';
import type {Store} from '../../persistence/types.ts';
import {createAccountService} from './accounts.ts';
import {createApplicationService} from './applications.ts';
import {createCommerceService, type MarketplaceMode} from './commerce.ts';
import {createCommunityService} from './community.ts';
import {creatorCards, now, oneOf, requireActive, str, type Actor} from './common.ts';
import {createDiscoveryService} from './discovery.ts';
import {createProjectService} from './projects.ts';

export interface EcosystemOptions { compile: (spec: StoredSpec) => Promise<CompiledApp>; maxPublications: number; marketplaceMode: MarketplaceMode }

export function createEcosystem(store: Store, opts: EcosystemOptions) {
  const accounts = createAccountService(store);
  const projects = createProjectService(store, accounts);
  const apps = createApplicationService(store, {accounts, projects, compile: opts.compile, maxPublications: opts.maxPublications});
  const community = createCommunityService(store, {apps, accounts});
  const discovery = createDiscoveryService(store);
  const commerce = createCommerceService(store, {mode: opts.marketplaceMode, accounts});
  const components = createComponentService(store);
  return {accounts, projects, apps, community, discovery, commerce, components};
}
export type Ecosystem = ReturnType<typeof createEcosystem>;

const KNOWN = new Set([...COMPONENT_TYPES.keys()]);

/** Checks a reusable component subtree: known component types, unique ids, bounded size, no credentials. */
export function checkComponentTree(def: unknown): void {
  if (JSON.stringify(def ?? null).length > 16_000) throw badRequest('Component definitions are limited to 16 KB');
  const ids = new Set<string>();
  let count = 0;
  const walk = (c: unknown, depth: number) => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw badRequest('Each component must be an object');
    const o = c as Record<string, unknown>;
    if (depth > 8 || ++count > 60) throw badRequest('Components can nest 8 levels and hold 60 components');
    if (typeof o.type !== 'string' || !KNOWN.has(o.type)) throw badRequest(`Unknown component type "${String(o.type)}"`);
    if (typeof o.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(o.id) || ids.has(o.id)) throw badRequest('Each component needs a unique id');
    ids.add(o.id);
    for (const k of (o.children ?? []) as unknown[]) walk(k, depth + 1);
    for (const t of (o.tabs ?? []) as {children?: unknown[]}[]) for (const k of t.children ?? []) walk(k, depth + 1);
  };
  walk(def, 0);
  const secrets = findSecrets(def);
  if (secrets.length) throw new AppError(400, 'validation_failed', `Component contains what looks like a credential (${secrets[0]!.kind})`);
}

function createComponentService(store: Store) {
  const {repo} = store;
  return {
    async list(actor: Actor, mine: boolean) {
      if (mine) { const a = requireActive(actor, 'see your components'); return repo.find('reusableComponents', {creatorId: a.id}, {order: [['updatedAt', 'desc']]}); }
      const rows = await repo.find('reusableComponents', {visibility: 'public'}, {order: [['updatedAt', 'desc']], limit: 100});
      const people = await creatorCards(store, rows.map(r => r.creatorId));
      return rows.map(r => ({...r, creator: people.get(r.creatorId) ?? null}));
    },
    async get(actor: Actor, id: string) {
      const c = /^[0-9a-f-]{36}$/i.test(id) ? await repo.get('reusableComponents', {id}) : null;
      if (!c || (c.visibility !== 'public' && c.creatorId !== actor?.id)) throw notFound('Component not found');
      return c;
    },
    async save(actor: Actor, body: Record<string, unknown>) {
      const a = requireActive(actor, 'save components');
      checkComponentTree(body.definition);
      const t = now();
      const fields = {title: str(body.title, 'title', 60, 1), description: str(body.description, 'description', 300, 0, ''), definition: body.definition as object,
        visibility: oneOf(body.visibility, ['private', 'public'] as const, 'visibility', 'private'), updatedAt: t};
      if (typeof body.id === 'string') {
        const existing = await repo.get('reusableComponents', {id: body.id});
        if (!existing || existing.creatorId !== a.id) throw notFound('Component not found');
        return (await repo.update('reusableComponents', {id: body.id}, fields))[0]!;
      }
      if ((await repo.count('reusableComponents', {creatorId: a.id})) >= 100) throw new AppError(409, 'conflict', 'Component limit reached (100)');
      return repo.insert('reusableComponents', {id: randomUUID(), creatorId: a.id, createdAt: t, ...fields});
    },
    async remove(actor: Actor, id: string) {
      const a = requireActive(actor, 'delete components');
      const c = await repo.get('reusableComponents', {id});
      if (!c || c.creatorId !== a.id) throw notFound('Component not found');
      await repo.remove('reusableComponents', {id});
      await repo.remove('marketplaceListings', {itemType: 'component', itemId: id});
      return {ok: true};
    },
  };
}
