// HTTP routes of the creator ecosystem. Reads are open to visitors (except private items);
// every write requires an active account, and each service checks ownership itself.
import type {IncomingMessage} from 'node:http';
import type {Config} from '../config.ts';
import {badRequest} from '../errors.ts';
import type {Creator} from '../persistence/types.ts';
import type {Ecosystem} from '../services/ecosystem/index.ts';
import {CATEGORIES, CATEGORY_LABEL, LICENSES, readableApp} from '../services/ecosystem/common.ts';
import {SORTS, type Sort} from '../services/ecosystem/discovery.ts';
import {ITEM_TYPES, PRICE, SPLITS, TIP} from '../services/ecosystem/commerce.ts';
import {REPORT_REASONS} from '../services/ecosystem/community.ts';
import type {createRouter} from './kit.ts';

interface Ctx { req: IncomingMessage; url: URL; ip: string; actor: Creator | null; body(): Promise<Record<string, unknown>>; json(status: number, data: unknown, headers?: Record<string, string>): void }
type Limit = (bucket: string, client: string, limit: number, windowMs?: number) => void;

const int = (v: string | null, fallback: number, min: number, max: number) => {
  const n = v === null ? fallback : Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export function registerEcosystemRoutes(router: ReturnType<typeof createRouter<Ctx>>, eco: Ecosystem, config: Config, limit: Limit) {
  const {accounts, projects, apps, community, discovery, commerce, components} = eco;
  const write = (ctx: Ctx) => limit('social', ctx.actor?.id ?? ctx.ip, config.limits.socialPerMinute);

  router.get('/api/ecosystem/vocabulary', ctx => ctx.json(200, {
    categories: CATEGORIES.map(id => ({id, label: CATEGORY_LABEL[id]})), licenses: Object.entries(LICENSES).map(([id, text]) => ({id, text})),
    sorts: SORTS, reportReasons: REPORT_REASONS,
    marketplace: {mode: commerce.mode(), itemTypes: ITEM_TYPES, splits: {purchase: SPLITS.purchase / 100, tip: SPLITS.tip / 100}, ...(commerce.mode() === 'devnet' ? {price: {min: 1_000_000, max: 2_000_000_000}, tip: {min: 1_000_000, max: 1_000_000_000}, currency: 'SOL', unit: 'lamports'} : {price: PRICE, tip: TIP, currency: 'USDC', unit: 'cents'}), network: 'devnet'},
  }));

  // ── Profiles, workspaces, account ──
  router.get('/api/me/profile', async ctx => ctx.json(200, await accounts.getProfile(ctx.actor)));
  router.patch('/api/me/profile', async ctx => { write(ctx); ctx.json(200, await accounts.updateProfile(ctx.actor, await ctx.body())); });
  router.post('/api/me/delete', async ctx => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    ctx.json(200, await accounts.deleteAccount(ctx.actor, await ctx.body()), {'Set-Cookie': 'foundry_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'});
  });
  router.get('/api/u/:handle', async (ctx, {handle}) => {
    const {creator, profile} = await accounts.byHandle(handle!);
    ctx.json(200, {
      creator: {id: creator.id, displayName: creator.displayName, bio: creator.bio, handle: profile.handle, headline: profile.headline, website: profile.website, acceptsTips: profile.acceptsTips, createdAt: creator.createdAt},
      applications: (await discovery.list({creatorId: creator.id, sort: 'recent', limit: 60})).items,
      collections: await community.collections({ownerId: creator.id}, ctx.actor),
    });
  });
  router.get('/api/workspaces', async ctx => ctx.json(200, await accounts.workspaces(ctx.actor)));
  router.post('/api/workspaces', async ctx => { write(ctx); ctx.json(201, await accounts.createWorkspace(ctx.actor, await ctx.body())); });
  router.get('/api/workspaces/:id/members', async (ctx, {id}) => ctx.json(200, await accounts.members(ctx.actor, id!)));
  router.post('/api/workspaces/:id/members', async (ctx, {id}) => { write(ctx); ctx.json(200, await accounts.addMember(ctx.actor, id!, await ctx.body())); });
  router.delete('/api/workspaces/:id/members/:user', async (ctx, {id, user}) => ctx.json(200, await accounts.removeMember(ctx.actor, id!, user!)));

  // ── Projects ──
  router.get('/api/projects', async ctx => ctx.json(200, await projects.list(ctx.actor, {archived: ctx.url.searchParams.get('archived') === '1'})));
  router.post('/api/projects', async ctx => { write(ctx); const r = await projects.create(ctx.actor, await ctx.body()); ctx.json(201, {project: r.project, revision: 1}); });
  router.get('/api/projects/:id', async (ctx, {id}) => ctx.json(200, await projects.get(ctx.actor, id!)));
  router.patch('/api/projects/:id', async (ctx, {id}) => ctx.json(200, await projects.update(ctx.actor, id!, await ctx.body())));
  router.delete('/api/projects/:id', async (ctx, {id}) => ctx.json(200, await projects.remove(ctx.actor, id!)));
  router.post('/api/projects/:id/draft', async (ctx, {id}) => ctx.json(200, await projects.saveDraft(ctx.actor, id!, await ctx.body())));
  router.post('/api/projects/:id/publish', async (ctx, {id}) => {
    limit('publish', ctx.actor?.id ?? ctx.ip, config.limits.publishPerMinute);
    ctx.json(201, await apps.publish(ctx.actor, id!, await ctx.body()));
  });

  // ── Applications ──
  router.get('/api/apps', async ctx => {
    const q = ctx.url.searchParams;
    const sort = q.get('sort') ?? 'recent';
    if (!(SORTS as readonly string[]).includes(sort)) throw badRequest('Invalid sort');
    const slugs = q.get('slugs')?.split(',').filter(s => /^[a-z0-9-]{3,64}$/.test(s)).slice(0, 24);
    ctx.json(200, await discovery.list({sort: sort as Sort, limit: int(q.get('limit'), 24, 1, 60), offset: int(q.get('offset'), 0, 0, 100_000),
      ...(q.get('q') ? {q: q.get('q')!.slice(0, 80)} : {}), ...(q.get('category') ? {category: q.get('category')!} : {}), ...(q.get('source') ? {source: q.get('source')!} : {}), ...(q.get('creator') ? {creatorId: q.get('creator')!} : {}),
      ...(q.get('remixable') === '1' ? {remixable: true} : {}), ...(slugs ? {slugs} : {})}));
  });
  router.get('/api/discover', async ctx => ctx.json(200, await discovery.home(ctx.actor)));
  router.get('/api/apps/:slug', async (ctx, {slug}) => ctx.json(200, await apps.view((await readable(slug!, ctx.actor)), ctx.actor)));
  router.get('/api/apps/:slug/versions/:n', async (ctx, {slug, n}) => ctx.json(200, await apps.view(await readable(slug!, ctx.actor), ctx.actor, Number(n))));
  router.get('/api/apps/:slug/compare', async (ctx, {slug}) => {
    const q = ctx.url.searchParams;
    ctx.json(200, await apps.compare(ctx.actor, slug!, Number(q.get('from')), Number(q.get('to'))));
  });
  router.get('/api/apps/:slug/family', async (ctx, {slug}) => ctx.json(200, await apps.family(ctx.actor, slug!)));
  router.patch('/api/apps/:slug', async (ctx, {slug}) => ctx.json(200, await apps.metadata(ctx.actor, slug!, await ctx.body())));
  router.post('/api/apps/:slug/rollback', async (ctx, {slug}) => {
    limit('publish', ctx.actor?.id ?? ctx.ip, config.limits.publishPerMinute);
    ctx.json(201, await apps.rollback(ctx.actor, slug!, (await ctx.body()).to));
  });
  router.post('/api/apps/:slug/unpublish', async (ctx, {slug}) => ctx.json(200, await apps.setPublished(ctx.actor, slug!, false)));
  router.post('/api/apps/:slug/republish', async (ctx, {slug}) => ctx.json(200, await apps.setPublished(ctx.actor, slug!, true)));
  router.post('/api/apps/:slug/remix', async (ctx, {slug}) => {
    write(ctx);
    const v = (await ctx.body()).version;
    ctx.json(201, await apps.remix(ctx.actor, slug!, typeof v === 'number' ? v : undefined));
  });
  router.post('/api/apps/:slug/favourite', async (ctx, {slug}) => { write(ctx); ctx.json(200, await community.favourite(ctx.actor, slug!, true)); });
  router.delete('/api/apps/:slug/favourite', async (ctx, {slug}) => ctx.json(200, await community.favourite(ctx.actor, slug!, false)));
  router.get('/api/apps/:slug/reviews', async (ctx, {slug}) => ctx.json(200, await community.reviews(slug!, ctx.actor)));
  router.post('/api/apps/:slug/reviews', async (ctx, {slug}) => { write(ctx); ctx.json(200, await community.review(ctx.actor, slug!, await ctx.body())); });
  router.delete('/api/apps/:slug/reviews', async (ctx, {slug}) => ctx.json(200, await community.deleteReview(ctx.actor, slug!)));
  router.get('/api/apps/:slug/comments', async (ctx, {slug}) => ctx.json(200, await community.comments(slug!, ctx.actor)));
  router.post('/api/apps/:slug/comments', async (ctx, {slug}) => { write(ctx); ctx.json(201, await community.comment(ctx.actor, slug!, await ctx.body())); });
  router.delete('/api/comments/:id', async (ctx, {id}) => ctx.json(200, await community.deleteComment(ctx.actor, id!)));
  router.post('/api/apps/:slug/events', async (ctx, {slug}) => {
    limit('usage', ctx.ip, config.limits.usagePerMinute);
    const body = await ctx.body();
    ctx.json(200, await community.record(ctx.actor, slug!, body.kind, body.version, community.visitorId(ctx.ip, String(ctx.req.headers['user-agent'] ?? ''))));
  });
  router.post('/api/apps/:slug/tip', async (ctx, {slug}) => { write(ctx); ctx.json(201, await commerce.tip(ctx.actor, slug!, (await ctx.body()).amountMinor)); });
  router.get('/api/me/favourites', async ctx => {
    if (!ctx.actor) return ctx.json(200, []);
    const home = await discovery.home(ctx.actor);
    ctx.json(200, home.favourites);
  });
  router.get('/api/dashboard', async ctx => ctx.json(200, await discovery.dashboard(ctx.actor)));

  // ── Collections ──
  router.get('/api/collections', async ctx => {
    const q = ctx.url.searchParams;
    const kind = q.get('kind');
    ctx.json(200, await community.collections({...(q.get('owner') ? {ownerId: q.get('owner')!} : {}), ...(kind === 'staff' || kind === 'creator' ? {kind} : {}), ...(q.get('mine') === '1' && ctx.actor ? {ownerId: ctx.actor.id} : {})}, ctx.actor));
  });
  router.post('/api/collections', async ctx => { write(ctx); ctx.json(201, await community.createCollection(ctx.actor, await ctx.body())); });
  router.get('/api/collections/:id', async (ctx, {id}) => {
    const r = await community.collection(ctx.actor, id!);
    ctx.json(200, {collection: r.collection, applications: await discovery.cards(r.applications)});
  });
  router.delete('/api/collections/:id', async (ctx, {id}) => ctx.json(200, await community.deleteCollection(ctx.actor, id!)));
  router.post('/api/collections/:id/items', async (ctx, {id}) => { write(ctx); ctx.json(200, await community.addToCollection(ctx.actor, id!, (await ctx.body()).slug)); });
  router.delete('/api/collections/:id/items/:slug', async (ctx, {id, slug}) => ctx.json(200, await community.removeFromCollection(ctx.actor, id!, slug!)));

  // ── Reusable components ──
  router.get('/api/components', async ctx => ctx.json(200, await components.list(ctx.actor, ctx.url.searchParams.get('mine') === '1')));
  router.get('/api/components/:id', async (ctx, {id}) => ctx.json(200, await components.get(ctx.actor, id!)));
  router.post('/api/components', async ctx => { write(ctx); ctx.json(200, await components.save(ctx.actor, await ctx.body())); });
  router.delete('/api/components/:id', async (ctx, {id}) => ctx.json(200, await components.remove(ctx.actor, id!)));

  // ── Marketplace (devnet demonstration only) ──
  router.get('/api/marketplace/listings', async ctx => {
    const q = ctx.url.searchParams;
    ctx.json(200, await commerce.listings({...(q.get('type') ? {itemType: q.get('type')!} : {}), ...(q.get('seller') ? {sellerId: q.get('seller')!} : {})}));
  });
  router.post('/api/marketplace/listings', async ctx => { write(ctx); ctx.json(201, await commerce.createListing(ctx.actor, await ctx.body())); });
  router.post('/api/marketplace/listings/:id/status', async (ctx, {id}) => ctx.json(200, await commerce.setListingStatus(ctx.actor, id!, (await ctx.body()).status)));
  router.post('/api/marketplace/listings/:id/purchase', async (ctx, {id}) => { write(ctx); ctx.json(201, await commerce.purchase(ctx.actor, id!)); });
  router.get('/api/me/payments', async ctx => ctx.json(200, await commerce.payments(ctx.actor)));

  // ── Reports and moderation ──
  router.post('/api/reports', async ctx => { write(ctx); ctx.json(201, await community.report(ctx.actor, await ctx.body())); });
  router.get('/api/admin/reports', async ctx => ctx.json(200, await community.reports(ctx.actor, ctx.url.searchParams.get('status') ?? 'open')));
  router.post('/api/admin/reports/:id/resolve', async (ctx, {id}) => ctx.json(200, await community.resolve(ctx.actor, id!, await ctx.body())));
  router.post('/api/admin/apps/:slug/remove', async (ctx, {slug}) => ctx.json(200, await apps.setRemoved(ctx.actor, slug!, true)));
  router.post('/api/admin/apps/:slug/restore', async (ctx, {slug}) => ctx.json(200, await apps.setRemoved(ctx.actor, slug!, false)));
  router.post('/api/admin/apps/:slug/feature', async (ctx, {slug}) => ctx.json(200, await apps.setFeatured(ctx.actor, slug!, (await ctx.body()).featured !== false)));
  router.post('/api/admin/users/:id/suspend', async (ctx, {id}) => ctx.json(200, await accounts.setSuspended(ctx.actor, id!, (await ctx.body()).suspended !== false)));

  async function readable(slug: string, actor: Creator | null) { return readableApp(await apps.bySlug(slug), actor); }
}
