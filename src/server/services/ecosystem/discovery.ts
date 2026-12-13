// Discovery and creator analytics. Every ranking is computed from recorded rows (usage events,
// favourites, reviews, remixes); nothing is estimated or seeded. Applications with no recorded
// activity simply do not appear in activity-based lists.
import type {Store} from '../../persistence/types.ts';
import {CATEGORIES, CATEGORY_LABEL, creatorCards, daysAgo, requireActive, type Actor, type App} from './common.ts';

/** Event weights for trending: a run counts more than a view; remixes and favourites more still. */
export const TRENDING_WEIGHTS = {view: 1, run: 3, favourite: 4, remix: 5} as const;
export const TRENDING_DAYS = 7;
/** Half-life of an event's contribution to trending, in days. */
export const TRENDING_HALF_LIFE_DAYS = 2;

/** Trending score of a set of events at time `at`: Σ weight × 0.5^(age / half-life). */
export function trendingScore(events: {kind: string; createdAt: string}[], at = Date.now()): number {
  let s = 0;
  for (const e of events) {
    const w = TRENDING_WEIGHTS[e.kind as keyof typeof TRENDING_WEIGHTS] ?? 0;
    const age = Math.max(0, (at - Date.parse(e.createdAt)) / 86_400_000);
    s += w * 0.5 ** (age / TRENDING_HALF_LIFE_DAYS);
  }
  return Math.round(s * 100) / 100;
}

export const SORTS = ['trending', 'recent', 'rating', 'remixed', 'favourites'] as const;
export type Sort = (typeof SORTS)[number];
export interface ListQuery { q?: string; category?: string; source?: string; creatorId?: string; remixable?: boolean; sort?: Sort; slugs?: string[]; limit?: number; offset?: number }

export function createDiscoveryService(store: Store) {
  const {repo} = store;

  /** Published, public applications whose creator account is active. */
  async function publicApps(where: Partial<Record<keyof App, unknown>> = {}): Promise<App[]> {
    const apps = await repo.find('applications', {...where, status: 'published', visibility: 'public'} as never, {order: [['publishedAt', 'desc']], limit: 5000});
    const owners = await store.getCreators([...new Set(apps.map(a => a.ownerId))]);
    return apps.filter(a => owners.get(a.ownerId)?.status === 'active');
  }

  async function stats(apps: App[]) {
    const ids = apps.map(a => a.id);
    const [favourites, remixes, reviews, events] = await Promise.all([
      repo.countBy('favourites', 'applicationId', {applicationId: ids}),
      repo.countBy('remixes', 'sourceApplicationId', {sourceApplicationId: ids}),
      repo.find('reviews', {applicationId: ids, status: 'visible'}),
      repo.find('usageEvents', {applicationId: ids, createdAt: {gte: daysAgo(TRENDING_DAYS)}}),
    ]);
    const out = new Map<string, {favourites: number; remixes: number; rating: {average: number | null; count: number}; runs7d: number; trending: number}>();
    for (const a of apps) {
      const r = reviews.filter(x => x.applicationId === a.id);
      const ev = events.filter(e => e.applicationId === a.id && e.userId !== a.ownerId);
      out.set(a.id, {favourites: favourites.get(a.id) ?? 0, remixes: remixes.get(a.id) ?? 0,
        rating: {average: r.length ? Math.round(r.reduce((s, x) => s + x.rating, 0) / r.length * 10) / 10 : null, count: r.length},
        runs7d: ev.filter(e => e.kind === 'run').length, trending: trendingScore(ev)});
    }
    return out;
  }

  /** What each application's latest version is built from (stored at publish time), for structural covers. */
  async function blueprints(apps: App[]) {
    const out = new Map<string, {componentTypes: string[]; nodes: number; components: number; inputs: number}>();
    if (!apps.length) return out;
    const versions = await repo.find('applicationVersions', {applicationId: apps.map(a => a.id)});
    for (const a of apps) {
      const v = versions.find(x => x.applicationId === a.id && x.number === a.latestVersion);
      const sm = (v?.summary ?? {}) as {componentTypes?: string[]; nodes?: number; components?: number; inputs?: number};
      out.set(a.id, {componentTypes: sm.componentTypes ?? [], nodes: sm.nodes ?? 0, components: sm.components ?? 0, inputs: sm.inputs ?? 0});
    }
    return out;
  }

  async function cards(apps: App[]) {
    const [s, people, bp] = await Promise.all([stats(apps), creatorCards(store, apps.map(a => a.ownerId)), blueprints(apps)]);
    return apps.map(a => ({blueprint: bp.get(a.id)!, id: a.id, slug: a.slug, title: a.title, description: a.description, category: a.category, tags: a.tags, sources: a.sources, remixPolicy: a.remixPolicy,
      license: a.license, latestVersion: a.latestVersion, publishedAt: a.publishedAt, featured: !!a.featuredAt, owner: people.get(a.ownerId) ?? null, stats: s.get(a.id)!}));
  }
  type Card = Awaited<ReturnType<typeof cards>>[number];

  function order(list: Card[], sort: Sort): Card[] {
    const by = (f: (c: Card) => number) => [...list].sort((a, b) => f(b) - f(a) || b.publishedAt.localeCompare(a.publishedAt));
    switch (sort) {
      case 'recent': return list;
      case 'trending': return by(c => c.stats.trending).filter(c => c.stats.trending > 0);
      case 'rating': return by(c => (c.stats.rating.average ?? 0) * 1000 + c.stats.rating.count).filter(c => c.stats.rating.count > 0);
      case 'remixed': return by(c => c.stats.remixes).filter(c => c.stats.remixes > 0);
      case 'favourites': return by(c => c.stats.favourites).filter(c => c.stats.favourites > 0);
    }
  }

  async function list(q: ListQuery) {
    let apps = await publicApps({...(q.category ? {category: q.category} : {}), ...(q.creatorId ? {ownerId: q.creatorId} : {}), ...(q.remixable ? {remixPolicy: 'open'} : {}), ...(q.slugs ? {slug: q.slugs} : {})});
    if (q.source) apps = apps.filter(a => a.sources.includes(q.source!));
    if (q.remixable) apps = apps.filter(a => a.license !== 'ALL-RIGHTS-RESERVED');
    if (q.q) {
      const t = q.q.toLowerCase();
      const owners = await creatorCards(store, apps.map(a => a.ownerId));
      apps = apps.filter(a => [a.title, a.description, a.category, ...a.tags, owners.get(a.ownerId)?.displayName ?? '', owners.get(a.ownerId)?.handle ?? ''].some(s => s.toLowerCase().includes(t)));
    }
    const sorted = order(await cards(apps), q.sort ?? 'recent');
    const offset = q.offset ?? 0, limit = q.limit ?? 24;
    return {items: sorted.slice(offset, offset + limit), total: sorted.length, hasMore: sorted.length > offset + limit};
  }

  return {
    list, cards, publicApps,

    /** Every discovery section in one response. */
    async home(actor: Actor) {
      const all = await cards(await publicApps());
      const featured = all.filter(c => c.featured);
      const staffCollections = await repo.find('collections', {kind: 'staff', visibility: 'public'}, {order: [['updatedAt', 'desc']], limit: 4});
      const staff = await Promise.all(staffCollections.map(async c => {
        const items = await repo.find('collectionItems', {collectionId: c.id}, {order: [['position', 'asc']], limit: 8});
        return {id: c.id, title: c.title, description: c.description, applications: items.map(i => all.find(x => x.id === i.applicationId)).filter(Boolean) as Card[]};
      }));
      const categories = CATEGORIES.map(id => ({id, label: CATEGORY_LABEL[id], count: all.filter(c => c.category === id).length}));
      const creatorCollections = await repo.find('collections', {kind: 'creator', visibility: 'public'}, {order: [['updatedAt', 'desc']], limit: 6});
      const collectionOwners = await creatorCards(store, creatorCollections.map(c => c.ownerId));
      let recentlyViewed: Card[] = [], favourites: Card[] = [];
      if (actor) {
        const views = await repo.find('usageEvents', {userId: actor.id, kind: ['view', 'run']}, {order: [['createdAt', 'desc']], limit: 200});
        const seen = [...new Set(views.map(v => v.applicationId))].slice(0, 8);
        recentlyViewed = seen.map(id => all.find(c => c.id === id)).filter(Boolean) as Card[];
        const favs = await repo.find('favourites', {userId: actor.id}, {order: [['createdAt', 'desc']], limit: 12});
        favourites = favs.map(f => all.find(c => c.id === f.applicationId)).filter(Boolean) as Card[];
      }
      return {
        total: all.length,
        featured: featured.slice(0, 6),
        trending: order(all, 'trending').slice(0, 6),
        recent: all.slice(0, 6),
        topRated: order(all, 'rating').slice(0, 6),
        staff, categories,
        collections: creatorCollections.map(c => ({id: c.id, title: c.title, description: c.description, owner: collectionOwners.get(c.ownerId) ?? null})),
        recentlyViewed, favourites,
      };
    },

    /** The creator dashboard: projects, applications with recorded usage, history, remixes, earnings. */
    async dashboard(actor: Actor) {
      const a = requireActive(actor, 'see your dashboard');
      const apps = await repo.find('applications', {ownerId: a.id}, {order: [['updatedAt', 'desc']]});
      const ids = apps.map(x => x.id);
      const since30 = daysAgo(30);
      const [events, versions, remixes, favourites, reviews, payments] = await Promise.all([
        repo.find('usageEvents', {applicationId: ids, createdAt: {gte: since30}}),
        repo.find('applicationVersions', {applicationId: ids}, {order: [['createdAt', 'desc']], limit: 100}),
        repo.find('remixes', {sourceApplicationId: ids}, {order: [['createdAt', 'desc']], limit: 200}),
        repo.countBy('favourites', 'applicationId', {applicationId: ids}),
        repo.find('reviews', {applicationId: ids, status: 'visible'}),
        repo.find('paymentRecords', {payeeId: a.id}, {order: [['createdAt', 'desc']], limit: 100}),
      ]);
      const remixApps = await repo.find('applications', {id: remixes.flatMap(r => r.applicationId ? [r.applicationId] : [])});
      const remixers = await creatorCards(store, remixes.map(r => r.createdBy));
      const days = [...Array(30)].map((_, i) => new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10));
      const appStats = apps.map(x => {
        const ev = events.filter(e => e.applicationId === x.id);
        const r = reviews.filter(y => y.applicationId === x.id);
        return {slug: x.slug, title: x.title, status: x.status, visibility: x.visibility, latestVersion: x.latestVersion, publishedAt: x.publishedAt, remixPolicy: x.remixPolicy, license: x.license, featured: !!x.featuredAt,
          views30d: ev.filter(e => e.kind === 'view').length, runs30d: ev.filter(e => e.kind === 'run').length, visitors30d: new Set(ev.map(e => e.visitor)).size,
          favourites: favourites.get(x.id) ?? 0, remixes: remixes.filter(y => y.sourceApplicationId === x.id).length,
          rating: {average: r.length ? Math.round(r.reduce((s, y) => s + y.rating, 0) / r.length * 10) / 10 : null, count: r.length},
          daily: days.map(d => ({day: d, views: ev.filter(e => e.kind === 'view' && e.createdAt.startsWith(d)).length, runs: ev.filter(e => e.kind === 'run' && e.createdAt.startsWith(d)).length}))};
      });
      const titles = new Map(apps.map(x => [x.id, x]));
      return {
        applications: appStats,
        history: versions.map(v => ({slug: titles.get(v.applicationId)?.slug, title: titles.get(v.applicationId)?.title, number: v.number, createdAt: v.createdAt, notes: v.notes, rolledBackFrom: v.rolledBackFrom, publicationId: v.publicationId})),
        remixes: remixes.slice(0, 30).map(r => {
          const child = r.applicationId ? remixApps.find(x => x.id === r.applicationId) : null;
          return {source: titles.get(r.sourceApplicationId)?.slug, sourceVersion: r.sourceVersion, by: r.createdBy ? remixers.get(r.createdBy) ?? null : null, createdAt: r.createdAt,
            published: child && child.status === 'published' && child.visibility === 'public' ? {slug: child.slug, title: child.title} : null};
        }),
        totals: {applications: apps.length, published: apps.filter(x => x.status === 'published').length, views30d: appStats.reduce((s, x) => s + x.views30d, 0),
          runs30d: appStats.reduce((s, x) => s + x.runs30d, 0), favourites: appStats.reduce((s, x) => s + x.favourites, 0), remixes: remixes.length},
        earnings: {records: payments.map(p => ({kind: p.kind, amountMinor: p.amountMinor, creatorShareMinor: p.creatorShareMinor, currency: p.currency, network: p.network, status: p.status, createdAt: p.createdAt})),
          creatorShareMinor: payments.reduce((s, p) => s + p.creatorShareMinor, 0), currency: 'USDC', network: 'devnet', simulated: true},
      };
    },
  };
}
