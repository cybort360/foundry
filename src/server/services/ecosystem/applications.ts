// Applications: a stable identity (`/foundry/a/:slug`) over immutable versions. Every version is
// backed by an immutable publication record (`/foundry/p/:id`). Publishing never changes an
// earlier version: rollback publishes a new version with the earlier specification.
import {randomUUID} from 'node:crypto';
import {asV3, storedSources, storedSpecVersion, type CompiledApp, type StoredSpec} from '../../../core/app/index.ts';
import {capabilities, compareVersions, findSecrets, type Capabilities} from '../../../core/app/compare.ts';
import {AppError, badRequest, forbidden, notFound} from '../../errors.ts';
import {contentHash} from '../../hash.ts';
import {ConstraintError} from '../../persistence/repo.ts';
import type {Publication, Store} from '../../persistence/types.ts';
import {validatePublishable} from '../publications.ts';
import type {AccountService} from './accounts.ts';
import type {ProjectService} from './projects.ts';
import {CATEGORIES, LICENSES, REMIX_POLICIES, VISIBILITIES, creatorCards, isAdmin, now, oneOf, readableApp, requireActive, slugify, str, tagList, type Actor, type App, type License, type Version} from './common.ts';

const LICENSE_IDS = Object.keys(LICENSES) as License[];
export interface PublishOptions { visibility?: unknown; category?: unknown; tags?: unknown; remixPolicy?: unknown; license?: unknown; notes?: unknown; slug?: unknown }

export function createApplicationService(store: Store, deps: {accounts: AccountService; projects: ProjectService; compile: (spec: StoredSpec) => Promise<CompiledApp>; maxPublications: number}) {
  const {repo} = store;

  const bySlug = async (slug: string) => /^[a-z0-9-]{3,64}$/.test(slug) ? repo.get('applications', {slug}) : null;
  async function own(actor: Actor, slug: string): Promise<App> {
    const a = requireActive(actor, 'manage applications');
    const app = await bySlug(slug);
    if (!app || (app.ownerId !== a.id && !isAdmin(a))) throw notFound('Application not found');
    if (app.ownerId !== a.id) throw forbidden('Only the creator can change this application');
    return app;
  }
  async function version(app: App, n?: number): Promise<Version> {
    const v = await repo.get('applicationVersions', {applicationId: app.id, number: n ?? app.latestVersion});
    if (!v) throw notFound('Version not found');
    return v;
  }
  async function publicationOf(v: Version): Promise<Publication> {
    const p = await store.getPublication(v.publicationId);
    if (!p) throw new AppError(500, 'internal', 'Version record is missing its publication');
    return p;
  }

  async function uniqueSlug(wanted: string): Promise<string> {
    const base = slugify(wanted);
    for (let i = 1; i < 100; i++) {
      const s = i === 1 ? base : `${base.slice(0, 44)}-${i}`;
      if (!(await repo.get('applications', {slug: s}))) return s;
    }
    return `${base.slice(0, 36)}-${randomUUID().slice(0, 8)}`;
  }

  /** Validates, scans for credentials and stores an immutable publication + version row. */
  async function addVersion(app: App, spec: StoredSpec, actorId: string, notes: string, parent: string | null, rolledBackFrom: number | null) {
    if ((await store.countPublications()) >= deps.maxPublications) throw new AppError(507, 'storage_full', 'Publication limit reached');
    const pub: Publication = {id: randomUUID(), createdAt: now(), parent, spec, specVersion: storedSpecVersion(spec), contentHash: contentHash(spec), creatorId: actorId,
      // Application versions are reached through their application, so they stay out of the v0.2 community list.
      status: 'unlisted', attestation: null};
    await store.insertPublication(pub);
    const summary: Capabilities & {contentHash: string} = {...capabilities(asV3(spec)), contentHash: pub.contentHash};
    try {
      return await repo.tx(async tx => {
        const fresh = (await tx.get('applications', {id: app.id}))!;
        const number = fresh.latestVersion + 1;
        const v = await tx.insert('applicationVersions', {id: randomUUID(), applicationId: app.id, number, publicationId: pub.id, notes, summary, rolledBackFrom, createdBy: actorId, createdAt: pub.createdAt});
        const v3 = asV3(spec);
        await tx.update('applications', {id: app.id}, {latestVersion: number, title: v3.title, description: v3.description, sources: storedSources(spec), status: 'published', publishedAt: pub.createdAt, updatedAt: pub.createdAt});
        return v;
      });
    } catch (e) {
      if (e instanceof ConstraintError) throw new AppError(409, 'conflict', 'Another version was published at the same time; try again');
      throw e;
    }
  }

  function checkSecrets(spec: unknown) {
    const found = findSecrets(spec);
    if (found.length) throw new AppError(400, 'validation_failed', `This application contains what looks like a credential (${found[0]!.kind} at ${found[0]!.path}). Remove it before publishing.`, {details: found});
  }

  async function view(app: App, actor: Actor, n?: number) {
    const v = await version(app, n);
    const pub = await publicationOf(v);
    const [versions, cards, favourites, ratings, remixCount, publishedRemixes, runs, listing, origin] = await Promise.all([
      repo.find('applicationVersions', {applicationId: app.id}, {order: [['number', 'desc']]}),
      creatorCards(store, [app.ownerId]),
      repo.count('favourites', {applicationId: app.id}),
      repo.find('reviews', {applicationId: app.id, status: 'visible'}),
      repo.count('remixes', {sourceApplicationId: app.id}),
      repo.count('remixes', {sourceApplicationId: app.id, applicationId: {ne: null}}),
      repo.countBy('usageEvents', 'kind', {applicationId: app.id, createdAt: {gte: new Date(Date.now() - 30 * 86_400_000).toISOString()}}),
      repo.get('marketplaceListings', {itemType: 'template', itemId: app.id, status: 'active'}),
      repo.get('remixes', {applicationId: app.id}),
    ]);
    const source = origin ? await repo.get('applications', {id: origin.sourceApplicationId}) : null;
    const sourceOwner = source ? (await creatorCards(store, [source.ownerId])).get(source.ownerId) ?? null : null;
    const isOwner = !!actor && actor.id === app.ownerId;
    const [favourite, myReview, owned] = actor ? await Promise.all([
      repo.get('favourites', {userId: actor.id, applicationId: app.id}),
      repo.get('reviews', {userId: actor.id, applicationId: app.id}),
      listing ? repo.get('paymentRecords', {kind: 'purchase', listingId: listing.id, payerId: actor.id}) : null,
    ]) : [null, null, null];
    const remix = remixAvailability(app, actor, !!listing, !!owned);
    return {
      application: {id: app.id, slug: app.slug, title: app.title, description: app.description, category: app.category, tags: app.tags, sources: app.sources,
        visibility: app.visibility, status: app.status, remixPolicy: app.remixPolicy, license: app.license, licenseText: LICENSES[app.license as License] ?? '',
        latestVersion: app.latestVersion, featured: !!app.featuredAt, createdAt: app.createdAt, publishedAt: app.publishedAt, owner: cards.get(app.ownerId) ?? null},
      version: {number: v.number, latest: v.number === app.latestVersion, createdAt: v.createdAt, notes: v.notes, summary: v.summary, rolledBackFrom: v.rolledBackFrom, spec: pub.spec},
      versions: versions.map(x => ({number: x.number, createdAt: x.createdAt, notes: x.notes, rolledBackFrom: x.rolledBackFrom, contentHash: (x.summary as {contentHash?: string}).contentHash ?? null, publicationId: x.publicationId})),
      provenance: {publicationId: pub.id, contentHash: pub.contentHash, specVersion: pub.specVersion, attestation: pub.attestation, publishedAt: pub.createdAt},
      stats: {favourites, rating: {average: ratings.length ? Math.round(ratings.reduce((s, r) => s + r.rating, 0) / ratings.length * 10) / 10 : null, count: ratings.length},
        remixes: remixCount, publishedRemixes, views30d: runs.get('view') ?? 0, runs30d: runs.get('run') ?? 0},
      remix: {...remix, license: app.license, premium: listing ? {listingId: listing.id, priceMinor: listing.priceMinor, currency: listing.currency, network: listing.network, owned: !!owned} : null},
      origin: origin && source ? {slug: source.status === 'published' ? source.slug : null, title: source.title, version: origin.sourceVersion, owner: sourceOwner, license: origin.license} : null,
      viewer: {isOwner, isAdmin: isAdmin(actor), favourite: !!favourite, review: myReview ? {rating: myReview.rating, body: myReview.body} : null, canReview: !!actor && !isOwner && actor.status === 'active'},
    };
  }

  function remixAvailability(app: App, actor: Actor, premium: boolean, owned: boolean): {allowed: boolean; reason: string | null} {
    if (app.status !== 'published' && !(actor && actor.id === app.ownerId)) return {allowed: false, reason: 'This application is not published'};
    if (actor && actor.id === app.ownerId) return {allowed: true, reason: null};
    if (app.remixPolicy !== 'open' || app.license === 'ALL-RIGHTS-RESERVED') return {allowed: false, reason: 'The creator does not allow remixing'};
    if (premium && !owned) return {allowed: false, reason: 'Premium template: remixing requires a (devnet demonstration) purchase'};
    if (!actor) return {allowed: true, reason: 'Sign in to remix'};
    return {allowed: true, reason: null};
  }

  return {
    bySlug, own, view, version, publicationOf,

    /** Publishes the project's draft as a new version (creating the application the first time). */
    async publish(actor: Actor, projectId: string, opts: PublishOptions) {
      const a = requireActive(actor, 'publish');
      const {project} = await deps.projects.access(a, projectId, 'own');
      const draft = await store.getDraft(projectId);
      if (!draft) throw notFound('Project has no draft');
      checkSecrets(draft.spec);
      const spec = await validatePublishable(draft.spec, deps.compile);
      const notes = str(opts.notes, 'release notes', 500, 0, '');
      const remix = await repo.get('remixes', {projectId});
      let app = project.applicationId ? await repo.get('applications', {id: project.applicationId}) : null;
      if (app?.status === 'removed') throw forbidden('This application was removed by moderation and cannot be republished');
      if (!app) {
        const profile = await deps.accounts.profile(a.id);
        const t = now();
        const v3 = asV3(spec);
        // A remix inherits its source's license when that license requires it (share-alike).
        const inherited = remix?.license === 'CC-BY-SA-4.0' ? 'CC-BY-SA-4.0' : null;
        const license = inherited ?? oneOf(opts.license, LICENSE_IDS, 'license', profile.defaultLicense as License);
        if (inherited && opts.license !== undefined && opts.license !== inherited) throw badRequest('This remix keeps its source\'s CC-BY-SA-4.0 license');
        const slug = opts.slug === undefined ? await uniqueSlug(v3.title) : str(opts.slug, 'slug', 64, 3);
        if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(slug)) throw badRequest('Slugs use 3–64 lowercase letters, digits and dashes');
        try {
          app = await repo.insert('applications', {id: randomUUID(), slug, projectId, ownerId: a.id, title: v3.title, description: v3.description,
            category: oneOf(opts.category, CATEGORIES, 'category', 'other'), tags: opts.tags === undefined ? v3.meta.tags.map(x => x.toLowerCase()).slice(0, 6) : tagList(opts.tags),
            sources: storedSources(spec), visibility: oneOf(opts.visibility, VISIBILITIES, 'visibility', 'public'), status: 'published',
            remixPolicy: oneOf(opts.remixPolicy, REMIX_POLICIES, 'remix policy', 'open'), license, latestVersion: 0, featuredAt: null, createdAt: t, updatedAt: t, publishedAt: t});
        } catch (e) { if (e instanceof ConstraintError) throw new AppError(409, 'conflict', 'That URL name is taken'); throw e; }
        await repo.update('projects', {id: projectId}, {applicationId: app.id, updatedAt: t});
        if (remix) await repo.update('remixes', {id: remix.id}, {applicationId: app.id});
      } else {
        const patch = metadataPatch(opts);
        if (Object.keys(patch).length) app = (await repo.update('applications', {id: app.id}, patch))[0]!;
      }
      const v = await addVersion(app, spec, a.id, notes, remix?.sourcePublicationId ?? null, null);
      const fresh = (await repo.get('applications', {id: app.id}))!;
      return {application: {slug: fresh.slug, latestVersion: fresh.latestVersion, visibility: fresh.visibility, status: fresh.status}, version: {number: v.number, publicationId: v.publicationId}};
    },

    async metadata(actor: Actor, slug: string, body: PublishOptions) {
      const app = await own(actor, slug);
      const patch = metadataPatch(body);
      return (await repo.update('applications', {id: app.id}, {...patch, updatedAt: now()}))[0]!;
    },

    /** Restores an earlier version by publishing it again as the newest version. */
    async rollback(actor: Actor, slug: string, to: unknown) {
      const app = await own(actor, slug);
      if (app.status === 'removed') throw forbidden('Removed by moderation');
      if (!Number.isInteger(to) || (to as number) < 1 || (to as number) >= app.latestVersion) throw badRequest('Choose an earlier version to restore');
      const old = await version(app, to as number);
      const pub = await publicationOf(old);
      const v = await addVersion(app, pub.spec, actor!.id, `Restored version ${to}`, pub.parent, to as number);
      return {number: v.number, rolledBackFrom: to};
    },

    async setPublished(actor: Actor, slug: string, published: boolean) {
      const app = await own(actor, slug);
      if (app.status === 'removed') throw forbidden('Removed by moderation');
      return (await repo.update('applications', {id: app.id}, {status: published ? 'published' : 'unpublished', updatedAt: now()}))[0]!;
    },

    async compare(actor: Actor, slug: string, from: number, to: number) {
      const app = readableApp(await bySlug(slug), actor);
      const [a, b] = await Promise.all([version(app, from), version(app, to)]);
      const [pa, pb] = await Promise.all([publicationOf(a), publicationOf(b)]);
      return {from, to, sameContent: pa.contentHash === pb.contentHash, changes: compareVersions(asV3(pa.spec), asV3(pb.spec))};
    },

    /**
     * Creates an editable copy of a published version in the actor's personal workspace. Only the
     * published, immutable specification is copied: never the creator's draft, saved objects or
     * account data. The copy records its source for attribution.
     */
    async remix(actor: Actor, slug: string, n?: number) {
      const a = requireActive(actor, 'remix');
      const app = readableApp(await bySlug(slug), a);
      const listing = await repo.get('marketplaceListings', {itemType: 'template', itemId: app.id, status: 'active'});
      const owned = listing ? !!(await repo.get('paymentRecords', {kind: 'purchase', listingId: listing.id, payerId: a.id})) : false;
      const availability = remixAvailability(app, a, !!listing, owned);
      if (!availability.allowed) throw forbidden(availability.reason ?? 'Remixing is not allowed');
      const v = await version(app, n);
      const pub = await publicationOf(v);
      checkSecrets(pub.spec);
      const spec = structuredClone(asV3(pub.spec)) as unknown as Record<string, unknown>;
      // Module dependencies must resolve to published module versions (no private dependencies).
      const compiled = await deps.compile(spec as never);
      if (!compiled.ok) throw new AppError(409, 'conflict', 'This version depends on modules that are no longer available');
      spec.title = `${String(spec.title).slice(0, 63)} remix`;
      spec.author = a.displayName.slice(0, 40);
      const created = await deps.projects.create(a, {spec});
      await repo.insert('remixes', {id: randomUUID(), sourceApplicationId: app.id, sourceVersion: v.number, sourcePublicationId: pub.id, sourceCreatorId: app.ownerId,
        license: app.license, projectId: created.project.id, applicationId: null, createdBy: a.id, createdAt: now()});
      if (a.id !== app.ownerId) await repo.insert('usageEvents', {id: randomUUID(), applicationId: app.id, version: v.number, kind: 'remix', userId: a.id, visitor: `user:${a.id}`, createdAt: now()});
      return {project: created.project, source: {slug: app.slug, version: v.number}};
    },

    /** Ancestors (nearest first) and the tree of published remixes below an application. */
    async family(actor: Actor, slug: string) {
      const app = readableApp(await bySlug(slug), actor);
      const node = async (x: App) => ({slug: x.slug, title: x.title, latestVersion: x.latestVersion, owner: (await creatorCards(store, [x.ownerId])).get(x.ownerId) ?? null});
      const ancestors: (Awaited<ReturnType<typeof node>> & {version: number})[] = [];
      let cursor: App | null = app;
      for (let i = 0; cursor && i < 20; i++) {
        const link: Awaited<ReturnType<typeof repo.get<'remixes'>>> = await repo.get('remixes', {applicationId: cursor.id});
        if (!link) break;
        const parent: App | null = await repo.get('applications', {id: link.sourceApplicationId});
        if (!parent) break;
        if (parent.status === 'published') ancestors.push({...await node(parent), version: link.sourceVersion});
        else ancestors.push({slug: '', title: 'Unpublished application', latestVersion: 0, owner: null, version: link.sourceVersion});
        cursor = parent;
      }
      type Tree = Awaited<ReturnType<typeof node>> & {fromVersion: number; children: Tree[]};
      let budget = 200;
      const descend = async (id: string, depth: number): Promise<Tree[]> => {
        if (depth > 6 || budget <= 0) return [];
        const links = await repo.find('remixes', {sourceApplicationId: id, applicationId: {ne: null}}, {order: [['createdAt', 'asc']]});
        const apps = await repo.find('applications', {id: links.map(l => l.applicationId!), status: 'published', visibility: 'public'});
        const out: Tree[] = [];
        for (const l of links) {
          const child = apps.find(x => x.id === l.applicationId);
          if (!child || budget-- <= 0) continue;
          out.push({...await node(child), fromVersion: l.sourceVersion, children: await descend(child.id, depth + 1)});
        }
        return out;
      };
      return {root: {...await node(app)}, ancestors, children: await descend(app.id, 1)};
    },

    // ── Moderation ──
    async setRemoved(actor: Actor, slug: string, removed: boolean) {
      if (!isAdmin(actor)) throw forbidden();
      const app = await bySlug(slug);
      if (!app) throw notFound('Application not found');
      if (!removed && app.status !== 'removed') throw badRequest('Application is not removed');
      return (await repo.update('applications', {id: app.id}, {status: removed ? 'removed' : 'unpublished', updatedAt: now()}))[0]!;
    },
    async setFeatured(actor: Actor, slug: string, featured: boolean) {
      if (!isAdmin(actor)) throw forbidden();
      const app = await bySlug(slug);
      if (!app || app.status !== 'published' || app.visibility !== 'public') throw notFound('Only published public applications can be featured');
      return (await repo.update('applications', {id: app.id}, {featuredAt: featured ? now() : null}))[0]!;
    },

    /** Whether a publication belongs to an application that the actor may not currently read. */
    async hiddenPublication(publicationId: string, actor: Actor): Promise<string | null> {
      const v = await repo.get('applicationVersions', {publicationId});
      if (!v) return null;
      const app = await repo.get('applications', {id: v.applicationId});
      try { readableApp(app, actor); return null; } catch (e) { return (e as Error).message; }
    },
  };
}
export type ApplicationService = ReturnType<typeof createApplicationService>;

function metadataPatch(body: PublishOptions): Partial<App> {
  const patch: Partial<App> = {};
  if (body.visibility !== undefined) patch.visibility = oneOf(body.visibility, VISIBILITIES, 'visibility');
  if (body.category !== undefined) patch.category = oneOf(body.category, CATEGORIES, 'category');
  if (body.tags !== undefined) patch.tags = tagList(body.tags);
  if (body.remixPolicy !== undefined) patch.remixPolicy = oneOf(body.remixPolicy, REMIX_POLICIES, 'remix policy');
  if (body.license !== undefined) patch.license = oneOf(body.license, LICENSE_IDS, 'license');
  return patch;
}
