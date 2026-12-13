// Centralized market-data ingestion. Every upstream CoinGecko request in FOUNDRY goes through one
// Ingestor, so published applications can never call the provider directly or uncontrollably:
//
//   cache (bounded LRU, entries + bytes, TTL ≤ 24 h)  →  in-flight de-duplication  →  batching
//   →  backoff/cooldown check  →  per-minute rate limit  →  daily/monthly credit budget  →  fetch
//
// Failures are classified (bad key, rate limited, provider down, not found, rejected request) and
// tracked per endpoint for health reporting. Stale data is only served when the caller explicitly
// allows it, and is always labelled. Synthetic data is never substituted here.
import {AppError} from '../errors.ts';
import type {Logger} from '../logger.ts';
import {hostFor, type Tier} from './plans.ts';

export type Fetcher = (url: string, init: {headers: Record<string, string>; signal: AbortSignal}) => Promise<{ok: boolean; status: number; json(): Promise<unknown>; text?(): Promise<string>; headers?: {get(name: string): string | null}}>;

/** CoinGecko terms: cached data must be refreshed at least every 24 hours. Nothing older is ever served. */
export const MAX_DATA_AGE_MS = 24 * 60 * 60 * 1000;

export interface IngestorOptions {
  key?: string;
  tier?: Tier;
  fetcher?: Fetcher;
  now?: () => number;
  /** Upstream requests per minute (successful or not — failed calls count toward provider limits too). */
  rateLimitPerMinute?: number;
  /** Credit budgets (1 credit per successful call, 0.1 per WebSocket message). null = no FOUNDRY cap. */
  creditBudget?: {daily: number | null; monthly: number | null};
  cache?: {maxEntries: number; maxBytes: number};
  timeoutMs?: number;
  backoff?: {baseMs: number; maxMs: number};
  /** How long concurrent batchable requests wait to be merged. */
  batchWindowMs?: number;
  logger?: Pick<Logger, 'debug' | 'info' | 'warn'>;
  /** Durable credit totals shared by every instance (see `CreditStore`). Without it, counts are per process. */
  creditStore?: CreditStore;
}

/** Adds `delta` credits to both periods atomically and returns the new totals (delta 0 just reads them). */
export type CreditStore = (delta: number, day: string, month: string) => Promise<{day: number; month: number}>;

export interface UpstreamCall {
  /** Catalog endpoint id (health, backoff and logging are tracked per endpoint). */
  endpoint: string;
  path: string;
  query: Record<string, string>;
  ttlMs: number;
}

export interface Fetched {
  payload: unknown;
  retrievedAt: string;
  ageMs: number;
  cached: boolean;
  /** True when served past its TTL because the provider failed and the caller allowed stale data. */
  stale: boolean;
  /** The failure that caused a stale response. */
  staleBecause?: {code: string; message: string};
}

export interface FetchOptions { allowStale?: boolean }

export interface BatchCall {
  endpoint: string;
  ttlMs: number;
  /** Identifies requests that may be merged (same endpoint and same non-list parameters). */
  group: string;
  max: number;
  build(ids: string[]): {path: string; query: Record<string, string>};
  items(payload: unknown): [string, unknown][];
}

export type HealthStatus = 'healthy' | 'degraded' | 'down' | 'unconfigured';
export interface EndpointHealth {
  status: HealthStatus;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastFailure: {at: string; code: string; status: number | null; message: string} | null;
  avgLatencyMs: number | null;
  cooldownSeconds: number;
}

export interface IngestorStats {
  upstreamCalls: number;
  cacheHits: number;
  staleServed: number;
  deduplicated: number;
  batchedRequests: number;
  batchItemsFromCache: number;
  failures: number;
  rateLimited: number;
  creditRejections: number;
  cache: {entries: number; bytes: number; maxEntries: number; maxBytes: number};
  credits: {today: number; month: number; dailyBudget: number | null; monthlyBudget: number | null};
  rate: {lastMinute: number; perMinute: number};
}

export interface ProviderHealth {
  provider: 'CoinGecko';
  configured: boolean;
  tier: Tier;
  status: HealthStatus;
  cooldownSeconds: number;
  endpoints: Record<string, EndpointHealth>;
  stats: IngestorStats;
}

export interface Ingestor {
  readonly configured: boolean;
  readonly tier: Tier;
  fetch(call: UpstreamCall, opts?: FetchOptions): Promise<Fetched>;
  fetchBatched(call: BatchCall, ids: string[], opts?: FetchOptions): Promise<Fetched & {items: Map<string, unknown>}>;
  /** The payload of a successful response failed validation: drop it from the cache and count a failure. */
  reportInvalidPayload(call: Pick<UpstreamCall, 'endpoint' | 'path' | 'query'>, message: string): void;
  /** Charge credits consumed outside REST (e.g. WebSocket messages); false if over budget. */
  chargeCredits(credits: number): boolean;
  /** Persists pending credit charges and adopts the shared totals; false if the store was unreachable. */
  syncCredits(): Promise<boolean>;
  health(): ProviderHealth;
  stats(): IngestorStats;
}

// ── Building blocks ────────────────────────────────────────────────────────

/** Sliding one-minute window. */
export function createRateLimiter(perMinute: number, now: () => number) {
  const times: number[] = [];
  const prune = () => { const t = now(); while (times.length && t - times[0]! >= 60_000) times.shift(); };
  return {
    /** Seconds until a slot frees up, or 0 if a request may proceed now (and records it). */
    take(): number {
      prune();
      if (times.length >= perMinute) return Math.max(1, Math.ceil((times[0]! + 60_000 - now()) / 1000));
      times.push(now());
      return 0;
    },
    count: () => { prune(); return times.length; },
  };
}

/**
 * Credits per UTC day and UTC month. Charges are counted in memory at once (so a burst cannot overspend
 * between syncs) and written through `store` by `sync()`, which also adopts the shared totals: after a
 * restart, or with several instances, the budget is the one recorded in the database.
 */
export function createCreditLedger(budget: {daily: number | null; monthly: number | null}, now: () => number, store?: CreditStore) {
  let day = '', month = '', today = 0, thisMonth = 0, pending = 0;
  const roll = () => {
    const iso = new Date(now()).toISOString();
    if (iso.slice(0, 10) !== day) { day = iso.slice(0, 10); today = 0; }
    if (iso.slice(0, 7) !== month) { month = iso.slice(0, 7); thisMonth = 0; }
  };
  const secondsUntil = (scope: 'day' | 'month') => {
    const d = new Date(now());
    const next = scope === 'day' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return Math.max(1, Math.ceil((next - now()) / 1000));
  };
  return {
    /** null if `credits` fit in both budgets, else which budget is exhausted and when it resets. */
    check(credits: number): {scope: 'daily' | 'monthly'; retryAfter: number} | null {
      roll();
      if (budget.daily !== null && today + credits > budget.daily) return {scope: 'daily', retryAfter: secondsUntil('day')};
      if (budget.monthly !== null && thisMonth + credits > budget.monthly) return {scope: 'monthly', retryAfter: secondsUntil('month')};
      return null;
    },
    charge(credits: number) { roll(); today += credits; thisMonth += credits; pending += credits; },
    /** Writes pending charges and adopts the shared totals. A failed write keeps them pending for the next sync. */
    async sync(): Promise<boolean> {
      if (!store) return true;
      roll();
      const delta = pending, d = day, m = month;
      pending = 0;
      try {
        const t = await store(delta, `day:${d}`, `month:${m}`);
        roll();
        // Charges made while the write was in flight are still local; add them on top of the shared totals.
        if (day === d) today = t.day + pending;
        if (month === m) thisMonth = t.month + pending;
        return true;
      } catch { pending += delta; return false; }
    },
    usage: () => { roll(); return {today: Math.round(today * 10) / 10, month: Math.round(thisMonth * 10) / 10, dailyBudget: budget.daily, monthlyBudget: budget.monthly}; },
  };
}

interface CacheEntry { payload: unknown; time: number; bytes: number }

/** LRU cache bounded by entry count and approximate payload size. */
export function createBoundedCache(maxEntries: number, maxBytes: number) {
  const map = new Map<string, CacheEntry>();
  let bytes = 0;
  const remove = (k: string) => { const e = map.get(k); if (e) { bytes -= e.bytes; map.delete(k); } };
  return {
    get(k: string): CacheEntry | undefined {
      const e = map.get(k);
      if (e) { map.delete(k); map.set(k, e); } // refresh recency
      return e;
    },
    set(k: string, payload: unknown, time: number) {
      remove(k);
      const size = JSON.stringify(payload ?? null).length;
      if (size > maxBytes) return; // never cache something larger than the whole budget
      map.set(k, {payload, time, bytes: size});
      bytes += size;
      while (map.size > maxEntries || bytes > maxBytes) remove(map.keys().next().value!);
    },
    delete: remove,
    /** Drops entries older than `maxAgeMs`. */
    sweep(now: number, maxAgeMs: number) { for (const [k, e] of map) if (now - e.time > maxAgeMs) remove(k); },
    size: () => ({entries: map.size, bytes}),
  };
}

const keyOf = (path: string, query: Record<string, string>) => `${path}?${new URLSearchParams(Object.entries(query).sort(([a], [b]) => a < b ? -1 : 1))}`;

// ── Ingestor ───────────────────────────────────────────────────────────────

export function createIngestor(opts: IngestorOptions = {}): Ingestor {
  const {key = '', tier = 'demo', fetcher = fetch as unknown as Fetcher, now = Date.now, rateLimitPerMinute = 30, creditBudget = {daily: null, monthly: null},
    cache: cacheOpts = {maxEntries: 500, maxBytes: 32 * 1024 * 1024}, timeoutMs = 8_000, backoff = {baseMs: 5_000, maxMs: 300_000}, batchWindowMs = 10, logger} = opts;
  const host = hostFor(tier);
  const cache = createBoundedCache(cacheOpts.maxEntries, cacheOpts.maxBytes);
  const limiter = createRateLimiter(rateLimitPerMinute, now);
  const ledger = createCreditLedger(creditBudget, now, opts.creditStore);
  const inflight = new Map<string, Promise<Fetched>>();
  const cooldowns = new Map<string, {count: number; until: number}>(); // key: endpoint id or '*' (provider-wide)
  const health = new Map<string, {successes: number; failures: number; consecutive: number; lastSuccessAt: number | null; lastFailure: EndpointHealth['lastFailure']; latency: number | null}>();
  const stats = {upstreamCalls: 0, cacheHits: 0, staleServed: 0, deduplicated: 0, batchedRequests: 0, batchItemsFromCache: 0, failures: 0, rateLimited: 0, creditRejections: 0};

  const h = (endpoint: string) => {
    let e = health.get(endpoint);
    if (!e) { e = {successes: 0, failures: 0, consecutive: 0, lastSuccessAt: null, lastFailure: null, latency: null}; health.set(endpoint, e); }
    return e;
  };
  const cooling = (endpoint: string) => {
    const t = now();
    const hits = [cooldowns.get('*'), cooldowns.get(endpoint)].filter((c): c is {count: number; until: number} => !!c && c.until > t);
    return hits.length ? Math.max(...hits.map(c => c.until)) : 0;
  };
  const coolDown = (scope: string, hintedSeconds?: number) => {
    const prev = cooldowns.get(scope)?.count ?? 0;
    const wait = Math.min(backoff.maxMs, backoff.baseMs * 2 ** prev);
    cooldowns.set(scope, {count: prev + 1, until: now() + Math.max(wait, (hintedSeconds ?? 0) * 1000)});
  };
  const fail = (endpoint: string, err: AppError, upstreamStatus: number | null) => {
    stats.failures++;
    const e = h(endpoint);
    e.failures++; e.consecutive++;
    e.lastFailure = {at: new Date(now()).toISOString(), code: err.code, status: upstreamStatus, message: err.message};
    logger?.warn('upstream request failed', {provider: 'coingecko', endpoint, code: err.code, upstreamStatus});
  };

  /** Classifies a non-2xx response. Rate limiting and bad keys pause the whole provider. */
  function classify(endpoint: string, status: number, retryAfter: number | undefined): AppError {
    const ra = retryAfter !== undefined ? {retryAfter} : {};
    if (status === 401 || status === 403) { coolDown('*', 60); return new AppError(502, 'provider_auth_failed', `CoinGecko rejected the API key (${status}). Check CG_API_KEY and that CG_TIER matches your plan.`, ra); }
    if (status === 429) { coolDown('*', retryAfter ?? 60); return new AppError(503, 'provider_rate_limited', 'CoinGecko rate limit reached (429); requests are paused', ra); }
    if (status === 404) return new AppError(404, 'provider_not_found', 'CoinGecko has no data for this asset or address');
    if (status >= 400 && status < 500) return new AppError(502, 'provider_rejected_request', `CoinGecko rejected the request (${status})`);
    coolDown(endpoint, retryAfter);
    return new AppError(502, 'provider_error', `CoinGecko responded ${status}`, ra);
  }

  /** Pre-flight checks before spending a request: configuration, cooldown, rate limit, credits. */
  function preflight(endpoint: string): AppError | null {
    const until = cooling(endpoint);
    if (until) { const seconds = Math.ceil((until - now()) / 1000); return new AppError(503, 'provider_unavailable', `CoinGecko is cooling down after an error; retry in ${seconds}s`, {retryAfter: seconds}); }
    const credits = ledger.check(1);
    if (credits) { stats.creditRejections++; return new AppError(503, 'provider_credits_exhausted', `FOUNDRY's ${credits.scope} CoinGecko credit budget is used up`, {retryAfter: credits.retryAfter}); }
    const wait = limiter.take();
    if (wait) { stats.rateLimited++; return new AppError(503, 'provider_budget_exhausted', 'Live data request budget reached; try again shortly', {retryAfter: wait}); }
    return null;
  }

  async function upstream(endpoint: string, path: string, query: Record<string, string>): Promise<unknown> {
    const blocked = preflight(endpoint);
    if (blocked) throw blocked;
    stats.upstreamCalls++;
    const started = now();
    const url = `${host.baseUrl}${path}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`;
    let status: number | null = null;
    try {
      const res = await fetcher(url, {headers: {[host.header]: key, accept: 'application/json'}, signal: AbortSignal.timeout(timeoutMs)});
      status = res.status;
      if (!res.ok) {
        const ra = Number(res.headers?.get('retry-after'));
        throw classify(endpoint, res.status, Number.isFinite(ra) && ra > 0 ? ra : undefined);
      }
      let payload: unknown;
      try { payload = await res.json(); } catch { coolDown(endpoint); throw new AppError(502, 'provider_payload_invalid', 'CoinGecko returned a response that is not JSON'); }
      ledger.charge(1); // docs: each successful (HTTP 200) call deducts one credit
      const e = h(endpoint), ms = now() - started;
      e.successes++; e.consecutive = 0; e.lastSuccessAt = now(); e.latency = e.latency === null ? ms : e.latency * 0.8 + ms * 0.2;
      cooldowns.delete(endpoint);
      if (cooldowns.get('*') && cooldowns.get('*')!.until <= now()) cooldowns.delete('*');
      logger?.debug('upstream request', {provider: 'coingecko', endpoint, path, status, ms});
      return payload;
    } catch (e) {
      const err = e instanceof AppError ? e
        : e instanceof Error && e.name === 'TimeoutError' ? new AppError(502, 'provider_error', 'CoinGecko request timed out', {cause: e})
        : new AppError(502, 'provider_error', `CoinGecko request failed: ${e instanceof Error ? e.message.slice(0, 120) : 'unknown error'}`, {cause: e});
      if (!(e instanceof AppError)) coolDown(endpoint);
      fail(endpoint, err, status);
      throw err;
    }
  }

  const age = (e: {time: number}) => now() - e.time;
  const stale = (k: string, err: AppError): Fetched | null => {
    const e = cache.get(k);
    if (!e || age(e) > MAX_DATA_AGE_MS) return null;
    stats.staleServed++;
    return {payload: e.payload, retrievedAt: new Date(e.time).toISOString(), ageMs: age(e), cached: true, stale: true, staleBecause: {code: err.code, message: err.message}};
  };
  const notConfigured = () => new AppError(502, 'provider_not_configured', 'Set CG_API_KEY on the server to use live data');

  async function fetchOne(call: UpstreamCall, o: FetchOptions = {}): Promise<Fetched> {
    if (!key) throw notConfigured();
    const k = keyOf(call.path, call.query);
    const ttl = Math.min(call.ttlMs, MAX_DATA_AGE_MS);
    const hit = cache.get(k);
    if (hit && age(hit) < ttl) { stats.cacheHits++; return {payload: hit.payload, retrievedAt: new Date(hit.time).toISOString(), ageMs: age(hit), cached: true, stale: false}; }
    const pending = inflight.get(k);
    if (pending) { stats.deduplicated++; return pending; }
    const task = (async () => {
      try {
        const payload = await upstream(call.endpoint, call.path, call.query);
        cache.set(k, payload, now());
        return {payload, retrievedAt: new Date(now()).toISOString(), ageMs: 0, cached: false, stale: false};
      } catch (e) {
        if (o.allowStale && e instanceof AppError && e.code !== 'provider_not_found' && e.code !== 'provider_rejected_request') { const s = stale(k, e); if (s) return s; }
        throw e;
      }
    })();
    inflight.set(k, task);
    try { return await task; } finally { inflight.delete(k); }
  }

  // Batching: concurrent requests for different subsets of one list endpoint are merged.
  interface Waiter { ids: string[]; opts: FetchOptions; resolve(v: Fetched & {items: Map<string, unknown>}): void; reject(e: unknown): void }
  const batches = new Map<string, {call: BatchCall; waiters: Waiter[]}>();
  const itemKey = (group: string, id: string) => `${group}#item:${id}`;
  const itemsInFlight = new Map<string, Promise<AppError | null>>();

  async function flush(group: string) {
    const b = batches.get(group);
    batches.delete(group);
    if (!b) return;
    const {call, waiters} = b;
    const ttl = Math.min(call.ttlMs, MAX_DATA_AGE_MS);
    const wanted = [...new Set(waiters.flatMap(w => w.ids))];
    const missing = wanted.filter(id => { const e = cache.get(itemKey(group, id)); return !(e && age(e) < ttl); });
    stats.batchItemsFromCache += wanted.length - missing.length;
    const failures = new Map<string, AppError>();
    const fetchedAt = new Map<string, number>();
    // Items another batch is already fetching are awaited, not requested again: without this, a refresh
    // arriving while that upstream call is in flight would miss the cache and pay for the same coins twice.
    const joined = missing.filter(id => itemsInFlight.has(itemKey(group, id)));
    const toFetch = missing.filter(id => !itemsInFlight.has(itemKey(group, id)));
    const fetchChunk = async (chunk: string[]): Promise<AppError | null> => {
      const req = call.build(chunk);
      try {
        const payload = await upstream(call.endpoint, req.path, req.query);
        let entries: [string, unknown][];
        try { entries = call.items(payload); }
        catch (e) {
          // A wrong envelope is a provider fault, never "no matching items".
          const message = `CoinGecko returned an unexpected response: ${e instanceof Error ? e.message : 'unreadable'}`;
          api.reportInvalidPayload({endpoint: call.endpoint, ...req}, message);
          throw new AppError(502, 'provider_payload_invalid', message);
        }
        const t = now();
        for (const [id, item] of entries) cache.set(itemKey(group, id), item, t);
        return null;
      } catch (e) {
        return e instanceof AppError ? e : new AppError(502, 'provider_error', 'CoinGecko request failed');
      }
    };
    const owned: Promise<unknown>[] = [];
    for (let i = 0; i < toFetch.length; i += call.max) {
      const chunk = toFetch.slice(i, i + call.max);
      const task = fetchChunk(chunk);
      for (const id of chunk) itemsInFlight.set(itemKey(group, id), task);
      owned.push(task.finally(() => { for (const id of chunk) if (itemsInFlight.get(itemKey(group, id)) === task) itemsInFlight.delete(itemKey(group, id)); }));
    }
    const waits = [...toFetch, ...joined].map(async id => {
      const err = await itemsInFlight.get(itemKey(group, id));
      if (err) failures.set(id, err); else fetchedAt.set(id, now());
    });
    if (joined.length) stats.deduplicated += joined.length;
    await Promise.all(waits);
    await Promise.all(owned);
    for (const w of waiters) {
      const items = new Map<string, unknown>();
      let oldest = now(), anyStale: AppError | null = null, failed: AppError | null = null, fromCache = true;
      for (const id of w.ids) {
        const err = failures.get(id);
        const e = cache.get(itemKey(group, id));
        if (err) {
          if (w.opts.allowStale && e && age(e) <= MAX_DATA_AGE_MS && err.code !== 'provider_not_found') { items.set(id, e.payload); oldest = Math.min(oldest, e.time); anyStale = err; stats.staleServed++; }
          else { failed = err; break; }
        } else if (e) { items.set(id, e.payload); oldest = Math.min(oldest, e.time); if (fetchedAt.has(id)) fromCache = false; }
        // else: the provider returned nothing for this id (unknown id): it is simply absent.
      }
      if (failed) { w.reject(failed); continue; }
      w.resolve({payload: null, items, retrievedAt: new Date(oldest).toISOString(), ageMs: now() - oldest, cached: fromCache, stale: !!anyStale, ...(anyStale ? {staleBecause: {code: anyStale.code, message: anyStale.message}} : {})});
    }
  }

  const api: Ingestor = {
    configured: !!key,
    tier,
    fetch: fetchOne,
    fetchBatched(call, ids, o = {}) {
      if (!key) return Promise.reject(notConfigured());
      stats.batchedRequests++;
      return new Promise((resolve, reject) => {
        let b = batches.get(call.group);
        if (!b) { b = {call, waiters: []}; batches.set(call.group, b); setTimeout(() => void flush(call.group), batchWindowMs); }
        b.waiters.push({ids, opts: o, resolve, reject});
      });
    },
    reportInvalidPayload(call, message) {
      cache.delete(keyOf(call.path, call.query));
      coolDown(call.endpoint);
      fail(call.endpoint, new AppError(502, 'provider_payload_invalid', message), 200);
    },
    syncCredits: () => ledger.sync(),
    chargeCredits(credits) {
      if (ledger.check(credits)) { stats.creditRejections++; return false; }
      ledger.charge(credits);
      return true;
    },
    stats() {
      cache.sweep(now(), MAX_DATA_AGE_MS);
      return {...stats, cache: {...cache.size(), maxEntries: cacheOpts.maxEntries, maxBytes: cacheOpts.maxBytes}, credits: ledger.usage(), rate: {lastMinute: limiter.count(), perMinute: rateLimitPerMinute}};
    },
    health() {
      const endpoints: Record<string, EndpointHealth> = {};
      const providerCooldown = cooling('*');
      for (const [id, e] of health) {
        const cd = cooling(id);
        const recentFailure = e.lastFailure !== null && now() - Date.parse(e.lastFailure.at) < 5 * 60_000;
        const status: HealthStatus = cd || e.consecutive >= 3 ? 'down' : recentFailure ? 'degraded' : 'healthy';
        endpoints[id] = {status, successes: e.successes, failures: e.failures, consecutiveFailures: e.consecutive, lastSuccessAt: e.lastSuccessAt === null ? null : new Date(e.lastSuccessAt).toISOString(),
          lastFailure: e.lastFailure, avgLatencyMs: e.latency === null ? null : Math.round(e.latency), cooldownSeconds: cd ? Math.ceil((cd - now()) / 1000) : 0};
      }
      const list = Object.values(endpoints);
      const status: HealthStatus = !key ? 'unconfigured' : providerCooldown ? 'down' : list.some(e => e.status !== 'healthy') ? 'degraded' : 'healthy';
      return {provider: 'CoinGecko', configured: !!key, tier, status, cooldownSeconds: providerCooldown ? Math.ceil((providerCooldown - now()) / 1000) : 0, endpoints, stats: this.stats()};
    },
  };
  return api;
}
