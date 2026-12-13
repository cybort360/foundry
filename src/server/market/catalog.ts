// Catalog of the provider endpoints FOUNDRY supports. Every entry is a documented CoinGecko or
// GeckoTerminal (CoinGecko on-chain) endpoint; the `docsUrl` of each entry is the page its path,
// parameters, plan requirement and response fields were taken from (read 2026-12-10).
//
// An entry owns: parameter validation (bounded, so clients cannot create unbounded cache keys),
// the upstream request, the normalizer (provider payload → typed dataset/series, malformed records
// rejected and counted), the field schema shown in the Market Explorer, and a synthetic fixture in
// the provider's wire format so fixtures exercise the same normalizer.
import type {SolanaRpc} from '../providers/solana-rpc.ts';
import {z} from 'zod';
import {seeded} from '../../core/engine.ts';
import type {NormalizedData, ObservationWindow} from '../../core/market/object.ts';
import {series, toIso, type AssetRef, type Candle, type Dataset, type DatasetCell, type FieldSpec, type FieldType, type NumericScalarType} from '../../core/market/values.ts';
import {coinHistoryDays, poolHistoryDays, type Requirement, type Tier} from './plans.ts';
import {field as f, CHANGE_WINDOWS, POOL_FIELDS, COIN_FIELDS, CHART_KEYS, CATEGORY_FIELDS, RWA_FIELDS, type SeriesKey} from '../../core/market/fields.ts';

export type Family = 'coingecko' | 'geckoterminal' | 'solana';
export type Group = 'Cryptocurrency' | 'On-chain' | 'Market intelligence' | 'Real-world assets' | 'Solana on-chain';
export type Params = Record<string, string | number>;

export interface ParamSpec {
  readonly name: string;
  readonly label: string;
  readonly kind: 'coin_id' | 'coin_ids' | 'address' | 'addresses' | 'network' | 'enum' | 'int' | 'date' | 'query';
  readonly required: boolean;
  readonly default?: string | number;
  readonly options?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly description: string;
}

export type {SeriesKey} from '../../core/market/fields.ts';

export interface BatchSpec {
  /** The list parameter merged across concurrent requests. */
  readonly param: string;
  readonly max: number;
  /** Splits a payload into items keyed by list value. */
  items(payload: unknown): [string, unknown][];
  /** Rebuilds a payload from items (in the caller's order). */
  assemble(items: unknown[]): unknown;
}

export interface CatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly group: Group;
  readonly family: Family;
  /** Documented provider path template. */
  readonly path: string;
  readonly docsUrl: string;
  readonly requires: Requirement;
  /** `live` = latest observations; `historical` = time series over a past window. */
  readonly mode: 'live' | 'historical';
  readonly shape: 'dataset' | 'series' | 'ohlcv';
  readonly params: readonly ParamSpec[];
  readonly fields?: readonly FieldSpec[];
  readonly seriesKeys?: readonly SeriesKey[];
  readonly subjectKind: AssetRef['kind'];
  readonly notes: readonly string[];
  /** Provider data older than this (by the provider's own timestamp) is flagged as lagging. */
  readonly providerMaxLagMs: number | null;
  ttlMs(p: Params): number;
  request(p: Params): {path: string; query: Record<string, string>};
  /** observedAt: when the payload was retrieved (fixtures: their fixed anchor), for fields measured relative to it. */
  normalize(payload: unknown, p: Params, observedAt?: number): NormalizedData;
  window(p: Params): ObservationWindow;
  /** Tier-specific checks beyond the endpoint requirement (history windows); returns an error message or null. */
  allowed?(p: Params, tier: Tier, now: number): string | null;
  subject?(p: Params): AssetRef | null;
  batch?: BatchSpec;
  fixture(p: Params, rand: () => number): unknown;
  /** Solana entries read the chain through the server's read-only RPC client instead of CoinGecko. */
  load?(rpc: SolanaRpc, p: Params): Promise<unknown>;
}

// ── Validation helpers ─────────────────────────────────────────────────────

const COIN_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Networks FOUNDRY supports for on-chain data (product scope: Solana). */
export const NETWORKS = ['solana'] as const;

const listOf = (re: RegExp, max: number, what: string) => z.string().transform(s => s.split(',').map(x => x.trim()).filter(Boolean)).pipe(z.array(z.string().regex(re, `each entry must be ${what}`)).min(1, 'give at least one').max(max, `at most ${max} entries`)).transform(xs => [...new Set(xs)].join(','));

function paramSchema(spec: ParamSpec): z.ZodType<string | number | undefined> {
  const base = (() => {
    switch (spec.kind) {
      case 'coin_id': return z.string().regex(COIN_ID, 'must be a CoinGecko coin id such as "bitcoin"');
      case 'coin_ids': return listOf(COIN_ID, spec.max ?? 50, 'a CoinGecko coin id such as "bitcoin"');
      case 'address': return z.string().regex(SOLANA_ADDRESS, 'must be a Solana address');
      case 'addresses': return listOf(SOLANA_ADDRESS, spec.max ?? 30, 'a Solana address');
      case 'network': return z.enum(NETWORKS);
      case 'enum': return z.enum(spec.options as [string, ...string[]]);
      case 'int': return z.coerce.number().int().min(spec.min ?? 1).max(spec.max ?? 1000);
      case 'date': return z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').refine(s => Number.isFinite(Date.parse(`${s}T00:00:00Z`)), 'is not a valid date');
      case 'query': return z.string().trim().min(1).max(50).regex(/^[\p{L}\p{N} .\-_]+$/u, 'contains unsupported characters');
    }
  })() as z.ZodType<string | number>;
  return spec.required ? base : base.optional();
}

export class ParamError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) { super(issues.join('; ')); this.name = 'ParamError'; this.issues = issues; }
}

/** Validates and normalizes request parameters; unknown parameters are rejected. */
export function validateParams(entry: CatalogEntry, raw: Record<string, unknown>): Params {
  const issues: string[] = [];
  const known = new Set(entry.params.map(p => p.name));
  for (const k of Object.keys(raw)) if (!known.has(k)) issues.push(`Unknown parameter "${k}"`);
  const out: Params = {};
  for (const spec of entry.params) {
    const value = raw[spec.name] === '' || raw[spec.name] === undefined ? spec.default : raw[spec.name];
    const r = paramSchema(spec).safeParse(value);
    if (!r.success) issues.push(`${spec.label}: ${r.error.issues[0]?.message ?? 'invalid'}`);
    else if (r.data !== undefined) out[spec.name] = r.data;
  }
  if (issues.length) throw new ParamError(issues);
  return out;
}

/** Canonical cache key for an upstream request. */
export const requestKey = (r: {path: string; query: Record<string, string>}) => `${r.path}?${new URLSearchParams(Object.entries(r.query).sort(([a], [b]) => a < b ? -1 : 1))}`;

// ── Normalization helpers ──────────────────────────────────────────────────

/** Numbers and numeric strings (on-chain endpoints send decimals as strings); anything else → null. */
const numeric = (x: unknown): number | null => x === null || x === undefined || x === '' || typeof x === 'boolean' ? null : Number.isFinite(Number(x)) ? Number(x) : null;
const loose = z.unknown().optional().transform(numeric);
const str = (max = 200) => z.string().max(max).nullish().transform(v => v ?? null);
const isoish = z.union([z.string(), z.number()]).nullish().transform(v => v === null || v === undefined ? null : toIso(typeof v === 'number' && v < 1e12 ? v * 1000 : v));

export class PayloadError extends Error {
  constructor(message: string) { super(message); this.name = 'PayloadError'; }
}


function rowsFrom<T>(items: unknown, schema: z.ZodType<T>, map: (x: T) => Record<string, DatasetCell>): {rows: Record<string, DatasetCell>[]; rejected: number} {
  if (!Array.isArray(items)) throw new PayloadError('expected a list of records');
  const rows: Record<string, DatasetCell>[] = [];
  let rejected = 0;
  for (const item of items) { const r = schema.safeParse(item); if (r.success) rows.push(map(r.data)); else rejected++; }
  return {rows, rejected};
}

const maxTime = (rows: readonly Record<string, DatasetCell>[], field: string): string | null => {
  let best: string | null = null;
  for (const r of rows) { const v = r[field]; if (typeof v === 'string' && (best === null || v > best)) best = v; }
  return best;
};

function datasetOf(fields: readonly FieldSpec[], {rows, rejected}: {rows: Record<string, DatasetCell>[]; rejected: number}, observedField?: string): NormalizedData {
  const dataset: Dataset = {type: 'dataset', fields, rows: rows.map(r => Object.fromEntries(fields.map(fl => [fl.name, r[fl.name] ?? null])))};
  return {kind: 'dataset', dataset, rejected, observedAt: observedField ? maxTime(rows, observedField) : null};
}

/** `[[ms, value], …]` pairs → series, counting malformed pairs. */
function pairs(raw: unknown, valueType: NumericScalarType, interval: string) {
  if (!Array.isArray(raw)) throw new PayloadError('expected an array of [timestamp, value] pairs');
  let rejected = 0;
  const pts: [number, number | null][] = [];
  for (const p of raw) {
    if (Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && Number.isFinite(p[0])) pts.push([p[0], numeric(p[1])]);
    else rejected++;
  }
  return {s: series(pts, {valueType, interval}), rejected};
}

/** Interval CoinGecko applies automatically to market charts (docs: auto granularity). */
const chartInterval = (days: number) => days <= 1 ? '5m' : days <= 90 ? 'hourly' : 'daily';

const DAY = 86_400_000;
const MIN = 60_000;

// ── Fixture helpers (synthetic, deterministic) ─────────────────────────────

/** Fixture clock: a fixed date, so synthetic data can never be mistaken for current observations. */
export const FIXTURE_ANCHOR = Date.UTC(2026, 0, 1);
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const fixtureAddress = (seed: number) => { const r = seeded(seed); return 'Fx' + Array.from({length: 42}, () => B58[Math.floor(r() * B58.length)]).join(''); };

export const FIXTURE_COINS: readonly {id: string; symbol: string; name: string; price: number; mcap: number; supply: number; category: string}[] = [
  {id: 'bitcoin', symbol: 'btc', name: 'Bitcoin', price: 95_000, mcap: 1.9e12, supply: 19.8e6, category: 'layer-1'},
  {id: 'ethereum', symbol: 'eth', name: 'Ethereum', price: 3_400, mcap: 410e9, supply: 120.4e6, category: 'layer-1'},
  {id: 'solana', symbol: 'sol', name: 'Solana', price: 160, mcap: 78e9, supply: 488e6, category: 'layer-1'},
  {id: 'bonk', symbol: 'bonk', name: 'Bonk', price: 0.000025, mcap: 1.8e9, supply: 72e12, category: 'meme-token'},
  {id: 'jupiter-exchange-solana', symbol: 'jup', name: 'Jupiter', price: 0.72, mcap: 1e9, supply: 1.35e9, category: 'decentralized-exchange'},
  {id: 'dogwifcoin', symbol: 'wif', name: 'dogwifhat', price: 1.8, mcap: 1.8e9, supply: 998.9e6, category: 'meme-token'},
  {id: 'usd-coin', symbol: 'usdc', name: 'USDC', price: 1, mcap: 60e9, supply: 60e9, category: 'stablecoins'},
  {id: 'tether', symbol: 'usdt', name: 'Tether', price: 1, mcap: 140e9, supply: 140e9, category: 'stablecoins'},
  {id: 'pax-gold', symbol: 'paxg', name: 'PAX Gold', price: 2650, mcap: 600e6, supply: 226e3, category: 'tokenized-gold'},
  {id: 'tether-gold', symbol: 'xaut', name: 'Tether Gold', price: 2655, mcap: 800e6, supply: 301e3, category: 'tokenized-gold'},
];
export const FIXTURE_POOLS = ['SOL / USDC', 'BONK / SOL', 'JUP / USDC', 'WIF / SOL', 'FIXTURE / SOL', 'ORBIT / SOL'].map((name, i) => ({name, address: fixtureAddress(1000 + i)}));
export const FIXTURE_RWAS = [
  {id: 'fixture-tokenized-equity-a', symbol: 'fxeqa', name: 'Fixture Tokenized Equity A', asset_type: 'stock', price: 210},
  {id: 'fixture-tokenized-gold', symbol: 'fxau', name: 'Fixture Tokenized Gold', asset_type: 'commodity', price: 2650},
  {id: 'fixture-tokenized-treasury-etf', symbol: 'fxetf', name: 'Fixture Tokenized Treasury ETF', asset_type: 'etf', price: 100.2},
];

const walk = (rand: () => number, start: number, n: number, vol: number) => {
  const out: number[] = [];
  let p = start;
  for (let i = 0; i < n; i++) { out.push(p); p *= Math.exp((rand() - 0.5) * 2 * vol); }
  return out;
};
const coinFixture = (id: string) => FIXTURE_COINS.find(c => c.id === id) ?? {id, symbol: id.slice(0, 4), name: id, price: 1, mcap: 1e8, supply: 1e8, category: 'fixture'};

function fixtureMarketChart(id: string, days: number, rand: () => number, from?: number) {
  const step = days <= 1 ? 5 * MIN : days <= 90 ? 60 * MIN : DAY;
  const n = Math.min(2500, Math.floor(days * DAY / step) + 1);
  const end = from !== undefined ? from + days * DAY : FIXTURE_ANCHOR;
  const c = coinFixture(id);
  // Fixture volatility by kind: stablecoins barely move, tokenized gold moves like gold.
  const scale = c.category === 'stablecoins' ? 0.01 : c.category === 'tokenized-gold' ? 0.25 : 1;
  // Tokens backed by the same metal follow one shared gold path plus small token-specific noise.
  const prices = c.category === 'tokenized-gold'
    ? walk(seeded(0x601d + n), 2650, n, (step >= DAY ? 0.035 : 0.006) * scale).map(p => p * (c.price / 2650) * (1 + (rand() - 0.5) * 0.004))
    : walk(rand, c.price, n, (step >= DAY ? 0.035 : 0.006) * scale);
  const t0 = end - (n - 1) * step;
  return {
    prices: prices.map((p, i) => [t0 + i * step, p]),
    market_caps: prices.map((p, i) => [t0 + i * step, p * c.supply]),
    total_volumes: prices.map((p, i) => [t0 + i * step, c.mcap * (0.02 + rand() * 0.05)]),
  };
}

function fixturePool(name: string, address: string, rand: () => number, createdDaysAgo: number) {
  const reserve = Math.round(5e4 + rand() * 9e5);
  return {id: `solana_${address}`, type: 'pool', relationships: {base_token: {data: {id: `solana_${fixtureAddress(address.length * 97 + address.charCodeAt(3))}`, type: 'token'}}}, attributes: {
    address, name, base_token_price_usd: String(Math.round(rand() * 10000) / 100), quote_token_price_usd: '1.0', reserve_in_usd: String(reserve),
    fdv_usd: String(Math.round(reserve * (5 + rand() * 40))), market_cap_usd: rand() > 0.3 ? String(Math.round(reserve * (4 + rand() * 30))) : null,
    pool_created_at: new Date(FIXTURE_ANCHOR - createdDaysAgo * DAY).toISOString(),
    price_change_percentage: {h1: (rand() * 6 - 3).toFixed(2), h24: (rand() * 24 - 8).toFixed(2)},
    volume_usd: {h1: String(Math.round(rand() * 1e5)), h24: String(Math.round(reserve * (0.2 + rand() * 6)))},
    transactions: {h24: {buys: Math.round(rand() * 4000), sells: Math.round(rand() * 4000), buyers: Math.round(rand() * 900), sellers: Math.round(rand() * 900)}},
  }};
}

// ── Shared schemas ─────────────────────────────────────────────────────────

const poolResource = z.object({
  attributes: z.object({
    address: z.string().min(1).max(200), name: z.string().min(1).max(200),
    base_token_price_usd: loose, quote_token_price_usd: loose, reserve_in_usd: loose, fdv_usd: loose, market_cap_usd: loose,
    pool_created_at: isoish,
    price_change_percentage: z.object({h1: loose, h24: loose}).partial().nullish(),
    volume_usd: z.object({h1: loose, h24: loose}).partial().nullish(),
    transactions: z.object({h24: z.object({buys: loose, sells: loose, buyers: loose, sellers: loose}).partial().nullish()}).partial().nullish(),
  }),
  relationships: z.object({base_token: z.object({data: z.object({id: z.string().max(200)}).nullish()}).nullish()}).partial().nullish(),
});


function normalizePools(payload: unknown, _p?: Params, observedAt?: number): NormalizedData {
  const list = (payload as {data?: unknown} | null)?.data;
  if (!Array.isArray(list)) throw new PayloadError('expected { data: [...] } pool payload');
  return datasetOf(POOL_FIELDS, rowsFrom(list, poolResource, r => { const a = r.attributes; return {
    id: a.address, name: a.name, price: a.base_token_price_usd, liquidity: a.reserve_in_usd, volume_24h: a.volume_usd?.h24 ?? null, volume_1h: a.volume_usd?.h1 ?? null,
    change_24h: a.price_change_percentage?.h24 ?? null, change_1h: a.price_change_percentage?.h1 ?? null, fdv: a.fdv_usd, market_cap: a.market_cap_usd,
    buys_24h: a.transactions?.h24?.buys ?? null, sells_24h: a.transactions?.h24?.sells ?? null, buyers_24h: a.transactions?.h24?.buyers ?? null, created_at: a.pool_created_at,
    age_hours: ageHours(a.pool_created_at, observedAt),
    base_token: baseTokenAddress(r.relationships?.base_token?.data?.id),
  }; }));
}

/** Hours between pool creation and retrieval; null without both (never measured against "now"). */
function ageHours(created: unknown, observedAt: number | undefined): number | null {
  const t = typeof created === 'string' ? Date.parse(created) : NaN;
  if (!Number.isFinite(t) || observedAt === undefined || !Number.isFinite(observedAt) || observedAt < t) return null;
  return Math.round((observedAt - t) / 36e5 * 10) / 10;
}
/** GeckoTerminal ids are "<network>_<address>"; keep the address only. */
const baseTokenAddress = (id: string | undefined): string | null => id ? id.replace(/^[a-z0-9-]+_/, '') : null;

const network: ParamSpec = {name: 'network', label: 'Network', kind: 'network', required: true, default: 'solana', description: 'Blockchain network (FOUNDRY supports Solana)'};
const page: ParamSpec = {name: 'page', label: 'Page', kind: 'int', required: false, default: 1, min: 1, max: 10, description: '20 pools per page; pages beyond 10 need Analyst+'};
const poolsWindow = (): ObservationWindow => ({kind: 'trailing', description: 'Latest snapshot; changes and volumes over trailing 1 h / 24 h windows'});
const poolSubject = (p: Params): AssetRef => ({kind: 'pool', provider: 'geckoterminal', id: String(p.pool), network: String(p.network)});

// ── Coins ──────────────────────────────────────────────────────────────────

const coinRow = z.object({
  id: z.string().regex(COIN_ID), symbol: str(60), name: str(200),
  current_price: loose, market_cap: loose, market_cap_rank: loose, fully_diluted_valuation: loose, total_volume: loose,
  high_24h: loose, low_24h: loose, market_cap_change_percentage_24h: loose,
  circulating_supply: loose, total_supply: loose, max_supply: loose, ath: loose, ath_change_percentage: loose,
  last_updated: isoish,
  ...Object.fromEntries(CHANGE_WINDOWS.map(w => [`price_change_percentage_${w}_in_currency`, loose])),
}).passthrough();


const coinsMarkets: CatalogEntry = {
  id: 'coins.markets', title: 'Coin markets', group: 'Cryptocurrency', family: 'coingecko', path: '/coins/markets', docsUrl: 'https://docs.coingecko.com/reference/coins-markets',
  description: 'Current price, price changes (1 h to 1 y), market cap, volume and supply for listed coins.',
  requires: 'demo', mode: 'live', shape: 'dataset', subjectKind: 'coin', fields: COIN_FIELDS, providerMaxLagMs: 30 * MIN,
  params: [
    {name: 'ids', label: 'Coins', kind: 'coin_ids', required: false, max: 50, description: 'Comma-separated CoinGecko coin ids (max 50). Leave empty to list by market cap.'},
    {name: 'category', label: 'Category', kind: 'coin_id', required: false, description: 'Category id from Coin categories, e.g. "layer-1"'},
    {name: 'per_page', label: 'Rows', kind: 'int', required: false, default: 50, min: 1, max: 100, description: 'Rows when listing by market cap'},
  ],
  notes: ['Volume is a rolling 24 h total in USD.', 'Price changes are percent changes in USD over each trailing window.'],
  ttlMs: () => 60_000,
  request: p => ({path: '/coins/markets', query: {vs_currency: 'usd', price_change_percentage: CHANGE_WINDOWS.join(','), ...(p.ids ? {ids: String(p.ids)} : {order: 'market_cap_desc', per_page: String(p.per_page ?? 50), page: '1'}), ...(p.category ? {category: String(p.category)} : {})}}),
  normalize: payload => datasetOf(COIN_FIELDS, rowsFrom(payload, coinRow, x => {
    const r = x as z.infer<typeof coinRow> & Record<string, number | null>;
    return {id: r.id, name: r.name ?? r.id, symbol: (r.symbol ?? '').toUpperCase() || null, price: r.current_price, market_cap: r.market_cap, market_cap_rank: r.market_cap_rank, fdv: r.fully_diluted_valuation,
      volume_24h: r.total_volume, high_24h: r.high_24h, low_24h: r.low_24h, market_cap_change_24h: r.market_cap_change_percentage_24h,
      ...Object.fromEntries(CHANGE_WINDOWS.map(w => [`change_${w}`, r[`price_change_percentage_${w}_in_currency`] ?? null])),
      circulating_supply: r.circulating_supply, total_supply: r.total_supply, max_supply: r.max_supply, ath: r.ath, ath_change: r.ath_change_percentage,
      high_low_range_24h: r.current_price !== null && r.current_price > 0 && r.high_24h !== null && r.low_24h !== null ? 100 * (r.high_24h - r.low_24h) / r.current_price : null,
      last_updated: r.last_updated};
  }), 'last_updated'),
  window: () => ({kind: 'trailing', description: 'Latest price; changes over trailing 1 h – 1 y windows; volume over the trailing 24 h'}),
  batch: {param: 'ids', max: 250,
    items: payload => { if (!Array.isArray(payload)) throw new PayloadError('expected an array of coins'); return payload.filter(x => x && typeof (x as {id?: unknown}).id === 'string').map(x => [(x as {id: string}).id, x]); },
    assemble: items => items},
  fixture: (p, rand) => {
    const ids = p.ids ? String(p.ids).split(',') : FIXTURE_COINS.filter(c => !p.category || c.category === p.category).map(c => c.id).slice(0, Number(p.per_page ?? 50));
    return ids.filter(id => FIXTURE_COINS.some(c => c.id === id)).map(id => {
      const c = coinFixture(id), k = c.category === 'stablecoins' ? 0.005 : c.category === 'tokenized-gold' ? 0.15 : 1, ch = () => +((rand() * 20 - 8) * k).toFixed(2);
      return {id: c.id, symbol: c.symbol, name: c.name, current_price: c.price, market_cap: c.mcap, market_cap_rank: FIXTURE_COINS.indexOf(c) + 1, fully_diluted_valuation: c.mcap * 1.1,
        total_volume: c.mcap * (0.02 + rand() * 0.06), high_24h: c.price * 1.03, low_24h: c.price * 0.96, market_cap_change_percentage_24h: ch(),
        circulating_supply: c.supply, total_supply: c.supply * 1.05, max_supply: c.id === 'bitcoin' ? 21e6 : null, ath: c.price * 1.4, ath_change_percentage: -28.5,
        last_updated: new Date(FIXTURE_ANCHOR).toISOString(), ...Object.fromEntries(CHANGE_WINDOWS.map(w => [`price_change_percentage_${w}_in_currency`, ch()]))};
    });
  },
};

const chartPayload = z.object({prices: z.unknown(), market_caps: z.unknown(), total_volumes: z.unknown()});
function normalizeChart(payload: unknown, interval: string): NormalizedData {
  const r = chartPayload.safeParse(payload);
  if (!r.success) throw new PayloadError('expected { prices, market_caps, total_volumes }');
  const a = pairs(r.data.prices, 'money', interval), b = pairs(r.data.market_caps, 'money', interval), c = pairs(r.data.total_volumes, 'money', interval);
  const last = a.s.points.at(-1)?.[0];
  return {kind: 'series', series: {price: a.s, market_cap: b.s, volume: c.s}, rejected: a.rejected + b.rejected + c.rejected, observedAt: last === undefined ? null : toIso(last)};
}
const coinSubject = (p: Params): AssetRef => ({kind: 'coin', provider: 'coingecko', id: String(p.id)});

const coinsMarketChart: CatalogEntry = {
  id: 'coins.market_chart', title: 'Coin price history', group: 'Cryptocurrency', family: 'coingecko', path: '/coins/{id}/market_chart', docsUrl: 'https://docs.coingecko.com/reference/coins-id-market-chart',
  description: 'Historical price, market cap and 24 h volume for the last N days.',
  requires: 'demo', mode: 'historical', shape: 'series', subjectKind: 'coin', seriesKeys: CHART_KEYS, providerMaxLagMs: null,
  params: [
    {name: 'id', label: 'Coin', kind: 'coin_id', required: true, default: 'solana', description: 'CoinGecko coin id'},
    {name: 'days', label: 'Days', kind: 'int', required: true, default: 30, min: 1, max: 3650, description: 'Lookback in days. Granularity is automatic: 1 day → 5-minute, 2–90 days → hourly, more → daily.'},
  ],
  notes: ['Demo keys: past 365 days. Basic: past 2 years. Analyst and above: full history.', 'CoinGecko may revise recent values for up to 2 days.'],
  ttlMs: p => Number(p.days) <= 1 ? 60_000 : Number(p.days) <= 90 ? 10 * MIN : 60 * MIN,
  request: p => ({path: `/coins/${encodeURIComponent(String(p.id))}/market_chart`, query: {vs_currency: 'usd', days: String(p.days)}}),
  normalize: (payload, p) => normalizeChart(payload, chartInterval(Number(p.days))),
  window: p => ({kind: 'trailing', description: `Last ${p.days} day(s), ${chartInterval(Number(p.days))} observations`, interval: chartInterval(Number(p.days))}),
  allowed: (p, tier) => { const lim = coinHistoryDays(tier); return lim !== null && Number(p.days) > lim ? `Your plan allows ${lim} days of history` : null; },
  subject: coinSubject,
  fixture: (p, rand) => fixtureMarketChart(String(p.id), Number(p.days), rand),
};

const coinsMarketChartRange: CatalogEntry = {
  id: 'coins.market_chart_range', title: 'Coin price history (date range)', group: 'Cryptocurrency', family: 'coingecko', path: '/coins/{id}/market_chart/range', docsUrl: 'https://docs.coingecko.com/reference/coins-id-market-chart-range',
  description: 'Historical price, market cap and 24 h volume between two dates.',
  requires: 'demo', mode: 'historical', shape: 'series', subjectKind: 'coin', seriesKeys: CHART_KEYS, providerMaxLagMs: null,
  params: [
    {name: 'id', label: 'Coin', kind: 'coin_id', required: true, default: 'solana', description: 'CoinGecko coin id'},
    {name: 'from', label: 'From', kind: 'date', required: true, description: 'Start date (UTC), YYYY-MM-DD'},
    {name: 'to', label: 'To', kind: 'date', required: true, description: 'End date (UTC), YYYY-MM-DD'},
  ],
  notes: ['Granularity is automatic: up to 90 days → hourly, longer → daily.', 'The plan history limits of Coin price history apply.'],
  ttlMs: () => 60 * MIN,
  request: p => ({path: `/coins/${encodeURIComponent(String(p.id))}/market_chart/range`, query: {vs_currency: 'usd', from: String(Date.parse(`${p.from}T00:00:00Z`) / 1000), to: String(Date.parse(`${p.to}T00:00:00Z`) / 1000)}}),
  normalize: (payload, p) => normalizeChart(payload, rangeDays(p) <= 90 ? 'hourly' : 'daily'),
  window: p => ({kind: 'range', description: `${p.from} to ${p.to} (UTC)`, from: `${p.from}T00:00:00.000Z`, to: `${p.to}T00:00:00.000Z`, interval: rangeDays(p) <= 90 ? 'hourly' : 'daily'}),
  allowed: (p, tier, now) => {
    if (rangeDays(p) <= 0) return 'The start date must be before the end date';
    if (Date.parse(`${p.to}T00:00:00Z`) > now + DAY) return 'The end date is in the future';
    const lim = coinHistoryDays(tier);
    return lim !== null && Date.parse(`${p.from}T00:00:00Z`) < now - lim * DAY ? `Your plan allows ${lim} days of history` : null;
  },
  subject: coinSubject,
  fixture: (p, rand) => fixtureMarketChart(String(p.id), Math.max(1, rangeDays(p)), rand, Date.parse(`${p.from}T00:00:00Z`)),
};
function rangeDays(p: Params) { return (Date.parse(`${p.to}T00:00:00Z`) - Date.parse(`${p.from}T00:00:00Z`)) / DAY; }

const OHLC_DAYS = ['1', '7', '14', '30', '90', '180', '365'] as const;
const ohlcInterval = (days: number) => days <= 2 ? '30m' : days <= 30 ? '4h' : '4d';
const coinsOhlc: CatalogEntry = {
  id: 'coins.ohlc', title: 'Coin OHLC candles', group: 'Cryptocurrency', family: 'coingecko', path: '/coins/{id}/ohlc', docsUrl: 'https://docs.coingecko.com/reference/coins-id-ohlc',
  description: 'Open, high, low and close prices. No volume on this endpoint.',
  requires: 'demo', mode: 'historical', shape: 'ohlcv', subjectKind: 'coin', providerMaxLagMs: null,
  seriesKeys: ['open', 'high', 'low', 'close'].map(k => ({name: k, label: k[0]!.toUpperCase() + k.slice(1), valueType: 'money' as const, description: `${k} price (USD)`})),
  params: [
    {name: 'id', label: 'Coin', kind: 'coin_id', required: true, default: 'solana', description: 'CoinGecko coin id'},
    {name: 'days', label: 'Days', kind: 'enum', required: true, default: '30', options: OHLC_DAYS, description: 'Candle size is automatic: 1–2 days → 30 min, 3–30 → 4 h, 31+ → 4 days'},
  ],
  notes: ['Timestamps mark the candle close time.', 'This endpoint has no volume; volume values are unavailable (null).'],
  ttlMs: p => Number(p.days) <= 2 ? 5 * MIN : 30 * MIN,
  request: p => ({path: `/coins/${encodeURIComponent(String(p.id))}/ohlc`, query: {vs_currency: 'usd', days: String(p.days)}}),
  normalize: (payload, p) => {
    if (!Array.isArray(payload)) throw new PayloadError('expected an array of [t, o, h, l, c]');
    let rejected = 0;
    const candles: Candle[] = [];
    for (const r of payload) {
      if (Array.isArray(r) && r.length >= 5 && typeof r[0] === 'number') candles.push({t: r[0], open: numeric(r[1]), high: numeric(r[2]), low: numeric(r[3]), close: numeric(r[4]), volume: null});
      else rejected++;
    }
    candles.sort((a, b) => a.t - b.t);
    return {kind: 'ohlcv', ohlcv: {type: 'ohlcv', unit: 'USD', interval: ohlcInterval(Number(p.days)), timestampMarks: 'close', candles}, rejected, observedAt: candles.length ? toIso(candles.at(-1)!.t) : null};
  },
  window: p => ({kind: 'trailing', description: `Last ${p.days} day(s), ${ohlcInterval(Number(p.days))} candles`, interval: ohlcInterval(Number(p.days))}),
  allowed: (p, tier) => { const lim = coinHistoryDays(tier); return lim !== null && Number(p.days) > lim ? `Your plan allows ${lim} days of history` : null; },
  subject: coinSubject,
  fixture: (p, rand) => {
    const days = Number(p.days), step = days <= 2 ? 30 * MIN : days <= 30 ? 4 * 60 * MIN : 4 * DAY, n = Math.max(2, Math.floor(days * DAY / step));
    const closes = walk(rand, coinFixture(String(p.id)).price, n, 0.02);
    return closes.map((c, i) => { const o = i ? closes[i - 1]! : c; return [FIXTURE_ANCHOR - (n - 1 - i) * step, o, Math.max(o, c) * (1 + rand() * 0.01), Math.min(o, c) * (1 - rand() * 0.01), c]; });
  },
};

// ── On-chain ───────────────────────────────────────────────────────────────

const poolsEntry = (id: string, title: string, description: string, path: string, docsUrl: string, extra: ParamSpec[], query: (p: Params) => Record<string, string>, notes: string[], fixtureAge: number): CatalogEntry => ({
  id, title, description, group: 'On-chain', family: 'geckoterminal', path, docsUrl, requires: 'demo', mode: 'live', shape: 'dataset', subjectKind: 'pool', fields: POOL_FIELDS, providerMaxLagMs: null,
  params: [network, ...extra], notes, ttlMs: () => 60_000,
  request: p => ({path: path.replace('{network}', String(p.network)), query: query(p)}),
  normalize: normalizePools, window: poolsWindow,
  fixture: (_p, rand) => ({data: FIXTURE_POOLS.map((x, i) => fixturePool(x.name, x.address, rand, fixtureAge * (i + 1)))}),
});

const trendingPools = poolsEntry('onchain.trending_pools', 'Trending pools', 'Pools trending on GeckoTerminal for a network.', '/onchain/networks/{network}/trending_pools', 'https://docs.coingecko.com/reference/trending-pools-network',
  [{name: 'duration', label: 'Trending over', kind: 'enum', required: false, default: '24h', options: ['5m', '1h', '6h', '24h'], description: 'Window used to rank trending pools'}, page],
  p => ({duration: String(p.duration ?? '24h'), page: String(p.page ?? 1)}), ['Trending rank is GeckoTerminal\'s own ranking; its method is not published in the API docs.'], 30);
const newPools = poolsEntry('onchain.new_pools', 'New pools', 'Pools created on the network within the past 48 hours.', '/onchain/networks/{network}/new_pools', 'https://docs.coingecko.com/reference/latest-pools-network',
  [page], p => ({page: String(p.page ?? 1)}), ['Covers pools created in the last 48 hours; new pools are high-risk and often illiquid.'], 0.2);
const topPools = poolsEntry('onchain.top_pools', 'Top pools', 'Top pools on the network by 24 h transactions or volume.', '/onchain/networks/{network}/pools', 'https://docs.coingecko.com/reference/top-pools-network',
  [{name: 'sort', label: 'Sort by', kind: 'enum', required: false, default: 'h24_volume_usd_desc', options: ['h24_volume_usd_desc', 'h24_tx_count_desc'], description: 'Ranking'}, page],
  p => ({sort: String(p.sort ?? 'h24_volume_usd_desc'), page: String(p.page ?? 1)}), [], 60);

const tokenPools: CatalogEntry = {
  ...poolsEntry('onchain.token_pools', 'Pools for a token', 'Top pools trading a given token.', '/onchain/networks/{network}/tokens/{token_address}/pools', 'https://docs.coingecko.com/reference/endpoint-overview',
    [{name: 'token', label: 'Token address', kind: 'address', required: true, description: 'Token mint address'}], () => ({}), [], 90),
  request: p => ({path: `/onchain/networks/${p.network}/tokens/${p.token}/pools`, query: {}}),
  subject: p => ({kind: 'token', provider: 'geckoterminal', id: String(p.token), network: String(p.network)}),
};

const poolsMulti: CatalogEntry = {
  ...poolsEntry('onchain.pools_multi', 'Pools by address', 'Current data for up to 30 specific pools in one request.', '/onchain/networks/{network}/pools/multi/{addresses}', 'https://docs.coingecko.com/reference/pools-addresses',
    [{name: 'addresses', label: 'Pool addresses', kind: 'addresses', required: true, max: 30, description: 'Comma-separated pool addresses (max 30)'}], () => ({}),
    ['The documented maximum is 50 addresses, stated for Analyst plans; FOUNDRY requests at most 30 per call on every plan.'], 45),
  request: p => ({path: `/onchain/networks/${p.network}/pools/multi/${p.addresses}`, query: {}}),
  batch: {param: 'addresses', max: 30,
    items: payload => { const d = (payload as {data?: unknown} | null)?.data; if (!Array.isArray(d)) throw new PayloadError('expected data to be an array of pools'); return Array.isArray(d) ? d.filter(x => typeof (x as {attributes?: {address?: unknown}})?.attributes?.address === 'string').map(x => [(x as {attributes: {address: string}}).attributes.address, x]) : []; },
    assemble: items => ({data: items})},
  fixture: (p, rand) => ({data: String(p.addresses).split(',').map((a, i) => fixturePool(FIXTURE_POOLS.find(x => x.address === a)?.name ?? `FIXTURE ${i + 1} / SOL`, a, rand, 20))}),
};

const OHLCV_AGGREGATES: Record<string, string[]> = {day: ['1'], hour: ['1', '4', '12'], minute: ['1', '5', '15']};
const ohlcvStepMs = (p: Params) => ({day: DAY, hour: 60 * MIN, minute: MIN}[String(p.timeframe)] ?? DAY) * Number(p.aggregate ?? 1);
const poolOhlcv: CatalogEntry = {
  id: 'onchain.pool_ohlcv', title: 'Pool OHLCV', group: 'On-chain', family: 'geckoterminal', path: '/onchain/networks/{network}/pools/{pool_address}/ohlcv/{timeframe}', docsUrl: 'https://docs.coingecko.com/reference/pool-ohlcv-contract-address',
  description: 'Open, high, low, close (USD) and volume candles for a pool.',
  requires: 'demo', mode: 'historical', shape: 'ohlcv', subjectKind: 'pool', providerMaxLagMs: null,
  seriesKeys: [...['open', 'high', 'low', 'close'].map(k => ({name: k, label: k[0]!.toUpperCase() + k.slice(1), valueType: 'money' as const, description: `${k} price of the base token (USD)`})), {name: 'volume', label: 'Volume', valueType: 'money', description: 'Volume in USD per candle'}],
  params: [network,
    {name: 'pool', label: 'Pool address', kind: 'address', required: true, description: 'Pool address'},
    {name: 'timeframe', label: 'Timeframe', kind: 'enum', required: true, default: 'day', options: ['day', 'hour', 'minute'], description: 'Candle unit'},
    {name: 'aggregate', label: 'Aggregate', kind: 'enum', required: false, default: '1', options: ['1', '4', '5', '12', '15'], description: 'Candle multiple: day 1; hour 1, 4, 12; minute 1, 5, 15'},
    {name: 'limit', label: 'Candles', kind: 'int', required: false, default: 100, min: 2, max: 1000, description: 'Number of candles (max 1000)'},
  ],
  notes: ['Basic plans: past 6 months; Analyst and above: from September 2021. Demo window is not documented; FOUNDRY applies the 6-month limit.', 'Empty intervals are omitted by the provider, so candles may be irregularly spaced.', 'Whether timestamps mark candle open or close is not stated in the docs.'],
  ttlMs: p => p.timeframe === 'minute' ? 60_000 : p.timeframe === 'hour' ? 5 * MIN : 30 * MIN,
  request: p => ({path: `/onchain/networks/${p.network}/pools/${p.pool}/ohlcv/${p.timeframe}`, query: {aggregate: String(p.aggregate ?? '1'), limit: String(p.limit ?? 100), currency: 'usd'}}),
  normalize: (payload, p) => {
    const list = (payload as {data?: {attributes?: {ohlcv_list?: unknown}}} | null)?.data?.attributes?.ohlcv_list;
    if (!Array.isArray(list)) throw new PayloadError('expected data.attributes.ohlcv_list');
    let rejected = 0;
    const candles: Candle[] = [];
    for (const r of list) {
      if (Array.isArray(r) && r.length >= 6 && typeof r[0] === 'number') candles.push({t: r[0] < 1e12 ? r[0] * 1000 : r[0], open: numeric(r[1]), high: numeric(r[2]), low: numeric(r[3]), close: numeric(r[4]), volume: numeric(r[5])});
      else rejected++;
    }
    candles.sort((a, b) => a.t - b.t);
    return {kind: 'ohlcv', ohlcv: {type: 'ohlcv', unit: 'USD', interval: `${p.aggregate ?? 1} ${p.timeframe}`, timestampMarks: 'open', candles}, rejected, observedAt: candles.length ? toIso(candles.at(-1)!.t) : null};
  },
  window: p => ({kind: 'trailing', description: `Last ${p.limit ?? 100} candles of ${p.aggregate ?? 1} ${p.timeframe}`, interval: `${p.aggregate ?? 1} ${p.timeframe}`}),
  allowed: (p, tier) => {
    if (!OHLCV_AGGREGATES[String(p.timeframe)]?.includes(String(p.aggregate ?? '1'))) return `Aggregate ${p.aggregate} is not available for ${p.timeframe} candles`;
    const lim = poolHistoryDays(tier);
    return lim !== null && ohlcvStepMs(p) * Number(p.limit ?? 100) > lim * DAY ? `Your plan allows ${lim} days of pool history; request fewer candles` : null;
  },
  subject: poolSubject,
  fixture: (p, rand) => {
    const n = Number(p.limit ?? 100), step = ohlcvStepMs(p), closes = walk(rand, 1 + rand() * 50, n, 0.04);
    return {data: {attributes: {ohlcv_list: closes.map((c, i) => { const o = i ? closes[i - 1]! : c; return [Math.floor((FIXTURE_ANCHOR - (n - 1 - i) * step) / 1000), o, Math.max(o, c) * 1.01, Math.min(o, c) * 0.99, c, Math.round(rand() * 5e5)]; }).reverse()}}};
  },
};

const TRADE_FIELDS: FieldSpec[] = [
  f('id', 'Transaction', 'text', 'tx_hash'),
  f('name', 'Side', 'text', 'kind: buy or sell (of the base token)'),
  f('volume_usd', 'Trade value', 'money', 'volume_in_usd'),
  f('price_usd', 'Base token price', 'money', 'Price of the token received (buy) or sent (sell), in USD'),
  f('from_amount', 'Amount sent', 'quantity', 'from_token_amount', 'tokens'),
  f('to_amount', 'Amount received', 'quantity', 'to_token_amount', 'tokens'),
  f('trader', 'Trader', 'text', 'tx_from_address'),
  f('block_timestamp', 'Time', 'timestamp', 'block_timestamp'),
];
const tradeRow = z.object({attributes: z.object({
  tx_hash: z.string().min(1).max(200), kind: z.enum(['buy', 'sell']), volume_in_usd: loose, price_from_in_usd: loose, price_to_in_usd: loose,
  from_token_amount: loose, to_token_amount: loose, tx_from_address: str(200), block_timestamp: isoish,
})});
const poolTrades: CatalogEntry = {
  id: 'onchain.pool_trades', title: 'Pool trades', group: 'On-chain', family: 'geckoterminal', path: '/onchain/networks/{network}/pools/{pool_address}/trades', docsUrl: 'https://docs.coingecko.com/reference/pool-trades-contract-address',
  description: 'The most recent trades in a pool (up to 300 from the past 24 hours).',
  requires: 'demo', mode: 'live', shape: 'dataset', subjectKind: 'pool', fields: TRADE_FIELDS, providerMaxLagMs: null,
  params: [network, {name: 'pool', label: 'Pool address', kind: 'address', required: true, description: 'Pool address'}],
  notes: ['Without Analyst-only parameters the endpoint returns the last 300 trades from the past 24 hours.', 'Individual trades are shown for analysis inside the app; FOUNDRY does not offer bulk export.'],
  ttlMs: () => 30_000,
  request: p => ({path: `/onchain/networks/${p.network}/pools/${p.pool}/trades`, query: {}}),
  normalize: payload => {
    const list = (payload as {data?: unknown} | null)?.data;
    if (!Array.isArray(list)) throw new PayloadError('expected { data: [...] } trades payload');
    return datasetOf(TRADE_FIELDS, rowsFrom(list, tradeRow, ({attributes: a}) => ({id: a.tx_hash, name: a.kind, volume_usd: a.volume_in_usd, price_usd: a.kind === 'buy' ? a.price_to_in_usd : a.price_from_in_usd,
      from_amount: a.from_token_amount, to_amount: a.to_token_amount, trader: a.tx_from_address, block_timestamp: a.block_timestamp})), 'block_timestamp');
  },
  window: () => ({kind: 'trailing', description: 'Up to the last 300 trades within the past 24 hours'}),
  subject: poolSubject,
  fixture: (_p, rand) => ({data: Array.from({length: 40}, (_, i) => {
    const price = 1 + rand(), amt = Math.round(rand() * 5000), buy = rand() > 0.5;
    return {attributes: {tx_hash: fixtureAddress(5000 + i) + 'fx', kind: buy ? 'buy' : 'sell', volume_in_usd: String(price * amt), price_from_in_usd: String(buy ? 1 : price), price_to_in_usd: String(buy ? price : 1),
      from_token_amount: String(buy ? price * amt : amt), to_token_amount: String(buy ? amt : price * amt), tx_from_address: fixtureAddress(9000 + i), block_timestamp: new Date(FIXTURE_ANCHOR - i * 97_000).toISOString()}};
  })}),
};

const TOKEN_FIELDS: FieldSpec[] = [
  f('id', 'Address', 'text', 'Token mint address'), f('name', 'Name', 'text', 'name'), f('symbol', 'Symbol', 'text', 'symbol'),
  f('decimals', 'Decimals', 'quantity', 'decimals', 'decimals'), f('coingecko_coin_id', 'CoinGecko coin id', 'text', 'coingecko_coin_id, when the token is listed on CoinGecko'),
  f('gt_score', 'GeckoTerminal score', 'quantity', 'gt_score (0–100), GeckoTerminal\'s own trust score', 'score'), f('gt_verified', 'Verified', 'boolean', 'gt_verified: metadata vetted by GeckoTerminal'),
  f('holders', 'Holders', 'quantity', 'holders.count (beta; may be unavailable)', 'holders'), f('holders_updated', 'Holders updated', 'timestamp', 'holders.last_updated'),
];
const tokenInfo: CatalogEntry = {
  id: 'onchain.token_info', title: 'Token metadata', group: 'On-chain', family: 'geckoterminal', path: '/onchain/networks/{network}/tokens/{address}/info', docsUrl: 'https://docs.coingecko.com/reference/token-info-contract-address',
  description: 'Token name, symbol, decimals, verification and holder count (beta).',
  requires: 'demo', mode: 'live', shape: 'dataset', subjectKind: 'token', fields: TOKEN_FIELDS, providerMaxLagMs: null,
  params: [network, {name: 'address', label: 'Token address', kind: 'address', required: true, description: 'Token mint address'}],
  notes: ['Metadata is not vetted unless "Verified" is true.', 'The holder count is a beta field and may be unavailable.'],
  ttlMs: () => 60 * MIN,
  request: p => ({path: `/onchain/networks/${p.network}/tokens/${p.address}/info`, query: {}}),
  normalize: payload => {
    const a = (payload as {data?: {attributes?: unknown}} | null)?.data?.attributes;
    const schema = z.object({address: z.string().min(1).max(200), name: str(), symbol: str(60), decimals: loose, coingecko_coin_id: str(), gt_score: loose, gt_verified: z.boolean().nullish(),
      holders: z.object({count: loose, last_updated: isoish}).partial().nullish()});
    if (!a) throw new PayloadError('expected data.attributes');
    return datasetOf(TOKEN_FIELDS, rowsFrom([a], schema, x => ({id: x.address, name: x.name, symbol: x.symbol, decimals: x.decimals, coingecko_coin_id: x.coingecko_coin_id, gt_score: x.gt_score, gt_verified: x.gt_verified ?? null,
      holders: x.holders?.count ?? null, holders_updated: x.holders?.last_updated ?? null})), 'holders_updated');
  },
  window: () => ({kind: 'instant', description: 'Current metadata'}),
  subject: p => ({kind: 'token', provider: 'geckoterminal', id: String(p.address), network: String(p.network)}),
  fixture: (p, rand) => ({data: {attributes: {address: p.address, name: 'Fixture Token', symbol: 'FXT', decimals: 6, coingecko_coin_id: null, gt_score: Math.round(rand() * 100), gt_verified: false, holders: {count: Math.round(rand() * 50000), last_updated: new Date(FIXTURE_ANCHOR).toISOString()}}}}),
};

const HOLDER_FIELDS: FieldSpec[] = [
  f('rank', 'Rank', 'quantity', 'rank', 'rank'), f('id', 'Holder address', 'text', 'address'), f('name', 'Label', 'text', 'label, when known'),
  f('amount', 'Amount held', 'quantity', 'amount', 'tokens'), f('share', 'Share of supply', 'percentage', 'percentage'), f('value', 'Value', 'money', 'value in USD'),
];
const topHolders: CatalogEntry = {
  id: 'onchain.top_holders', title: 'Top token holders', group: 'On-chain', family: 'geckoterminal', path: '/onchain/networks/{network}/tokens/{address}/top_holders', docsUrl: 'https://docs.coingecko.com/reference/top-token-holders-token-address',
  description: 'Largest holders of a token with their share of supply (beta).',
  requires: 'analyst', mode: 'live', shape: 'dataset', subjectKind: 'token', fields: HOLDER_FIELDS, providerMaxLagMs: null,
  params: [network, {name: 'address', label: 'Token address', kind: 'address', required: true, description: 'Token mint address'},
    {name: 'holders', label: 'Holders', kind: 'int', required: false, default: 10, min: 1, max: 40, description: 'Number of holders (Solana maximum 40)'}],
  notes: ['Beta endpoint. Analyst plan and above.'],
  ttlMs: () => 10 * MIN,
  request: p => ({path: `/onchain/networks/${p.network}/tokens/${p.address}/top_holders`, query: {holders: String(p.holders ?? 10)}}),
  normalize: payload => {
    const list = (payload as {data?: {attributes?: {holders?: unknown}}} | null)?.data?.attributes?.holders;
    return datasetOf(HOLDER_FIELDS, rowsFrom(list, z.object({rank: loose, address: z.string().min(1).max(200), label: str(), amount: loose, percentage: loose, value: loose}),
      x => ({rank: x.rank, id: x.address, name: x.label, amount: x.amount, share: x.percentage, value: x.value})));
  },
  window: () => ({kind: 'instant', description: 'Current holdings'}),
  subject: p => ({kind: 'token', provider: 'geckoterminal', id: String(p.address), network: String(p.network)}),
  fixture: (p, rand) => ({data: {attributes: {holders: Array.from({length: Number(p.holders ?? 10)}, (_, i) => ({rank: i + 1, address: fixtureAddress(7000 + i), label: null, amount: String(Math.round(1e9 / (i + 2))), percentage: String((20 / (i + 1)).toFixed(2)), value: String(Math.round(rand() * 1e6))}))}}}),
};

const holdersChart: CatalogEntry = {
  id: 'onchain.holders_chart', title: 'Token holder history', group: 'On-chain', family: 'geckoterminal', path: '/onchain/networks/{network}/tokens/{token_address}/holders_chart', docsUrl: 'https://docs.coingecko.com/reference/token-holders-chart-token-address',
  description: 'Number of holders of a token over time (beta).',
  requires: 'analyst', mode: 'historical', shape: 'series', subjectKind: 'token', providerMaxLagMs: null,
  seriesKeys: [{name: 'holders', label: 'Holders', valueType: 'quantity', description: 'token_holders_list: holder count per timestamp'}],
  params: [network, {name: 'address', label: 'Token address', kind: 'address', required: true, description: 'Token mint address'},
    {name: 'days', label: 'Days', kind: 'enum', required: false, default: '7', options: ['7', '30', 'max'], description: 'Lookback'}],
  notes: ['Beta endpoint. Analyst plan and above.'],
  ttlMs: () => 60 * MIN,
  request: p => ({path: `/onchain/networks/${p.network}/tokens/${p.address}/holders_chart`, query: {days: String(p.days ?? '7')}}),
  normalize: payload => {
    const list = (payload as {data?: {attributes?: {token_holders_list?: unknown}}} | null)?.data?.attributes?.token_holders_list;
    if (!Array.isArray(list)) throw new PayloadError('expected data.attributes.token_holders_list');
    let rejected = 0;
    const pts: [number, number | null][] = [];
    for (const r of list) { const t = Array.isArray(r) ? (typeof r[0] === 'number' ? r[0] * (r[0] < 1e12 ? 1000 : 1) : Date.parse(String(r[0]))) : NaN; if (Number.isFinite(t)) pts.push([t, numeric((r as unknown[])[1])]); else rejected++; }
    const s = series(pts, {valueType: 'quantity', unit: 'holders', interval: 'provider-defined'});
    return {kind: 'series', series: {holders: s}, rejected, observedAt: s.points.length ? toIso(s.points.at(-1)![0]) : null};
  },
  window: p => ({kind: 'trailing', description: `Holder count, last ${p.days ?? 7} days`}),
  subject: p => ({kind: 'token', provider: 'geckoterminal', id: String(p.address), network: String(p.network)}),
  fixture: (p, rand) => { const n = p.days === '30' ? 30 : p.days === 'max' ? 120 : 7; let h = 10000; return {data: {attributes: {token_holders_list: Array.from({length: n}, (_, i) => { h += Math.round((rand() - 0.3) * 200); return [new Date(FIXTURE_ANCHOR - (n - 1 - i) * DAY).toISOString(), h]; })}}}; },
};

// ── Market intelligence ────────────────────────────────────────────────────

const categories: CatalogEntry = {
  id: 'coins.categories', title: 'Coin categories', group: 'Market intelligence', family: 'coingecko', path: '/coins/categories', docsUrl: 'https://docs.coingecko.com/reference/coins-categories',
  description: 'Every coin category with market cap, 24 h market cap change and volume — category performance.',
  requires: 'demo', mode: 'live', shape: 'dataset', subjectKind: 'category', fields: CATEGORY_FIELDS, providerMaxLagMs: 60 * MIN,
  params: [{name: 'order', label: 'Order', kind: 'enum', required: false, default: 'market_cap_desc', options: ['market_cap_desc', 'market_cap_change_24h_desc', 'market_cap_change_24h_asc', 'name_asc'], description: 'Sort order'}],
  notes: ['Tokenized real-world asset categories appear here when CoinGecko lists them; FOUNDRY does not hard-code category ids.'],
  ttlMs: () => 10 * MIN,
  request: p => ({path: '/coins/categories', query: {order: String(p.order ?? 'market_cap_desc')}}),
  normalize: payload => datasetOf(CATEGORY_FIELDS, rowsFrom(payload, z.object({id: z.string().min(1).max(200), name: z.string().min(1).max(200), market_cap: loose, market_cap_change_24h: loose, volume_24h: loose,
    top_3_coins_id: z.array(z.string()).nullish(), updated_at: isoish}), x => ({id: x.id, name: x.name, market_cap: x.market_cap, market_cap_change_24h: x.market_cap_change_24h, volume_24h: x.volume_24h, top_coins: x.top_3_coins_id?.join(', ') ?? null, updated_at: x.updated_at})), 'updated_at'),
  window: () => ({kind: 'trailing', description: 'Latest totals; changes over the trailing 24 h'}),
  fixture: (_p, rand) => ['layer-1', 'meme-token', 'decentralized-exchange', 'solana-ecosystem', 'real-world-assets-fixture'].map((id, i) => ({id, name: id.replace(/-/g, ' '), market_cap: 1e12 / (i + 1) * (0.5 + rand()), market_cap_change_24h: rand() * 10 - 4, volume_24h: 5e10 / (i + 1) * rand(), top_3_coins_id: FIXTURE_COINS.filter(c => c.category === id).map(c => c.id), updated_at: new Date(FIXTURE_ANCHOR).toISOString()})),
};

const globalPayload = z.object({data: z.object({
  active_cryptocurrencies: loose, markets: loose, total_market_cap: z.record(z.string(), z.unknown()).nullish(), total_volume: z.record(z.string(), z.unknown()).nullish(),
  market_cap_percentage: z.record(z.string(), z.unknown()).nullish(), market_cap_change_percentage_24h_usd: loose, updated_at: isoish,
})});
const OVERVIEW_FIELDS: FieldSpec[] = [
  f('id', 'Scope', 'text', 'Always "global"'), f('name', 'Name', 'text', 'Display name'),
  f('total_market_cap', 'Total market cap', 'money', 'total_market_cap.usd'), f('total_volume', 'Total 24h volume', 'money', 'total_volume.usd'),
  f('market_cap_change_24h', '24h market cap change', 'percentage', 'market_cap_change_percentage_24h_usd'),
  f('active_cryptocurrencies', 'Active cryptocurrencies', 'quantity', 'active_cryptocurrencies', 'coins'), f('markets', 'Markets', 'quantity', 'markets (exchanges)', 'markets'),
  f('updated_at', 'Provider last updated', 'timestamp', 'updated_at'),
];
const DOMINANCE_FIELDS: FieldSpec[] = [f('id', 'Symbol', 'text', 'Coin symbol as keyed by CoinGecko'), f('name', 'Asset', 'text', 'Upper-cased symbol'), f('dominance', 'Market dominance', 'percentage', 'market_cap_percentage: share of total crypto market cap')];
const globalFixture = (rand: () => number) => ({data: {active_cryptocurrencies: 17000, markets: 1300, total_market_cap: {usd: 3.3e12}, total_volume: {usd: 1.4e11}, market_cap_percentage: {btc: 57.2, eth: 12.4, usdt: 4.4, sol: 2.4, bnb: 2.6, xrp: 3.9}, market_cap_change_percentage_24h_usd: rand() * 4 - 2, updated_at: FIXTURE_ANCHOR / 1000}});
const globalBase = {group: 'Market intelligence' as const, family: 'coingecko' as const, path: '/global', docsUrl: 'https://docs.coingecko.com/reference/crypto-global', requires: 'demo' as const, mode: 'live' as const, shape: 'dataset' as const, subjectKind: 'market' as const, providerMaxLagMs: 60 * MIN, params: [], ttlMs: () => 10 * MIN, request: () => ({path: '/global', query: {}}), window: (): ObservationWindow => ({kind: 'trailing', description: 'Latest totals; volume and change over the trailing 24 h'}), fixture: (_p: Params, rand: () => number) => globalFixture(rand)};
const parseGlobal = (payload: unknown) => { const r = globalPayload.safeParse(payload); if (!r.success) throw new PayloadError('expected { data: { total_market_cap, market_cap_percentage, … } }'); return r.data.data; };
const globalOverview: CatalogEntry = {
  ...globalBase, id: 'global.overview', title: 'Global crypto market', description: 'Total market cap, 24 h volume and change across all cryptocurrencies.', fields: OVERVIEW_FIELDS, notes: [],
  normalize: payload => { const d = parseGlobal(payload); return datasetOf(OVERVIEW_FIELDS, {rows: [{id: 'global', name: 'All cryptocurrencies', total_market_cap: numeric(d.total_market_cap?.usd), total_volume: numeric(d.total_volume?.usd), market_cap_change_24h: d.market_cap_change_percentage_24h_usd, active_cryptocurrencies: d.active_cryptocurrencies, markets: d.markets, updated_at: d.updated_at}], rejected: 0}, 'updated_at'); },
};
const globalDominance: CatalogEntry = {
  ...globalBase, id: 'global.dominance', title: 'Market dominance', description: 'Each major asset\'s share of total crypto market capitalization.', fields: DOMINANCE_FIELDS, notes: ['CoinGecko returns dominance for the largest assets only.', 'Shares the /global request with Global crypto market (one upstream call serves both).'],
  normalize: payload => { const d = parseGlobal(payload); const entries = Object.entries(d.market_cap_percentage ?? {}); const rows = entries.filter(([, v]) => numeric(v) !== null).map(([k, v]) => ({id: k, name: k.toUpperCase(), dominance: numeric(v)})); const n = datasetOf(DOMINANCE_FIELDS, {rows, rejected: entries.length - rows.length}); return {...n, observedAt: d.updated_at}; },
};

const SEARCH_FIELDS: FieldSpec[] = [f('id', 'Id', 'text', 'Provider id'), f('name', 'Name', 'text', 'name'), f('symbol', 'Symbol', 'text', 'symbol'), f('kind', 'Kind', 'text', 'coin, category or rwa'), f('market_cap_rank', 'Market cap rank', 'quantity', 'market_cap_rank (coins)', 'rank'), f('asset_type', 'Asset type', 'text', 'stock, commodity or etf (real-world assets)')];
const search: CatalogEntry = {
  id: 'search', title: 'Search', group: 'Market intelligence', family: 'coingecko', path: '/search', docsUrl: 'https://docs.coingecko.com/reference/search-data',
  description: 'Find coins, categories and tokenized real-world assets by name or symbol.',
  requires: 'demo', mode: 'live', shape: 'dataset', subjectKind: 'coin', fields: SEARCH_FIELDS, providerMaxLagMs: null,
  params: [{name: 'query', label: 'Search', kind: 'query', required: true, description: 'Name or symbol'}],
  notes: ['Results are sorted by market cap.'],
  ttlMs: () => 60 * MIN,
  request: p => ({path: '/search', query: {query: String(p.query).toLowerCase()}}),
  normalize: payload => {
    const d = payload as {coins?: unknown; categories?: unknown; rwas?: unknown} | null;
    if (!d || typeof d !== 'object') throw new PayloadError('expected a search result object');
    const coins = rowsFrom(d.coins ?? [], z.object({id: z.string().min(1), name: z.string(), symbol: str(60), market_cap_rank: loose}), x => ({id: x.id, name: x.name, symbol: x.symbol, kind: 'coin', market_cap_rank: x.market_cap_rank, asset_type: null}));
    const cats = rowsFrom(d.categories ?? [], z.object({id: z.union([z.string(), z.number()]).transform(String), name: z.string()}), x => ({id: x.id, name: x.name, symbol: null, kind: 'category', market_cap_rank: null, asset_type: null}));
    const rwas = rowsFrom(d.rwas ?? [], z.object({id: z.string().min(1), name: z.string(), symbol: str(60), asset_type: str(20)}), x => ({id: x.id, name: x.name, symbol: x.symbol, kind: 'rwa', market_cap_rank: null, asset_type: x.asset_type}));
    return datasetOf(SEARCH_FIELDS, {rows: [...coins.rows, ...cats.rows, ...rwas.rows].slice(0, 60), rejected: coins.rejected + cats.rejected + rwas.rejected});
  },
  window: () => ({kind: 'instant', description: 'Current listings'}),
  fixture: p => {
    const q = String(p.query).toLowerCase(), hit = (s: string) => s.toLowerCase().includes(q);
    return {coins: FIXTURE_COINS.filter(c => hit(c.id) || hit(c.name) || hit(c.symbol)).map((c, i) => ({id: c.id, name: c.name, symbol: c.symbol.toUpperCase(), market_cap_rank: i + 1})),
      categories: [], rwas: FIXTURE_RWAS.filter(r => hit(r.name) || hit(r.symbol)).map(r => ({id: r.id, name: r.name, symbol: r.symbol.toUpperCase(), asset_type: r.asset_type}))};
  },
};

// ── Real-world assets ──────────────────────────────────────────────────────

const rwaMarkets: CatalogEntry = {
  id: 'rwas.markets', title: 'Tokenized real-world assets', group: 'Real-world assets', family: 'coingecko', path: '/rwas/markets', docsUrl: 'https://docs.coingecko.com/reference/rwas-markets',
  description: 'Tokenized stocks, commodities and ETFs: price, tokenized market cap, volume and changes.',
  requires: 'demo', mode: 'live', shape: 'dataset', subjectKind: 'rwa', fields: RWA_FIELDS, providerMaxLagMs: 60 * MIN,
  params: [{name: 'asset_type', label: 'Asset type', kind: 'enum', required: false, default: 'all', options: ['all', 'stock', 'commodity', 'etf'], description: 'Filter by underlying asset type'},
    {name: 'per_page', label: 'Rows', kind: 'int', required: false, default: 50, min: 1, max: 100, description: 'Rows, by tokenized market cap'}],
  notes: ['Values describe the tokenized representations traded on crypto markets, not the underlying security or commodity.', 'Non-tokenized RWAs are excluded.'],
  ttlMs: () => 5 * MIN,
  request: p => ({path: '/rwas/markets', query: {order: 'market_cap_desc', per_page: String(p.per_page ?? 50), page: '1', price_change_percentage: '24h,7d,30d,1y', ...(p.asset_type && p.asset_type !== 'all' ? {asset_type: String(p.asset_type)} : {})}}),
  normalize: payload => datasetOf(RWA_FIELDS, rowsFrom(payload, z.object({id: z.string().min(1).max(200), name: z.string().max(200), symbol: str(60), asset_type: str(20),
    tokenized_market_data: z.object({current_price: loose, market_cap: loose, total_volume: loose, last_updated: isoish, price_change_percentage_24h_in_currency: loose, price_change_percentage_7d_in_currency: loose, price_change_percentage_30d_in_currency: loose, price_change_percentage_1y_in_currency: loose}).partial().nullish()}),
  x => { const m = x.tokenized_market_data ?? {}; return {id: x.id, name: x.name, symbol: x.symbol?.toUpperCase() ?? null, asset_type: x.asset_type, price: m.current_price ?? null, market_cap: m.market_cap ?? null, volume_24h: m.total_volume ?? null,
    change_24h: m.price_change_percentage_24h_in_currency ?? null, change_7d: m.price_change_percentage_7d_in_currency ?? null, change_30d: m.price_change_percentage_30d_in_currency ?? null, change_1y: m.price_change_percentage_1y_in_currency ?? null, last_updated: m.last_updated ?? null}; }), 'last_updated'),
  window: () => ({kind: 'trailing', description: 'Latest price; changes over trailing windows'}),
  fixture: (p, rand) => FIXTURE_RWAS.filter(r => !p.asset_type || p.asset_type === 'all' || r.asset_type === p.asset_type).map(r => ({id: r.id, name: r.name, symbol: r.symbol, asset_type: r.asset_type,
    tokenized_market_data: {current_price: r.price, market_cap: r.price * 1e6 * (1 + rand()), total_volume: r.price * 1e5 * rand(), last_updated: new Date(FIXTURE_ANCHOR).toISOString(), price_change_percentage_24h_in_currency: rand() * 2 - 1, price_change_percentage_7d_in_currency: rand() * 4 - 2, price_change_percentage_30d_in_currency: rand() * 8 - 4, price_change_percentage_1y_in_currency: rand() * 30 - 5}})),
};

// ── Registry ───────────────────────────────────────────────────────────────

export const CATALOG: readonly CatalogEntry[] = [coinsMarkets, coinsMarketChart, coinsMarketChartRange, coinsOhlc, trendingPools, newPools, topPools, tokenPools, poolsMulti, poolOhlcv, poolTrades, tokenInfo, topHolders, holdersChart, categories, globalOverview, globalDominance, search, rwaMarkets];
const BY_ID = new Map(CATALOG.map(e => [e.id, e]));
export const catalogEntry = (id: string): CatalogEntry | undefined => BY_ID.get(id);

/** Data FOUNDRY does not provide, and why — shown in the Market Explorer and docs. */
export const UNSUPPORTED = [
  {need: 'Holder information on Demo or Basic plans', reason: 'Top holders and holder history are Analyst-plan beta endpoints; the token metadata holder count (beta) is the only holder figure on lower plans.'},
  {need: 'Trades older than 24 hours or more than 300 per pool', reason: 'Needs the Analyst-only trading_period/cursor parameters, which FOUNDRY does not use yet.'},
  {need: '5-minute or 1-minute coin history beyond one day', reason: 'Enterprise-only intervals.'},
  {need: 'On-chain networks other than Solana', reason: 'Out of product scope; the API supports them but FOUNDRY validates Solana addresses only.'},
  {need: 'Bulk export or raw API passthrough', reason: 'CoinGecko\'s terms prohibit redistributing or syndicating API access.'},
] as const;

/** Deterministic seed for a fixture request. */
export function fixtureSeed(entry: CatalogEntry, p: Params): number {
  const s = entry.id + JSON.stringify(Object.entries(p).sort());
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
