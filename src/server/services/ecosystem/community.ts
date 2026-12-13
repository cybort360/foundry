// Community: favourites, reviews, comments, recorded usage, collections, reports and moderation.
import {randomUUID} from 'node:crypto';
import {AppError, badRequest, forbidden, notFound} from '../../errors.ts';
import {sha256Hex, randomToken} from '../../hash.ts';
import {ConstraintError, type Row} from '../../persistence/repo.ts';
import type {Store} from '../../persistence/types.ts';
import type {AccountService} from './accounts.ts';
import type {ApplicationService} from './applications.ts';
import {creatorCards, discoverable, isAdmin, now, oneOf, readableApp, requireActive, str, type Actor} from './common.ts';

export const REPORT_REASONS = ['spam', 'abuse', 'misleading', 'copyright', 'malicious', 'other'] as const;
export const REPORT_TARGETS = ['application', 'comment', 'review', 'user'] as const;
/** Repeat events from the same visitor within this window are not counted again. */
export const USAGE_DEDUP_MS = 30 * 60_000;

export function createCommunityService(store: Store, deps: {apps: ApplicationService; accounts: AccountService}) {
  const {repo} = store;
  const app = async (slug: string, actor: Actor) => readableApp(await deps.apps.bySlug(slug), actor);

  // Visitors are counted by a salted hash that changes every UTC day; no IP address is stored.
  let salt = {day: '', value: ''};
  const visitorId = (ip: string, ua: string) => {
    const day = new Date().toISOString().slice(0, 10);
    if (salt.day !== day) salt = {day, value: randomToken(16)};
    return sha256Hex(`${salt.value}|${ip}|${ua}`).slice(0, 32);
  };

  return {
    visitorId,

    // ── Favourites ──
    async favourite(actor: Actor, slug: string, on: boolean) {
      const a = requireActive(actor, 'save favourites');
      const x = await app(slug, a);
      if (on) {
        try {
          await repo.insert('favourites', {userId: a.id, applicationId: x.id, createdAt: now()});
          if (a.id !== x.ownerId) await repo.insert('usageEvents', {id: randomUUID(), applicationId: x.id, version: x.latestVersion, kind: 'favourite', userId: a.id, visitor: `user:${a.id}`, createdAt: now()});
        } catch (e) { if (!(e instanceof ConstraintError)) throw e; }
      } else await repo.remove('favourites', {userId: a.id, applicationId: x.id});
      return {favourite: on, count: await repo.count('favourites', {applicationId: x.id})};
    },

    // ── Reviews (one per account per application; creators cannot review their own) ──
    async reviews(slug: string, actor: Actor) {
      const x = await app(slug, actor);
      const list = await repo.find('reviews', {applicationId: x.id, status: 'visible'}, {order: [['updatedAt', 'desc']], limit: 100});
      const people = await creatorCards(store, list.map(r => r.userId));
      return list.map(r => ({id: r.id, rating: r.rating, body: r.body, version: r.version, createdAt: r.createdAt, updatedAt: r.updatedAt, author: people.get(r.userId) ?? null}));
    },
    async review(actor: Actor, slug: string, body: Record<string, unknown>) {
      const a = requireActive(actor, 'review');
      const x = await app(slug, a);
      if (x.ownerId === a.id) throw forbidden('Creators cannot review their own applications');
      if (x.status !== 'published') throw badRequest('Only published applications can be reviewed');
      const rating = body.rating;
      if (!Number.isInteger(rating) || (rating as number) < 1 || (rating as number) > 5) throw badRequest('Rating must be a whole number from 1 to 5');
      const text = str(body.body, 'review', 2000, 0, '');
      const existing = await repo.get('reviews', {applicationId: x.id, userId: a.id});
      if (existing?.status === 'removed') throw forbidden('Your review of this application was removed by moderation');
      const t = now();
      if (existing) return (await repo.update('reviews', {id: existing.id}, {rating: rating as number, body: text, version: x.latestVersion, updatedAt: t}))[0]!;
      return repo.insert('reviews', {id: randomUUID(), applicationId: x.id, userId: a.id, version: x.latestVersion, rating: rating as number, body: text, status: 'visible', createdAt: t, updatedAt: t});
    },
    async deleteReview(actor: Actor, slug: string) {
      const a = requireActive(actor, 'manage reviews');
      const x = await app(slug, a);
      await repo.remove('reviews', {applicationId: x.id, userId: a.id});
      return {ok: true};
    },

    // ── Comments (authors and the application's creator can remove them; admins too) ──
    async comments(slug: string, actor: Actor) {
      const x = await app(slug, actor);
      const list = await repo.find('comments', {applicationId: x.id, status: 'visible'}, {order: [['createdAt', 'asc']], limit: 500});
      const people = await creatorCards(store, list.map(c => c.userId));
      return list.map(c => ({id: c.id, parentId: c.parentId, body: c.body, createdAt: c.createdAt, author: people.get(c.userId) ?? null,
        canDelete: !!actor && (actor.id === c.userId || actor.id === x.ownerId || isAdmin(actor))}));
    },
    async comment(actor: Actor, slug: string, body: Record<string, unknown>) {
      const a = requireActive(actor, 'comment');
      const x = await app(slug, a);
      const text = str(body.body, 'comment', 2000, 1);
      let parentId: string | null = null;
      if (body.parentId !== undefined && body.parentId !== null) {
        const parent = typeof body.parentId === 'string' ? await repo.get('comments', {id: body.parentId}) : null;
        if (!parent || parent.applicationId !== x.id || parent.status !== 'visible') throw badRequest('Invalid reply target');
        parentId = parent.id;
      }
      return repo.insert('comments', {id: randomUUID(), applicationId: x.id, userId: a.id, parentId, body: text, status: 'visible', createdAt: now()});
    },
    async deleteComment(actor: Actor, id: string) {
      const a = requireActive(actor, 'manage comments');
      const c = /^[0-9a-f-]{36}$/i.test(id) ? await repo.get('comments', {id}) : null;
      if (!c || c.status !== 'visible') throw notFound('Comment not found');
      const x = await repo.get('applications', {id: c.applicationId});
      if (!(a.id === c.userId || a.id === x?.ownerId || isAdmin(a))) throw forbidden();
      await repo.update('comments', {id}, {status: 'removed'});
      return {ok: true};
    },

    // ── Recorded usage ──
    /** Records a view or run. Creators' own use and repeats within 30 minutes are not counted. */
    async record(actor: Actor, slug: string, kind: unknown, versionNumber: unknown, visitor: string) {
      const k = oneOf(kind, ['view', 'run'] as const, 'event kind');
      const x = await deps.apps.bySlug(slug);
      if (!x || x.status !== 'published') throw notFound('Application not found');
      if (actor && actor.id === x.ownerId) return {recorded: false, reason: 'creator'};
      const v = Number.isInteger(versionNumber) && (versionNumber as number) >= 1 && (versionNumber as number) <= x.latestVersion ? versionNumber as number : x.latestVersion;
      const who = actor ? `user:${actor.id}` : visitor;
      const recent = await repo.get('usageEvents', {applicationId: x.id, kind: k, visitor: who, createdAt: {gte: new Date(Date.now() - USAGE_DEDUP_MS).toISOString()}});
      if (recent) return {recorded: false, reason: 'repeat'};
      await repo.insert('usageEvents', {id: randomUUID(), applicationId: x.id, version: v, kind: k, userId: actor?.id ?? null, visitor: who, createdAt: now()});
      return {recorded: true};
    },

    // ── Collections ──
    async createCollection(actor: Actor, body: Record<string, unknown>) {
      const a = requireActive(actor, 'create collections');
      const kind = oneOf(body.kind, ['creator', 'staff'] as const, 'kind', 'creator');
      if (kind === 'staff' && !isAdmin(a)) throw forbidden('Only staff can create staff selections');
      if ((await repo.count('collections', {ownerId: a.id})) >= 50) throw new AppError(409, 'conflict', 'Collection limit reached (50)');
      const t = now();
      return repo.insert('collections', {id: randomUUID(), ownerId: a.id, title: str(body.title, 'title', 80, 1), description: str(body.description, 'description', 300, 0, ''),
        kind, visibility: oneOf(body.visibility, ['public', 'private'] as const, 'visibility', 'public'), createdAt: t, updatedAt: t});
    },
    async collection(actor: Actor, id: string) {
      const c = /^[0-9a-f-]{36}$/i.test(id) ? await repo.get('collections', {id}) : null;
      if (!c || (c.visibility === 'private' && c.ownerId !== actor?.id)) throw notFound('Collection not found');
      const items = await repo.find('collectionItems', {collectionId: c.id}, {order: [['position', 'asc']]});
      const apps = await repo.find('applications', {id: items.map(i => i.applicationId)});
      const visible = items.map(i => apps.find(x => x.id === i.applicationId)).filter((x): x is Row<'applications'> => !!x && discoverable(x));
      return {collection: {...c, owner: (await creatorCards(store, [c.ownerId])).get(c.ownerId) ?? null}, applications: visible};
    },
    async collections(q: {ownerId?: string; kind?: 'creator' | 'staff'}, actor: Actor) {
      const mine = !!actor && q.ownerId === actor.id;
      return repo.find('collections', {...(q.ownerId ? {ownerId: q.ownerId} : {}), ...(q.kind ? {kind: q.kind} : {}), ...(mine ? {} : {visibility: 'public'})}, {order: [['updatedAt', 'desc']], limit: 100});
    },
    async addToCollection(actor: Actor, id: string, slug: unknown) {
      const a = requireActive(actor, 'edit collections');
      const c = await repo.get('collections', {id});
      if (!c || c.ownerId !== a.id) throw notFound('Collection not found');
      const x = typeof slug === 'string' ? await deps.apps.bySlug(slug) : null;
      if (!x || !discoverable(x)) throw badRequest('Only published public applications can be collected');
      const count = await repo.count('collectionItems', {collectionId: id});
      if (count >= 100) throw new AppError(409, 'conflict', 'Collections hold up to 100 applications');
      try { await repo.insert('collectionItems', {collectionId: id, applicationId: x.id, position: count, addedAt: now()}); }
      catch (e) { if (!(e instanceof ConstraintError)) throw e; }
      await repo.update('collections', {id}, {updatedAt: now()});
      return {ok: true};
    },
    async removeFromCollection(actor: Actor, id: string, slug: string) {
      const a = requireActive(actor, 'edit collections');
      const c = await repo.get('collections', {id});
      const x = await deps.apps.bySlug(slug);
      if (!c || c.ownerId !== a.id || !x) throw notFound('Not found');
      await repo.remove('collectionItems', {collectionId: id, applicationId: x.id});
      return {ok: true};
    },
    async deleteCollection(actor: Actor, id: string) {
      const a = requireActive(actor, 'edit collections');
      const c = await repo.get('collections', {id});
      if (!c || (c.ownerId !== a.id && !isAdmin(a))) throw notFound('Collection not found');
      await repo.tx(async tx => { await tx.remove('collectionItems', {collectionId: id}); await tx.remove('collections', {id}); });
      return {ok: true};
    },

    // ── Reports and moderation ──
    async report(actor: Actor, body: Record<string, unknown>) {
      const a = requireActive(actor, 'report content');
      const targetType = oneOf(body.targetType, REPORT_TARGETS, 'target type');
      const reason = oneOf(body.reason, REPORT_REASONS, 'reason');
      const targetId = typeof body.targetId === 'string' && /^[0-9a-f-]{36}$/i.test(body.targetId) ? body.targetId : null;
      const exists = targetId && (targetType === 'application' ? await repo.get('applications', {id: targetId}) : targetType === 'comment' ? await repo.get('comments', {id: targetId})
        : targetType === 'review' ? await repo.get('reviews', {id: targetId}) : await store.getCreator(targetId));
      if (!targetId || !exists) throw notFound('Reported item not found');
      const open = await repo.get('moderationReports', {targetType, targetId, reporterId: a.id, status: 'open'});
      if (open) return open;
      return repo.insert('moderationReports', {id: randomUUID(), targetType, targetId, reporterId: a.id, reason, details: str(body.details, 'details', 1000, 0, ''), status: 'open', resolvedBy: null, resolution: '', createdAt: now(), resolvedAt: null});
    },
    async reports(actor: Actor, status: string) {
      if (!isAdmin(actor)) throw forbidden();
      const list = await repo.find('moderationReports', {status: oneOf(status, ['open', 'actioned', 'dismissed'] as const, 'status', 'open')}, {order: [['createdAt', 'asc']], limit: 200});
      return Promise.all(list.map(async r => ({...r, target: await describeTarget(r.targetType, r.targetId)})));
    },
    /** Resolves a report: dismiss it, or act on the target (remove content or suspend the account). */
    async resolve(actor: Actor, id: string, body: Record<string, unknown>) {
      if (!isAdmin(actor)) throw forbidden();
      const r = await repo.get('moderationReports', {id});
      if (!r || r.status !== 'open') throw notFound('Open report not found');
      const action = oneOf(body.action, ['dismiss', 'remove'] as const, 'action');
      if (action === 'remove') {
        if (r.targetType === 'application') { const x = await repo.get('applications', {id: r.targetId}); if (x) await deps.apps.setRemoved(actor, x.slug, true); }
        else if (r.targetType === 'comment') await repo.update('comments', {id: r.targetId}, {status: 'removed'});
        else if (r.targetType === 'review') await repo.update('reviews', {id: r.targetId}, {status: 'removed'});
        else await deps.accounts.setSuspended(actor, r.targetId, true);
      }
      // Every open report about the same target is closed together.
      return repo.update('moderationReports', {targetType: r.targetType, targetId: r.targetId, status: 'open'},
        {status: action === 'dismiss' ? 'dismissed' : 'actioned', resolvedBy: actor!.id, resolution: str(body.resolution, 'resolution', 500, 0, ''), resolvedAt: now()});
    },
  };

  async function describeTarget(type: string, id: string): Promise<{label: string; slug?: string}> {
    if (type === 'application') { const x = await repo.get('applications', {id}); return {label: x ? `${x.title} (${x.status})` : 'Deleted application', ...(x ? {slug: x.slug} : {})}; }
    if (type === 'comment') { const c = await repo.get('comments', {id}); const x = c ? await repo.get('applications', {id: c.applicationId}) : null; return {label: c ? `Comment: ${c.body.slice(0, 120) || '[removed]'}` : 'Deleted comment', ...(x ? {slug: x.slug} : {})}; }
    if (type === 'review') { const r = await repo.get('reviews', {id}); const x = r ? await repo.get('applications', {id: r.applicationId}) : null; return {label: r ? `Review (${r.rating}★): ${r.body.slice(0, 120)}` : 'Deleted review', ...(x ? {slug: x.slug} : {})}; }
    const c = await store.getCreator(id); return {label: c ? `Account ${c.displayName} (${c.status})` : 'Deleted account'};
  }
}
export type CommunityService = ReturnType<typeof createCommunityService>;
