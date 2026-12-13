// Market service: the only way applications and the Market Explorer obtain market data.
// It enforces the three data modes, plan entitlements, parameter bounds and attribution, and
// returns normalized, typed data with provenance and freshness — never raw provider payloads.
//
//   live        latest observations from CoinGecko (needs CG_API_KEY)
//   historical  time series over past windows from CoinGecko's historical endpoints (needs a key;
//               the window allowed depends on the plan)
//   fixture     deterministic synthetic data in the provider's wire format, always labelled
import {seeded} from '../../core/engine.ts';
import {ATTRIBUTION, assessFreshness, ResolveError, resolveDefinition, validateDefinition, type DataMode, type MarketObject, type NormalizedData, type ObservationWindow, type Provenance, type RefreshPolicy, type Freshness} from '../../core/market/object.ts';
import {TransformError} from '../../core/market/transforms.ts';
import type {AssetRef, Dataset, FieldSpec} from '../../core/market/values.ts';
import {SpecError} from '../../core/spec/common.ts';
import {AppError} from '../errors.ts';
import {SOLANA_CATALOG} from './solana-catalog.ts';
import type {SolanaRpc} from '../providers/solana-rpc.ts';
import {CATALOG as CG_CATALOG, catalogEntry as cgEntry, FIXTURE_ANCHOR, fixtureSeed, ParamError, PayloadError, UNSUPPORTED, validateParams, type CatalogEntry, type Params} from './catalog.ts';
import type {Ingestor} from './ingestion.ts';
import {REQUIREMENT_LABEL, satisfies} from './plans.ts';
import type {PriceStream} from './stream.ts';

export interface DatasetResult {
  readonly endpoint: string;
  readonly title: string;
  readonly mode: DataMode;
  readonly params: Params;
  readonly data: NormalizedData;
  readonly provenance: Provenance;
  readonly freshness: Freshness;
  readonly window: ObservationWindow;
  readonly refresh: RefreshPolicy;
  readonly notes: readonly string[];
  /** Explicit warnings shown next to the data (stale, lagging, rejected records, …). */
  readonly warnings: readonly string[];
  readonly subject: AssetRef | null;
}

export const STREAM_ENTRY = {
  id: 'stream.simple_price', title: 'Streaming prices', group: 'Cryptocurrency', family: 'coingecko', path: 'wss://stream.coingecko.com/v1 · CGSimplePrice',
  docsUrl: 'https://docs.coingecko.com/websocket/cgsimpleprice', requires: 'basic', mode: 'live', shape: 'dataset',
  description: 'Real-time price, 24 h change, market cap and volume pushed over one shared server WebSocket (beta).',
  notes: ['Beta service, outside CoinGecko\'s SLA. Updates as fast as about every 10 seconds for actively traded coins.', 'Coins are subscribed on first request; prices appear after the first update.'],
  fields: [
    {name: 'id', label: 'Coin id', type: 'text', unit: '', description: 'i'}, {name: 'name', label: 'Coin', type: 'text', unit: '', description: 'Coin id'},
    {name: 'price', label: 'Price', type: 'money', unit: 'USD', description: 'p'}, {name: 'change_24h', label: '24h price change', type: 'percentage', unit: '%', description: 'pp'},
    {name: 'market_cap', label: 'Market cap', type: 'money', unit: 'USD', description: 'm'}, {name: 'volume_24h', label: '24h volume', type: 'money', unit: 'USD', description: 'v'},
    {name: 'last_updated', label: 'Provider last updated', type: 'timestamp', unit: '', description: 't'},
  ] satisfies FieldSpec[],
} as const;

/** Every dataset: CoinGecko and GeckoTerminal endpoints, then Solana JSON-RPC datasets. */
export const CATALOG: readonly CatalogEntry[] = [...CG_CATALOG, ...SOLANA_CATALOG];
const SOLANA_BY_ID = new Map(SOLANA_CATALOG.map(e => [e.id, e]));
export const catalogEntry = (id: string): CatalogEntry | undefined => cgEntry(id) ?? SOLANA_BY_ID.get(id);

export function createMarketService({ingestor, stream, rpc, now = Date.now}: {ingestor: Ingestor; stream?: PriceStream; rpc?: Pick<SolanaRpc, 'call' | 'network'>; now?: () => number}) {
  const tier = ingestor.tier;

  function describe(e: CatalogEntry) {
    if (e.family === 'solana') {
      const ok = !!rpc && rpc.network === 'mainnet';
      return {id: e.id, title: e.title, description: e.description, group: e.group, family: e.family, path: e.path, docsUrl: e.docsUrl, mode: e.mode, shape: e.shape,
        requires: e.requires, requiresLabel: 'Solana RPC (no key)', params: e.params, fields: e.fields ?? [], seriesKeys: [], notes: e.notes, attribution: ATTRIBUTION.solana,
        availability: {fixture: true, live: ok, reason: ok ? null : 'No Solana mainnet RPC endpoint is configured on this server'}};
    }
    const entitled = satisfies(tier, e.requires);
    return {id: e.id, title: e.title, description: e.description, group: e.group, family: e.family, path: e.path, docsUrl: e.docsUrl, mode: e.mode, shape: e.shape,
      requires: e.requires, requiresLabel: REQUIREMENT_LABEL[e.requires], params: e.params, fields: e.fields ?? [], seriesKeys: e.seriesKeys ?? [], notes: e.notes,
      attribution: ATTRIBUTION[e.family],
      availability: {fixture: true, [e.mode]: ingestor.configured && entitled, reason: !ingestor.configured ? 'No CoinGecko API key is configured on this server' : !entitled ? `Needs ${REQUIREMENT_LABEL[e.requires]}` : null}};
  }

  function catalog() {
    const s = stream?.status();
    return {
      tier, configured: ingestor.configured,
      modes: [
        // Live mode is offered when any live source is: Solana mainnet RPC needs no key, CoinGecko does.
        {id: 'live', label: ingestor.configured ? 'Live data' : 'Live Solana data', available: ingestor.configured || rpc?.network === 'mainnet',
          description: ingestor.configured ? 'Latest observations (CoinGecko, GeckoTerminal, Solana mainnet RPC), cached briefly and shared by every app.' : 'Current Solana mainnet state over public RPC. CoinGecko datasets need a server API key.'},
        {id: 'historical', label: 'Authorized historical data', available: ingestor.configured, description: 'Past windows from CoinGecko historical endpoints, limited by your plan.'},
        {id: 'fixture', label: 'Synthetic development fixtures', available: true, description: 'Deterministic made-up data for building and testing. Never market data.'},
      ],
      entries: [...CATALOG.map(describe), {...STREAM_ENTRY, params: [{name: 'ids', label: 'Coins', kind: 'coin_ids', required: true, max: 25, description: 'Comma-separated coin ids (max 25)'}], seriesKeys: [], attribution: ATTRIBUTION.coingecko,
        requiresLabel: REQUIREMENT_LABEL.basic, availability: {fixture: false, live: !!s?.enabled, reason: s?.enabled ? null : s?.reason ?? 'Streaming is not configured'}}],
      unsupported: UNSUPPORTED,
    };
  }

  const entryOr404 = (id: string) => {
    const e = catalogEntry(id);
    if (!e) throw new AppError(404, 'not_found', `Unknown dataset "${id}"`);
    return e;
  };

  function params(e: CatalogEntry, raw: Record<string, unknown>): Params {
    try { return validateParams(e, raw); }
    catch (err) { if (err instanceof ParamError) throw new AppError(400, 'validation_failed', err.message, {details: err.issues}); throw err; }
  }

  function normalize(e: CatalogEntry, payload: unknown, p: Params, call: {endpoint: string; path: string; query: Record<string, string>} | null, observedAt?: number): NormalizedData {
    try { return e.normalize(payload, p, observedAt); }
    catch (err) {
      const message = `Unexpected ${e.title} payload: ${err instanceof PayloadError ? err.message : 'malformed data'}`;
      if (call) ingestor.reportInvalidPayload(call, message);
      throw new AppError(502, 'provider_payload_invalid', message);
    }
  }

  function warningsFor(data: NormalizedData, freshness: Freshness, extra: string[] = []): string[] {
    const w = [...extra];
    if (freshness.status === 'stale') w.push(freshness.note);
    if (freshness.providerLagging) w.push(freshness.note);
    if (data.rejected) w.push(`${data.rejected} malformed provider record(s) were rejected during validation and are not shown.`);
    if (data.kind === 'dataset' && !data.dataset.rows.length) w.push('The provider returned no records for this request.');
    return [...new Set(w)];
  }

  /**
   * A trailing history that starts well after the requested lookback (a young asset, or a plan's
   * history limit) is said so: "90-day return" must not be read over 40 days without a warning.
   */
  function historyShortfall(data: NormalizedData, p: Params): string[] {
    const days = Number(p.days);
    if (!Number.isFinite(days) || days <= 0) return [];
    const times = data.kind === 'series' ? (data.series.price ?? Object.values(data.series)[0])?.points.filter(([, v]) => v !== null).map(([t]) => t) ?? []
      : data.kind === 'ohlcv' ? data.ohlcv.candles.map(c => c.t) : [];
    if (times.length < 2) return [];
    const covered = (times[times.length - 1]! - times[0]!) / 86_400_000;
    if (covered >= days - Math.max(2, days * 0.05)) return [];
    return [`The provider returned ${covered < 1 ? 'less than a day' : `about ${Math.round(covered)} day(s)`} of history for the requested ${days}. Changes, returns and volatility cover only the observed period.`];
  }

  function subjectFor(e: CatalogEntry, p: Params, data: NormalizedData): AssetRef | null {
    if (e.subject) return e.subject(p);
    if (data.kind === 'dataset' && data.dataset.rows.length === 1) {
      const r = data.dataset.rows[0]!;
      return {kind: e.subjectKind, provider: e.family, id: String(r.id), ...(typeof r.name === 'string' ? {name: r.name} : {})};
    }
    return null;
  }

  async function dataset(id: string, raw: Record<string, unknown>, mode: DataMode, {allowStale = false}: {allowStale?: boolean} = {}): Promise<DatasetResult> {
    if (id === STREAM_ENTRY.id) return streamDataset(raw, mode);
    const e = entryOr404(id);
    const p = params(e, raw);
    const window = e.window(p);
    const ttlMs = e.ttlMs(p);
    const base = {endpoint: e.id, title: e.title, mode, params: p, window, notes: e.notes};

    if (mode === 'fixture') {
      const data = normalize(e, e.fixture(p, seeded(fixtureSeed(e, p))), p, null, FIXTURE_ANCHOR);
      const freshness = assessFreshness({mode, retrievedAt: null, observedAt: null, now: now(), ttlMs, providerMaxLagMs: null});
      return {...base, data, freshness, refresh: {mode: 'static-fixture', ttlSeconds: 0}, subject: subjectFor(e, p, data),
        provenance: {provider: 'Synthetic fixture', endpoint: e.id, path: e.path, docsUrl: e.docsUrl, mode, retrievedAt: null, cached: false, attribution: ATTRIBUTION.fixture},
        warnings: ['Synthetic development fixture: made-up values in the shape of the real endpoint. Not market data.']};
    }
    if (e.load) return solanaDataset(e, p, mode, base, ttlMs);
    if (mode !== e.mode) throw new AppError(400, 'bad_request', e.mode === 'historical' ? `${e.title} is historical data; use historical mode` : `${e.title} provides latest observations; use live mode`);
    if (!ingestor.configured) throw new AppError(502, 'provider_not_configured', 'Set CG_API_KEY on the server to use CoinGecko data');
    if (!satisfies(tier, e.requires)) throw new AppError(403, 'plan_required', `${e.title} needs the ${REQUIREMENT_LABEL[e.requires]}; this server is configured for the ${tier} plan`);
    const denied = e.allowed?.(p, tier, now());
    if (denied) throw new AppError(/plan/i.test(denied) ? 403 : 400, /plan/i.test(denied) ? 'plan_required' : 'validation_failed', denied);

    const req = e.request(p);
    const call = {endpoint: e.id, ttlMs, ...req};
    let fetched, payload: unknown;
    const batchIds = e.batch ? String(p[e.batch.param] ?? '') : '';
    if (e.batch && batchIds && !(e.id === 'coins.markets' && p.category)) {
      const ids = batchIds.split(',');
      const others = {...p};
      delete others[e.batch.param];
      const b = e.batch;
      const r = await ingestor.fetchBatched({endpoint: e.id, ttlMs, max: b.max, group: `${e.id}:${JSON.stringify(Object.entries(others).sort())}`,
        build: chunk => e.request({...p, [b.param]: chunk.join(',')}), items: b.items}, ids, {allowStale});
      fetched = r;
      payload = b.assemble(ids.map(i => r.items.get(i)).filter(x => x !== undefined));
    } else {
      fetched = await ingestor.fetch(call, {allowStale});
      payload = fetched.payload;
    }
    const data = normalize(e, payload, p, fetched.cached ? null : call, fetched.retrievedAt ? Date.parse(fetched.retrievedAt) : undefined);
    const freshness = assessFreshness({mode, retrievedAt: fetched.retrievedAt, observedAt: data.observedAt, now: now(), ttlMs, providerMaxLagMs: e.providerMaxLagMs});
    return {...base, data, freshness, refresh: {mode: 'cached-on-demand', ttlSeconds: Math.round(ttlMs / 1000)}, subject: subjectFor(e, p, data),
      provenance: {provider: e.family === 'geckoterminal' ? 'GeckoTerminal (CoinGecko API)' : 'CoinGecko', endpoint: e.id, path: e.path, docsUrl: e.docsUrl, mode, retrievedAt: fetched.retrievedAt, cached: fetched.cached, attribution: ATTRIBUTION[e.family]},
      warnings: warningsFor(data, freshness, [...(fetched.stale ? [`Showing the last successful data because CoinGecko is unavailable (${fetched.staleBecause?.message ?? 'error'}).`] : []), ...historyShortfall(data, p)])};
  }

  async function solanaDataset(e: CatalogEntry, p: Params, mode: DataMode, base: Pick<DatasetResult, 'endpoint' | 'title' | 'mode' | 'params' | 'window' | 'notes'>, ttlMs: number): Promise<DatasetResult> {
    if (mode !== 'live') throw new AppError(400, 'bad_request', `${e.title} provides current on-chain state; use live mode`);
    if (!rpc || rpc.network !== 'mainnet') throw new AppError(502, 'provider_not_configured', 'No Solana mainnet RPC endpoint is configured on this server');
    const retrievedAt = new Date(now()).toISOString();
    const payload = await e.load!(rpc as SolanaRpc, p);
    const data = normalize(e, payload, p, null, now());
    const freshness = assessFreshness({mode, retrievedAt, observedAt: data.observedAt, now: now(), ttlMs, providerMaxLagMs: null});
    return {...base, data, freshness, refresh: {mode: 'cached-on-demand', ttlSeconds: Math.round(ttlMs / 1000)}, subject: subjectFor(e, p, data),
      provenance: {provider: 'Solana JSON-RPC (mainnet-beta)', endpoint: e.id, path: e.path, docsUrl: e.docsUrl, mode, retrievedAt, cached: false, attribution: ATTRIBUTION.solana},
      warnings: warningsFor(data, freshness, [])};
  }

  function streamDataset(raw: Record<string, unknown>, mode: DataMode): DatasetResult {
    if (mode !== 'live') throw new AppError(400, 'bad_request', 'Streaming prices are live data only');
    const ids = String(raw.ids ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (!ids.length || ids.length > 25 || ids.some(i => !/^[a-z0-9][a-z0-9-]{0,99}$/.test(i)) || Object.keys(raw).some(k => k !== 'ids')) throw new AppError(400, 'validation_failed', 'Coins: give 1–25 CoinGecko coin ids');
    const s = stream?.status();
    if (!stream || !s?.enabled) throw new AppError(503, 'stream_unavailable', s?.reason ?? 'Streaming is not configured on this server');
    if (s.state === 'paused') throw new AppError(503, 'provider_credits_exhausted', s.reason ?? 'Streaming is paused');
    const tracked = stream.track(ids);
    const quotes = tracked.map(i => stream.quote(i)).filter(q => q !== null);
    const newest = quotes.reduce<string | null>((a, q) => q.receivedAt > (a ?? '') ? q.receivedAt : a, null);
    const observed = quotes.reduce<string | null>((a, q) => q.observedAt && q.observedAt > (a ?? '') ? q.observedAt : a, null);
    const dataset: Dataset = {type: 'dataset', fields: STREAM_ENTRY.fields, rows: quotes.map(q => ({id: q.id, name: q.id, price: q.price, change_24h: q.change24h, market_cap: q.marketCap, volume_24h: q.volume24h, last_updated: q.observedAt}))};
    const data: NormalizedData = {kind: 'dataset', dataset, rejected: 0, observedAt: observed};
    const freshness = assessFreshness({mode, retrievedAt: newest, observedAt: observed, now: now(), ttlMs: 60_000, providerMaxLagMs: 5 * 60_000});
    const missing = ids.filter(i => !quotes.some(q => q.id === i));
    return {endpoint: STREAM_ENTRY.id, title: STREAM_ENTRY.title, mode, params: {ids: ids.join(',')}, data, freshness, window: {kind: 'instant', description: 'Latest streamed update per coin'},
      refresh: {mode: 'stream', ttlSeconds: 60}, notes: STREAM_ENTRY.notes, subject: null,
      provenance: {provider: 'CoinGecko', endpoint: STREAM_ENTRY.id, path: STREAM_ENTRY.path, docsUrl: STREAM_ENTRY.docsUrl, mode, retrievedAt: newest, cached: true, attribution: ATTRIBUTION.coingecko},
      warnings: missing.length ? [`No streamed update yet for ${missing.join(', ')}${tracked.length < ids.length ? ' (subscription limit reached)' : ''}.`] : []};
  }

  async function resolve(raw: unknown, mode: DataMode): Promise<{object: MarketObject; sources: DatasetResult[]}> {
    let def;
    try { def = validateDefinition(raw); }
    catch (e) { if (e instanceof SpecError) throw new AppError(400, 'validation_failed', e.message, {details: e.issues}); throw e; }
    const e = entryOr404(def.dataset);
    const allowStale = def.failurePolicy === 'serve-stale-labelled';
    const primary = await dataset(def.dataset, def.params, mode, {allowStale});
    const t = def.transform;
    const benchmark = t.benchmark && (t.op === 'relative_performance' || t.op === 'correlation') ? await dataset(def.dataset, t.benchmark.params, mode, {allowStale}) : undefined;
    const components = t.op === 'weighted_index' && t.components ? await Promise.all(t.components.map(c => dataset(def.dataset, c.params, mode, {allowStale}))) : undefined;
    const all = [primary, ...(benchmark ? [benchmark] : []), ...(components ?? [])];
    // The object is only as fresh as its stalest input.
    const freshness = all.find(d => d.freshness.status === 'stale')?.freshness ?? primary.freshness;
    const label = (m: string) => e.fields?.find(f => f.name === m)?.label ?? e.seriesKeys?.find(k => k.name === m)?.label ?? m;
    const rows = primary.data.kind === 'dataset' ? primary.data.dataset.rows : [];
    try {
      const object = resolveDefinition(def, {
        primary: primary.data, ...(benchmark ? {benchmark: benchmark.data} : {}), ...(components ? {components: components.map(c => c.data)} : {}),
        provenance: primary.provenance, window: primary.window, refresh: primary.refresh, freshness, metricLabel: label,
        subjectRef: id => { const r = rows.find(x => x.id === id); return r ? {kind: e.subjectKind, provider: primary.mode === 'fixture' ? 'fixture' : e.family, id, ...(typeof r.name === 'string' ? {name: r.name} : {}), ...(typeof r.symbol === 'string' ? {symbol: r.symbol} : {})} : primary.subject; },
      });
      return {object: primary.subject && !object.subject ? {...object, subject: primary.subject} : object, sources: all};
    } catch (err) {
      if (err instanceof ResolveError || err instanceof TransformError) throw new AppError(422, 'validation_failed', err.message);
      throw err;
    }
  }

  return {catalog, dataset, resolve, tier, health: () => ({...ingestor.health(), stream: stream?.status() ?? null})};
}

export type MarketService = ReturnType<typeof createMarketService>;
