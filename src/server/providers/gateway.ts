// v0.2 live-snapshot gateway (`/api/market?mode=live`), now a thin adapter over the central
// Ingestor: it shares the same cache, rate limit, credit budget, backoff and health tracking as
// every other market request. It never substitutes demo data.
import type {Snapshot, SourceId} from '../../core/types.ts';
import {isSourceId} from '../../core/types.ts';
import {AppError} from '../errors.ts';
import {coinIds} from './fixtures.ts';
import {normalizeCoins, normalizePools} from './coingecko/normalize.ts';
import {createIngestor, type Fetcher, type Ingestor} from '../market/ingestion.ts';

export interface GatewayOptions {
  key?: string;
  plan?: 'pro' | 'demo';
  fetcher?: Fetcher;
  ttl?: number;
  now?: () => number;
  budgetPerMinute?: number;
  maxEntries?: number;
  timeoutMs?: number;
  backoff?: {baseMs: number; maxMs: number};
  /** Share an existing ingestor (the server does); otherwise one is created from the options above. */
  ingestor?: Ingestor;
}

export interface GatewayStats { upstreamCalls: number; cacheHits: number; failures: number; budgetRejections: number; cached: number; cooldowns: Record<string, number> }

export interface Gateway {
  readonly configured: boolean;
  get(source: SourceId): Promise<Snapshot>;
  stats(): GatewayStats;
}

const CALLS: Record<SourceId, {endpoint: string; path: string; query: Record<string, string>}> = {
  coins: {endpoint: 'legacy.coins', path: '/coins/markets', query: {vs_currency: 'usd', ids: coinIds.join(',')}},
  pools: {endpoint: 'legacy.pools', path: '/onchain/networks/solana/trending_pools', query: {}},
};

export function makeGateway({key = '', plan = 'pro', fetcher, ttl = 60_000, now = Date.now, budgetPerMinute = 30, maxEntries = 32, timeoutMs = 8_000, backoff = {baseMs: 5_000, maxMs: 300_000}, ingestor}: GatewayOptions = {}): Gateway {
  const ing = ingestor ?? createIngestor({key, tier: plan === 'demo' ? 'demo' : 'basic', ...(fetcher ? {fetcher} : {}), now, rateLimitPerMinute: budgetPerMinute, cache: {maxEntries, maxBytes: 8 * 1024 * 1024}, timeoutMs, backoff});
  return {
    configured: ing.configured,
    async get(source) {
      if (!isSourceId(source)) throw new AppError(400, 'bad_request', 'Unknown market source');
      const call = {...CALLS[source], ttlMs: ttl};
      const r = await ing.fetch(call);
      let rows, rejected;
      try {
        ({rows, rejected} = source === 'coins' ? normalizeCoins(r.payload) : normalizePools(r.payload));
        if (!rows.length) throw new Error('No market observations returned');
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Invalid provider payload';
        ing.reportInvalidPayload(call, message);
        throw new AppError(502, 'provider_error', message);
      }
      return {source, mode: 'live', asOf: r.retrievedAt, provider: 'CoinGecko', rows, ...(rejected ? {rejectedRows: rejected} : {}), ...(r.cached ? {cached: true, ageMs: r.ageMs} : {})};
    },
    stats() {
      const s = ing.stats(), h = ing.health();
      return {upstreamCalls: s.upstreamCalls, cacheHits: s.cacheHits, failures: s.failures, budgetRejections: s.rateLimited + s.creditRejections, cached: s.cache.entries,
        cooldowns: Object.fromEntries(Object.entries(h.endpoints).filter(([, e]) => e.cooldownSeconds > 0).map(([id, e]) => [id, e.cooldownSeconds * 1000]))};
    },
  };
}
