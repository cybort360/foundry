// Application assembly: wires configuration, providers, persistence, auth and services into HTTP
// routes. Every dependency is injected, so tests run the full stack in-process.
import type {IncomingMessage, ServerResponse} from 'node:http';
import {createMetrics} from './metrics.ts';
import {randomUUID, timingSafeEqual} from 'node:crypto';
import {isSourceId, SCENARIOS, type Scenario} from '../core/types.ts';
import {validateStoredSpec, compileStored, storedSpecVersion} from '../core/app/index.ts';
import {SpecError} from '../core/spec/common.ts';
import type {Config} from './config.ts';
import {AppError, badRequest, forbidden, notFound, unauthenticated} from './errors.ts';
import type {Logger} from './logger.ts';
import type {Gateway} from './providers/gateway.ts';
import {demoSnapshot} from './providers/fixtures.ts';
import {makeSolanaRpc, type SolanaRpc} from './providers/solana-rpc.ts';
import {createSolanaService} from './services/solana.ts';
import {isNetwork} from '../core/solana/network.ts';
import type {Creator, PublicationStatus, Store} from './persistence/types.ts';
import {PUBLICATION_STATUSES} from './persistence/types.ts';
import {createAuthService, SESSION_COOKIE} from './auth/service.ts';
import {can} from './auth/policy.ts';
import {createPublishingService, creatorSummary} from './services/publications.ts';
import {createModuleService} from './services/modules.ts';
import {createEcosystem} from './services/ecosystem/index.ts';
import {registerEcosystemRoutes} from './http/ecosystem-routes.ts';
import {cookie, createRateLimiter, createRouter, parseCookies, readJson, sendJson, clientIp, SECURITY_HEADERS} from './http/kit.ts';
import {createStatic} from './http/static.ts';
import {catalogEntry, createMarketService, type MarketService} from './market/service.ts';
import {createIngestor} from './market/ingestion.ts';
import {validateParams, ParamError} from './market/catalog.ts';
import {DATA_MODES, validateDefinition, type DataMode} from '../core/market/object.ts';

export const VERSION = '0.10.0';

export interface AppDeps {
  config: Config;
  store: Store;
  gateway: Gateway;
  /** Mainnet RPC (read-only on-chain data and the inspector). */
  rpc: SolanaRpc;
  /** Devnet RPC used to verify attestations and payments; defaults to config.solana.devnetRpcUrl. */
  devnetRpc?: SolanaRpc;
  logger: Logger;
  root: string;
  /** Market data service; defaults to a fixture-only service (no provider key). */
  market?: MarketService;
}

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  requestId: string;
  ip: string;
  origin: string;
  actor: Creator | null;
  token: string | undefined;
  log: Logger;
  body(): Promise<Record<string, unknown>>;
  json(status: number, data: unknown, headers?: Record<string, string>): void;
}

const text = (v: unknown, name: string, max: number, min = 0): string => {
  if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw badRequest(`Invalid ${name}`);
  return v.trim();
};
const intParam = (v: string | null, fallback: number, min: number, max: number) => {
  const n = v === null ? fallback : Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export function createApp({config, store, gateway, rpc, devnetRpc = makeSolanaRpc(config.solana.devnetRpcUrl, {network: 'devnet'}), logger, root, market = createMarketService({ingestor: createIngestor({})})}: AppDeps) {
  const auth = createAuthService(store, {sessionTtlMs: config.auth.sessionTtlMs, adminWallets: config.auth.adminWallets});
  const modules = createModuleService(store, {allowAnonymousPublish: config.auth.allowAnonymousPublish});
  const publishing = createPublishingService(store, {allowAnonymousPublish: config.auth.allowAnonymousPublish, maxPublications: config.storage.maxPublications, compile: modules.compile});
  const ecosystem = createEcosystem(store, {compile: modules.compile, maxPublications: config.storage.maxPublications, marketplaceMode: config.marketplace.mode});
  const solana = createSolanaService(store, {attestations: config.solana.attestations, marketplaceMode: config.marketplace.mode, treasuryWallet: config.marketplace.treasuryWallet,
    mainnet: rpc, devnet: devnetRpc, walletsOf: auth.walletsOf, accounts: ecosystem.accounts});
  const limit = createRateLimiter();
  const serveStatic = createStatic(root);
  const router = createRouter<Ctx>();
  const policy = {allowAnonymousPublish: config.auth.allowAnonymousPublish};
  const secureCookies = config.publicOrigin?.startsWith('https://') ?? false;

  // ── Platform ──────────────────────────────────────────────────────────────
  router.get('/api/health', async ctx => {
    const storage = await store.health();
    const provider = market.health();
    ctx.json(storage ? 200 : 503, {status: storage ? 'ok' : 'degraded', version: VERSION, storage: {driver: store.driver, healthy: storage}, liveConfigured: gateway.configured, gateway: gateway.stats(), provider: {status: provider.status, tier: provider.tier, cooldownSeconds: provider.cooldownSeconds}});
  });
  const metrics = createMetrics();
  router.get('/api/metrics', async ctx => {
    const auth = String(ctx.req.headers.authorization ?? '');
    const given = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7) : ''), want = Buffer.from(config.metricsToken ?? '');
    if (!config.metricsToken) throw notFound();
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw unauthenticated('Metrics need the bearer token');
    ctx.res.writeHead(200, {...SECURITY_HEADERS, 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store'});
    ctx.res.end(metrics.render({provider: market.health(), storageHealthy: await store.health(), version: VERSION}));
  });
  router.get('/api/config', ctx => ctx.json(200, {liveConfigured: gateway.configured, version: VERSION, anonymousPublish: config.auth.allowAnonymousPublish, storage: store.driver, auth: {methods: ['solana-wallet'], walletStandard: true}, marketplace: config.marketplace.mode, solana: solana.info()}));
  registerEcosystemRoutes(router as never, ecosystem, config, limit);

  // ── Market data ───────────────────────────────────────────────────────────
  router.get('/api/market', async ctx => {
    const q = ctx.url.searchParams;
    const source = q.get('source') ?? 'coins', mode = q.get('mode') ?? 'demo', scenario = q.get('scenario') ?? 'normal';
    if (!isSourceId(source) || !['demo', 'live'].includes(mode) || !SCENARIOS.includes(scenario as Scenario)) throw badRequest('Invalid source, mode or scenario');
    ctx.json(200, mode === 'live' ? await gateway.get(source) : demoSnapshot(source, scenario as Scenario));
  });
  router.get('/api/solana', async ctx => ctx.json(200, await rpc.slot()));
  router.get('/api/solana/info', ctx => ctx.json(200, solana.info()));
  // Public, read-only inspection of any mainnet or devnet address or transaction.
  router.get('/api/solana/inspect/:id', async (ctx, {id}) => {
    limit('market', ctx.ip, config.limits.marketPerMinute);
    const network = ctx.url.searchParams.get('network') ?? 'mainnet';
    if (!isNetwork(network)) throw badRequest('network must be mainnet or devnet');
    ctx.json(200, await solana.inspect(id!, network));
  });

  // ── Devnet payments (MARKETPLACE_MODE=devnet) ──────────────────────────────
  router.post('/api/payments/intents', async ctx => {
    limit('social', ctx.ip, config.limits.socialPerMinute);
    const r = await solana.createIntent(ctx.actor, await ctx.body());
    ctx.json(r.created ? 201 : 200, r.intent);
  });
  router.get('/api/payments/intents', async ctx => { if (!ctx.actor) throw unauthenticated(); ctx.json(200, await solana.myIntents(ctx.actor)); });
  router.get('/api/payments/intents/:id', async (ctx, {id}) => ctx.json(200, await solana.intent(ctx.actor, id!)));
  router.post('/api/payments/intents/:id/transaction', async (ctx, {id}) => ctx.json(200, await solana.intentTransaction(ctx.actor, id!)));
  router.post('/api/payments/intents/:id/confirm', async (ctx, {id}) => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    const r = await solana.confirm(ctx.actor, id!, (await ctx.body()).signature);
    ctx.json(200, {...r.intent, checks: r.checks, duplicate: r.duplicate});
  });
  router.post('/api/payments/intents/:id/cancel', async (ctx, {id}) => ctx.json(200, await solana.cancel(ctx.actor, id!)));
  router.post('/api/payments/intents/:id/reconcile', async (ctx, {id}) => { limit('auth', ctx.ip, config.limits.authPerMinute); ctx.json(200, await solana.reconcileIntent(ctx.actor, id!)); });
  router.post('/api/admin/payments/reconcile', async ctx => {
    if (ctx.actor?.role !== 'admin') throw forbidden();
    ctx.json(200, {results: await solana.reconcile()});
  });

  // ── Market Objects (catalog, datasets, resolution, saved definitions) ──────
  // Applications only ever reach providers through these routes: catalog datasets with validated,
  // bounded parameters, served from the shared cache and budget. There is no raw provider proxy.
  const modeParam = (v: string | null): DataMode => {
    const m = v ?? 'fixture';
    if (!(DATA_MODES as readonly string[]).includes(m)) throw badRequest('mode must be live, historical or fixture');
    return m as DataMode;
  };
  router.get('/api/market/catalog', ctx => ctx.json(200, market.catalog()));
  router.get('/api/market/health', ctx => ctx.json(200, market.health()));
  router.get('/api/market/datasets/:id', async (ctx, {id}) => {
    const q = ctx.url.searchParams;
    const mode = modeParam(q.get('mode'));
    if (mode !== 'fixture') limit('market', ctx.ip, config.limits.marketPerMinute);
    const params: Record<string, string> = {};
    for (const [k, v] of q) if (k !== 'mode' && k !== 'stale') params[k] = v;
    ctx.json(200, await market.dataset(id!, params, mode, {allowStale: q.get('stale') === '1'}));
  });
  router.post('/api/market/objects/resolve', async ctx => {
    const body = await ctx.body();
    const mode = modeParam(typeof body.mode === 'string' ? body.mode : null);
    if (mode !== 'fixture') limit('market', ctx.ip, config.limits.marketPerMinute);
    const {object, sources} = await market.resolve(body.definition, mode);
    ctx.json(200, {object, sources: sources.map(d => ({endpoint: d.endpoint, title: d.title, params: d.params, provenance: d.provenance, freshness: d.freshness, warnings: d.warnings}))});
  });
  const ownObject = async (ctx: Ctx, id: string) => {
    if (!ctx.actor) throw unauthenticated();
    const o = await store.getMarketObject(id);
    if (!o || o.creatorId !== ctx.actor.id) throw notFound('Market Object not found');
    return o;
  };
  router.get('/api/market/objects', async ctx => { if (!ctx.actor) throw unauthenticated(); ctx.json(200, await store.listMarketObjects(ctx.actor.id)); });
  router.get('/api/market/objects/:id', async (ctx, {id}) => ctx.json(200, await ownObject(ctx, id!)));
  router.post('/api/market/objects', async ctx => {
    if (!ctx.actor) throw unauthenticated();
    const body = await ctx.body();
    let definition;
    try {
      definition = validateDefinition(body.definition);
      const entry = catalogEntry(definition.dataset);
      if (!entry) throw badRequest(`Unknown dataset "${definition.dataset}"`);
      for (const p of [definition.params, definition.transform.benchmark?.params, ...(definition.transform.components ?? []).map(c => c.params)]) if (p) validateParams(entry, p);
    } catch (e) {
      if (e instanceof SpecError) throw new AppError(400, 'validation_failed', e.message, {details: e.issues});
      if (e instanceof ParamError) throw new AppError(400, 'validation_failed', e.message, {details: e.issues});
      throw e;
    }
    const now = new Date().toISOString();
    const existing = typeof body.id === 'string' ? await ownObject(ctx, body.id) : null;
    if (!existing && (await store.listMarketObjects(ctx.actor.id)).length >= 100) throw new AppError(409, 'conflict', 'Market Object limit reached (100)');
    ctx.json(existing ? 200 : 201, await store.saveMarketObject({id: existing?.id ?? randomUUID(), creatorId: ctx.actor.id, title: definition.title, definition, createdAt: existing?.createdAt ?? now, updatedAt: now}));
  });
  router.delete('/api/market/objects/:id', async (ctx, {id}) => { await ownObject(ctx, id!); await store.deleteMarketObject(id!); ctx.json(200, {ok: true}); });

  // ── Specifications ────────────────────────────────────────────────────────
  router.post('/api/validate', async ctx => {
    const body = await ctx.body();
    try {
      const spec = validateStoredSpec(body.spec);
      const app = await modules.compile(spec);
      // Every version is reported as the v3 app it runs as: plan order, typed node outputs, limits.
      ctx.json(200, {ok: app.ok, version: storedSpecVersion(spec), order: app.order, diagnostics: app.diagnostics, stats: app.stats, limits: app.limits,
        nodes: Object.fromEntries([...app.nodes].map(([id, n]) => [id, {type: n.type.type, category: n.type.category, deps: n.deps, vars: n.vars, depth: n.depth, outputs: Object.fromEntries(Object.entries(n.outputs).map(([k, t]) => [k, t.kind === 'table' ? {kind: 'table', fields: t.fields.map(f => ({name: f.name, type: f.type, unit: f.unit}))} : t]))}]))});
    } catch (e) {
      if (e instanceof SpecError) return ctx.json(200, {ok: false, diagnostics: e.issues.map(i => ({severity: 'error', ...i}))});
      if (e instanceof AppError && e.status === 400) return ctx.json(200, {ok: false, diagnostics: (e.details as unknown[] | undefined) ?? [{severity: 'error', path: 'graph', message: e.message}]});
      throw e;
    }
  });

  // ── Reusable modules ──────────────────────────────────────────────────────
  router.get('/api/modules', async ctx => {
    const q = ctx.url.searchParams;
    const mine = q.get('mine') === '1';
    if (mine && !ctx.actor) throw unauthenticated();
    ctx.json(200, await modules.list({limit: Number(q.get('limit')) || 50, ...(mine ? {creatorId: ctx.actor!.id} : {}), ...(q.get('kind') ? {kind: q.get('kind')!} : {}), ...(q.get('q') ? {search: q.get('q')!} : {})}));
  });
  router.get('/api/modules/:id', async (ctx, {id}) => ctx.json(200, await modules.versions(id!)));
  router.get('/api/modules/:id/:version', async (ctx, {id, version}) => ctx.json(200, await modules.get(id!, Number(version))));
  router.get('/api/modules/:id/:version/dependencies', async (ctx, {id, version}) => ctx.json(200, await modules.dependencies(id!, Number(version))));
  router.post('/api/modules', async ctx => {
    limit('publish', ctx.ip, config.limits.publishPerMinute);
    const r = await modules.save(ctx.actor, await ctx.body());
    ctx.json(r.created ? 201 : 200, r.module);
  });

  // ── Publications ──────────────────────────────────────────────────────────
  router.get('/api/publications', async ctx => {
    const q = ctx.url.searchParams;
    ctx.json(200, await publishing.list({limit: intParam(q.get('limit'), 100, 1, 100), offset: intParam(q.get('offset'), 0, 0, 1_000_000)}));
  });
  router.post('/api/publications', async ctx => {
    limit('publish', ctx.ip, config.limits.publishPerMinute);
    const body = await ctx.body();
    const created = await publishing.publish(ctx.actor, body);
    ctx.log.info('publication created', {publicationId: created.id, parent: created.parent, creatorId: ctx.actor?.id ?? null});
    ctx.json(201, created);
  });
  const visiblePublication = async (id: string, actor: Creator | null) => {
    const p = await publishing.readable(id, actor);
    const hidden = await ecosystem.apps.hiddenPublication(p.id, actor);
    if (hidden) throw notFound(hidden);
    return p;
  };
  router.get('/api/publications/:id', async (ctx, {id}) => {
    const p = await visiblePublication(id!, ctx.actor);
    const v = await store.repo.get('applicationVersions', {publicationId: p.id});
    const app = v ? await store.repo.get('applications', {id: v.applicationId}) : null;
    ctx.json(200, {...await publishing.view(p), ...(app && v ? {application: {slug: app.slug, title: app.title, version: v.number, latestVersion: app.latestVersion}} : {})});
  });
  router.get('/api/publications/:id/lineage', async (ctx, {id}) => ctx.json(200, await publishing.lineage(id!, ctx.actor)));
  router.get('/api/publications/:id/diff', async (ctx, {id}) => ctx.json(200, await publishing.diff(id!, ctx.url.searchParams.get('against'), ctx.actor)));
  router.get('/api/publications/:id/attestation-message', async (ctx, {id}) => {
    if (!ctx.actor) throw unauthenticated();
    const p = await publishing.readable(id!, ctx.actor);
    if (!can(ctx.actor, {type: 'publication.attest', publication: p}, policy)) throw forbidden('Only the creator can attest this version, once');
    ctx.json(200, {message: publishing.attestationMessage(p, ctx.actor.wallet)});
  });
  router.post('/api/publications/:id/attestation', async (ctx, {id}) => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    ctx.json(200, await publishing.attest(id!, ctx.actor, (await ctx.body()).signature));
  });
  // On-chain (devnet SPL Memo) attestation: prepare an unsigned transaction, then record and verify it.
  router.post('/api/publications/:id/onchain-attestation/prepare', async (ctx, {id}) => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    ctx.json(200, await solana.prepareAttestation(ctx.actor, id!, (await ctx.body()).wallet));
  });
  router.post('/api/publications/:id/onchain-attestation', async (ctx, {id}) => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    ctx.json(201, await solana.recordAttestation(ctx.actor, id!, (await ctx.body()).signature));
  });
  router.get('/api/publications/:id/provenance', async (ctx, {id}) => ctx.json(200, await solana.provenance(await visiblePublication(id!, ctx.actor))));
  router.get('/api/publications/:id/provenance/verify', async (ctx, {id}) => {
    limit('market', ctx.ip, config.limits.marketPerMinute);
    ctx.json(200, await solana.verifyProvenance(await visiblePublication(id!, ctx.actor)));
  });
  router.post('/api/publications/:id/status', async (ctx, {id}) => {
    const body = await ctx.body();
    if (!PUBLICATION_STATUSES.includes(body.status as PublicationStatus)) throw badRequest('Invalid status');
    ctx.json(200, await publishing.setStatus(id!, ctx.actor, body.status as PublicationStatus, typeof body.reason === 'string' ? body.reason : ''));
  });
  router.get('/api/publications/:id/moderation', async (ctx, {id}) => {
    const p = await store.getPublication(id!);
    if (!p) throw notFound();
    if (!can(ctx.actor, {type: 'publication.audit', publication: p}, policy)) throw forbidden();
    ctx.json(200, await store.moderationEvents(id!));
  });

  // ── Marketplace ───────────────────────────────────────────────────────────
  router.get('/api/marketplace', async ctx => {
    const q = ctx.url.searchParams;
    const sort = q.get('sort') === 'remixed' ? 'remixed' : 'recent';
    const source = q.get('source');
    const search = q.get('q')?.trim().slice(0, 80) || undefined;
    const creatorId = q.get('creator') || undefined;
    const pageSize = intParam(q.get('limit'), 24, 1, 60), offset = intParam(q.get('offset'), 0, 0, 1_000_000);
    const items = await publishing.list({limit: pageSize + 1, offset, sort, ...(source && isSourceId(source) ? {source} : {}), ...(search ? {search} : {}), ...(creatorId ? {creatorId} : {})});
    ctx.json(200, {items: items.slice(0, pageSize), hasMore: items.length > pageSize, sort});
  });
  router.get('/api/creators/:id', async (ctx, {id}) => {
    const creator = await store.getCreator(id!);
    if (!creator) throw notFound('Creator not found');
    ctx.json(200, {creator: {...creatorSummary(creator), bio: creator.bio, createdAt: creator.createdAt}, publications: await publishing.list({limit: 60, creatorId: creator.id})});
  });

  // ── Identity ──────────────────────────────────────────────────────────────
  router.get('/api/me', ctx => ctx.json(200, {creator: ctx.actor ? {...creatorSummary(ctx.actor), bio: ctx.actor.bio} : null, anonymousPublish: config.auth.allowAnonymousPublish}));
  router.patch('/api/me', async ctx => {
    if (!ctx.actor) throw unauthenticated();
    const body = await ctx.body();
    const patch: {displayName?: string; bio?: string} = {};
    if (body.displayName !== undefined) patch.displayName = text(body.displayName, 'display name', 40, 1);
    if (body.bio !== undefined) patch.bio = text(body.bio, 'bio', 280);
    const updated = await store.updateCreator(ctx.actor.id, patch);
    ctx.json(200, {creator: {...creatorSummary(updated!), bio: updated!.bio}});
  });
  router.post('/api/auth/challenge', async ctx => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    ctx.json(200, await auth.challenge((await ctx.body()).wallet, ctx.origin));
  });
  router.post('/api/auth/verify', async ctx => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    const {token, creator, expiresAt} = await auth.verify(await ctx.body());
    ctx.log.info('creator signed in', {creatorId: creator.id});
    ctx.json(200, {creator: {...creatorSummary(creator), bio: creator.bio}, expiresAt}, {'Set-Cookie': cookie(SESSION_COOKIE, token, {maxAgeSeconds: Math.floor(config.auth.sessionTtlMs / 1000), secure: secureCookies})});
  });
  // Linking another wallet: the signed-in account asks for a link challenge, and the new wallet signs it.
  router.get('/api/auth/wallets', async ctx => { if (!ctx.actor) throw unauthenticated(); ctx.json(200, await auth.wallets(ctx.actor)); });
  router.post('/api/auth/link/challenge', async ctx => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    ctx.json(200, await auth.linkChallenge(ctx.actor, (await ctx.body()).wallet, ctx.origin));
  });
  router.post('/api/auth/link', async ctx => {
    limit('auth', ctx.ip, config.limits.authPerMinute);
    const link = await auth.link(ctx.actor, await ctx.body());
    ctx.log.info('wallet linked', {creatorId: ctx.actor!.id});
    ctx.json(201, {wallet: link.wallet, primary: false, linkedAt: link.linkedAt});
  });
  router.delete('/api/auth/wallets/:wallet', async (ctx, {wallet}) => ctx.json(200, await auth.unlink(ctx.actor, wallet!)));
  router.post('/api/auth/logout', async ctx => {
    await auth.logout(ctx.token);
    ctx.json(200, {ok: true}, {'Set-Cookie': cookie(SESSION_COOKIE, '', {maxAgeSeconds: 0, secure: secureCookies})});
  });

  // ── Drafts (private to their creator) ─────────────────────────────────────
  const ownDraft = async (ctx: Ctx, id: string, action: 'draft.read' | 'draft.write' | 'draft.delete') => {
    if (!ctx.actor) throw unauthenticated();
    const d = await store.getDraft(id);
    if (!d || !can(ctx.actor, {type: action, draft: d}, policy)) throw notFound('Draft not found');
    return d;
  };
  router.get('/api/drafts', async ctx => { if (!ctx.actor) throw unauthenticated(); ctx.json(200, await store.listDrafts(ctx.actor.id)); });
  router.get('/api/drafts/:id', async (ctx, {id}) => ctx.json(200, await ownDraft(ctx, id!, 'draft.read')));
  router.post('/api/drafts', async ctx => {
    if (!ctx.actor) throw unauthenticated();
    const body = await ctx.body();
    const spec = body.spec as {title?: unknown} | undefined;
    if (!spec || typeof spec !== 'object') throw badRequest('Draft spec required');
    const now = new Date().toISOString();
    const existing = typeof body.id === 'string' ? await ownDraft(ctx, body.id, 'draft.write') : null;
    if (!existing && (await store.listDrafts(ctx.actor.id)).length >= 50) throw new AppError(409, 'conflict', 'Draft limit reached (50)');
    const title = typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim().slice(0, 70) : 'Untitled draft';
    ctx.json(existing ? 200 : 201, await store.saveDraft({id: existing?.id ?? randomUUID(), creatorId: ctx.actor.id, title, spec, createdAt: existing?.createdAt ?? now, updatedAt: now}));
  });
  router.delete('/api/drafts/:id', async (ctx, {id}) => { await ownDraft(ctx, id!, 'draft.delete'); await store.deleteDraft(id!); ctx.json(200, {ok: true}); });

  // ── Request pipeline ──────────────────────────────────────────────────────
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const started = performance.now();
    const requestId = randomUUID();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const ip = clientIp(req.headers, req.socket.remoteAddress, config);
    const log = logger.child({requestId});
    const origin = config.publicOrigin ?? `http://${req.headers.host ?? `${config.host}:${config.port}`}`;
    res.setHeader('X-Request-Id', requestId);
    // Served over HTTPS: browsers must never downgrade to plain HTTP for this host.
    if (secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    try {
      const method = req.method ?? 'GET';
      if (url.pathname.startsWith('/api/')) {
        // Cross-site writes are rejected: browsers always send Origin on cross-origin POSTs.
        if (method !== 'GET' && method !== 'HEAD') {
          const o = req.headers.origin;
          let host: string | null = null;
          try { host = o ? new URL(o).host : null; } catch { host = 'invalid'; }
          if (host !== null && host !== new URL(origin).host && host !== req.headers.host) throw new AppError(403, 'forbidden', 'Origin mismatch');
        }
        const m = router.match(method, url.pathname);
        if (m === null) throw notFound();
        if (m === 'method') throw new AppError(405, 'method_not_allowed', 'Method not allowed');
        const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
        let bodyCache: Promise<Record<string, unknown>> | null = null;
        const ctx: Ctx = {
          req, res, url, requestId, ip, origin, token, log,
          actor: await auth.resolve(token),
          body: () => (bodyCache ??= readJson(req)),
          json: (status, data, headers) => sendJson(res, status, data, headers),
        };
        await m.route.handler(ctx, m.params);
      } else {
        if (method !== 'GET' && method !== 'HEAD') throw new AppError(405, 'method_not_allowed', 'Method not allowed');
        if (!(await serveStatic(url.pathname, res, config.env === 'production', {acceptEncoding: String(req.headers['accept-encoding'] ?? ''), ifNoneMatch: String(req.headers['if-none-match'] ?? '')}))) throw notFound();
      }
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError(500, 'internal', 'Internal server error', {expose: false, cause: e});
      if (err.status >= 500 && err.code === 'internal') log.error('request failed', {error: e, path: url.pathname});
      if (!res.headersSent) {
        sendJson(res, err.status, {error: err.expose ? err.message : 'Internal server error', code: err.code, ...(err.details !== undefined && err.expose ? {details: err.details} : {}), requestId},
          err.retryAfter ? {'Retry-After': String(err.retryAfter)} : {});
      } else res.end();
    } finally {
      const ms = Math.round(performance.now() - started);
      metrics.request(url.pathname.startsWith('/api/') ? 'api' : 'static', req.method ?? 'GET', res.statusCode, ms);
      log.info('request', {method: req.method, path: url.pathname, status: res.statusCode, ms});
    }
  }

  return {handle, auth, publishing, routes: router.list()};
}
