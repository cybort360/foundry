// Market Objects: self-describing, reusable units of market data.
//
// A *definition* (what a creator saves and reuses) says which catalog dataset to read, which
// metric, for which asset, and which transformation to apply. *Resolving* it against data yields
// a MarketObject: the value plus every declaration needed to trust it — provider, endpoint,
// asset, metric, unit, data type, observation window, refresh policy, timestamps, methodology,
// freshness, missing-value policy and failure policy.
import * as z from 'zod/mini';
import {SpecError, parseWith} from '../spec/common.ts';
import * as T from './transforms.ts';
import {money, percentage, quantity, ratio, scalar, series, timestamp, type AssetRef, type DataType, type Dataset, type DatasetCell, type FieldSpec, type MarketValue, type NumericScalarType, type OhlcvSeries, type ScalarValue, type SeriesPoint, type TimeSeries} from './values.ts';

export const MARKET_OBJECT_SCHEMA_VERSION = 1 as const;

export type DataMode = 'live' | 'historical' | 'fixture';
export const DATA_MODES: readonly DataMode[] = ['live', 'historical', 'fixture'];

/** Data a catalog endpoint produces after normalization (never the raw provider payload). */
export type NormalizedData =
  | {readonly kind: 'dataset'; readonly dataset: Dataset; readonly rejected: number; readonly observedAt: string | null}
  | {readonly kind: 'series'; readonly series: Readonly<Record<string, TimeSeries>>; readonly rejected: number; readonly observedAt: string | null}
  | {readonly kind: 'ohlcv'; readonly ohlcv: OhlcvSeries; readonly rejected: number; readonly observedAt: string | null};

// ── Policies ───────────────────────────────────────────────────────────────

export const MISSING_VALUE_POLICY = {
  propagate: 'Missing provider values are null and never treated as zero. A calculation that needs a missing input is null; aggregations skip missing values; series are joined only on shared timestamps without interpolation.',
} as const;

export const FAILURE_POLICIES = ['fail', 'serve-stale-labelled'] as const;
export type FailurePolicy = (typeof FAILURE_POLICIES)[number];
export const FAILURE_POLICY_TEXT: Record<FailurePolicy, string> = {
  'fail': 'If the provider fails, the object reports the error and shows no value. Synthetic data is never substituted.',
  'serve-stale-labelled': 'If the provider fails, the last successful observation (at most 24 hours old) is shown, explicitly labelled stale with its age. Synthetic data is never substituted.',
};

export interface RefreshPolicy {
  /** How the value is kept current. Published apps never call providers directly. */
  readonly mode: 'cached-on-demand' | 'stream' | 'static-fixture';
  /** Maximum age before a cached observation is refetched. */
  readonly ttlSeconds: number;
}

export type FreshnessStatus = 'fresh' | 'stale' | 'synthetic';
export interface Freshness {
  readonly status: FreshnessStatus;
  /** Milliseconds since FOUNDRY retrieved the data (null for fixtures). */
  readonly ageMs: number | null;
  /** Age after which the observation is considered stale. */
  readonly maxAgeMs: number | null;
  /** True when the provider's own last-updated time is older than the endpoint's staleness bound. */
  readonly providerLagging: boolean;
  readonly note: string;
}

/**
 * Data is `fresh` while younger than its TTL and `stale` afterwards (it is only ever served stale
 * under the serve-stale-labelled failure policy). Independently, `providerLagging` flags data whose
 * provider timestamp is older than `providerMaxLagMs` even though FOUNDRY fetched it just now.
 */
export function assessFreshness({mode, retrievedAt, observedAt, now, ttlMs, providerMaxLagMs}: {mode: DataMode; retrievedAt: string | null; observedAt: string | null; now: number; ttlMs: number; providerMaxLagMs: number | null}): Freshness {
  if (mode === 'fixture') return {status: 'synthetic', ageMs: null, maxAgeMs: null, providerLagging: false, note: 'Synthetic development fixture; not market data.'};
  const age = retrievedAt ? Math.max(0, now - Date.parse(retrievedAt)) : null;
  const lag = observedAt ? now - Date.parse(observedAt) : null;
  const lagging = providerMaxLagMs !== null && lag !== null && lag > providerMaxLagMs;
  const stale = age === null || age > ttlMs;
  const parts = [stale ? `Stale: retrieved ${age === null ? 'at an unknown time' : `${Math.round(age / 1000)} s ago`}, beyond the ${Math.round(ttlMs / 1000)} s refresh interval.` : `Retrieved ${Math.round((age ?? 0) / 1000)} s ago.`];
  if (lagging) parts.push(`Provider last updated this data ${Math.round(lag! / 60000)} min ago.`);
  return {status: stale ? 'stale' : 'fresh', ageMs: age, maxAgeMs: ttlMs, providerLagging: lagging, note: parts.join(' ')};
}

export const ATTRIBUTION = {
  coingecko: {text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/en/api'},
  geckoterminal: {text: 'On-chain data provided by GeckoTerminal', url: 'https://www.geckoterminal.com'},
  fixture: {text: 'Synthetic development fixture — not CoinGecko data', url: null},
  solana: {text: 'On-chain data read from Solana JSON-RPC', url: 'https://solana.com/docs/rpc'},
} as const;
export type Attribution = {readonly text: string; readonly url: string | null};

// ── Definitions ────────────────────────────────────────────────────────────

export const TRANSFORM_OPS = ['none', 'percent_change', 'moving_average', 'ema', 'returns', 'realized_volatility', 'drawdown', 'max_drawdown', 'rebase',
  'relative_performance', 'correlation', 'weighted_index', 'ratio', 'rank', 'zscore', 'minmax', 'aggregate'] as const;
export type TransformOp = (typeof TRANSFORM_OPS)[number];

const paramValue = z.union([z.string().check(z.maxLength(200)), z.number().check(z.refine(Number.isFinite))]);
const params = z.record(z.string().check(z.regex(/^[a-z_]{1,32}$/)), paramValue).check(z.refine(p => Object.keys(p).length <= 12, {error: 'Too many parameters'}));
const fieldName = z.string({error: 'Invalid metric'}).check(z.regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/, {error: 'Invalid metric'}));
const seriesRef = z.object({params, metric: fieldName});

export const definitionSchema = z.object({
  schemaVersion: z.literal(MARKET_OBJECT_SCHEMA_VERSION, {error: 'Unsupported Market Object schema version'}),
  title: z.string({error: 'Invalid title'}).check(z.trim(), z.minLength(1, {error: 'Title is required'}), z.maxLength(80, {error: 'Title is too long'})),
  dataset: z.string({error: 'Invalid dataset'}).check(z.regex(/^[a-z_.]{3,48}$/, {error: 'Invalid dataset'})),
  params,
  metric: fieldName,
  /** Row id for dataset metrics (e.g. a coin id). Omit to use the whole column. */
  subject: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
  transform: z._default(z.object({
    op: z.enum(TRANSFORM_OPS, {error: 'Unknown transformation'}),
    window: z.optional(z.int().check(z.gte(1), z.lte(1000))),
    fn: z.optional(z.enum(['count', 'sum', 'mean', 'median', 'min', 'max'])),
    numerator: z.optional(fieldName),
    denominator: z.optional(fieldName),
    direction: z.optional(z.enum(['asc', 'desc'])),
    benchmark: z.optional(seriesRef),
    components: z.optional(z.array(z.object({params, weight: z.number().check(z.gte(0), z.lte(1e15))})).check(z.minLength(1), z.maxLength(10))),
  }), {op: 'none'}),
  failurePolicy: z._default(z.enum(FAILURE_POLICIES), 'fail'),
});
export type MarketObjectDefinition = z.output<typeof definitionSchema>;
export type TransformSpec = MarketObjectDefinition['transform'];

/** Structural validation (the server additionally validates `params` against the catalog). */
export function validateDefinition(value: unknown): MarketObjectDefinition {
  const def = parseWith(definitionSchema, value);
  const t = def.transform, need = (cond: boolean, message: string) => { if (!cond) throw new SpecError([{path: 'transform', message}]); };
  if (t.op === 'moving_average' || t.op === 'ema') need(t.window !== undefined && t.window >= 2, 'Moving averages need a window of at least 2');
  if (t.op === 'aggregate') need(!!t.fn, 'Choose an aggregation');
  if (t.op === 'ratio') need(!!t.numerator && !!t.denominator, 'A ratio needs a numerator and a denominator field');
  if (t.op === 'relative_performance' || t.op === 'correlation') need(!!t.benchmark, 'Choose a benchmark to compare against');
  if (t.op === 'weighted_index') need(!!t.components?.length, 'An index needs components');
  return def;
}

/** Which transformations apply to which input shape. */
export const TRANSFORMS_FOR = {
  series: ['none', 'percent_change', 'moving_average', 'ema', 'returns', 'realized_volatility', 'drawdown', 'max_drawdown', 'rebase', 'relative_performance', 'correlation', 'weighted_index'],
  column: ['none', 'rank', 'zscore', 'minmax', 'aggregate', 'ratio'],
  row: ['none', 'ratio'],
} as const satisfies Record<string, readonly TransformOp[]>;

// ── Resolution ─────────────────────────────────────────────────────────────

export interface Provenance {
  readonly provider: string;
  /** Catalog endpoint id, e.g. `coins.market_chart`. */
  readonly endpoint: string;
  /** Documented provider path template, e.g. `/coins/{id}/market_chart`. */
  readonly path: string;
  readonly docsUrl: string | null;
  readonly mode: DataMode;
  readonly retrievedAt: string | null;
  readonly cached: boolean;
  readonly attribution: Attribution;
}

export interface ObservationWindow {
  readonly kind: 'instant' | 'trailing' | 'range';
  readonly description: string;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly interval?: string;
}

export interface MarketObject<V extends MarketValue = MarketValue> {
  readonly id: string;
  readonly schemaVersion: typeof MARKET_OBJECT_SCHEMA_VERSION;
  readonly title: string;
  readonly provider: string;
  readonly source: {readonly endpoint: string; readonly path: string; readonly docsUrl: string | null; readonly params: Readonly<Record<string, string | number>>};
  readonly subject: AssetRef | null;
  readonly metric: {readonly name: string; readonly label: string};
  readonly unit: string;
  readonly dataType: DataType;
  readonly window: ObservationWindow;
  readonly refresh: RefreshPolicy;
  readonly timestamp: {readonly observedAt: string | null; readonly retrievedAt: string | null};
  readonly methodology: string;
  readonly freshness: Freshness;
  readonly missingValuePolicy: string;
  readonly failurePolicy: {readonly mode: FailurePolicy; readonly description: string};
  readonly mode: DataMode;
  readonly attribution: Attribution;
  readonly value: V;
}

/** Inputs the resolver needs: the primary data and, for comparisons, additional series. */
export interface ResolveInput {
  readonly primary: NormalizedData;
  readonly benchmark?: NormalizedData;
  readonly components?: readonly NormalizedData[];
  readonly provenance: Provenance;
  readonly window: ObservationWindow;
  readonly refresh: RefreshPolicy;
  readonly freshness: Freshness;
  /** Display info for subjects (asset references) by row id. */
  readonly subjectRef?: (id: string) => AssetRef | null;
  readonly metricLabel?: (metric: string) => string;
}

export class ResolveError extends Error {
  constructor(message: string) { super(message); this.name = 'ResolveError'; }
}

/** FNV-1a 32-bit hash, hex: a short stable id for a definition (not a security hash). */
export function definitionId(def: MarketObjectDefinition): string {
  const canonical = JSON.stringify(def, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) { h ^= canonical.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `mo_${def.dataset.replace(/\W/g, '_')}_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** Extracts a numeric series for `metric` from series or OHLCV data. */
export function seriesOf(data: NormalizedData, metric: string): TimeSeries {
  if (data.kind === 'series') {
    const s = data.series[metric];
    if (!s) throw new ResolveError(`Metric "${metric}" is not available here; choose one of: ${Object.keys(data.series).join(', ')}`);
    return s;
  }
  if (data.kind === 'ohlcv') {
    const key = metric as 'open' | 'high' | 'low' | 'close' | 'volume';
    if (!['open', 'high', 'low', 'close', 'volume'].includes(metric)) throw new ResolveError(`Metric "${metric}" is not available here; choose open, high, low, close or volume`);
    return series(data.ohlcv.candles.map(c => [c.t, c[key]] as const), {valueType: 'money', interval: data.ohlcv.interval});
  }
  throw new ResolveError('This transformation needs time-series data');
}

function fieldOf(dataset: Dataset, name: string): FieldSpec {
  const f = dataset.fields.find(x => x.name === name);
  if (!f) throw new ResolveError(`Field "${name}" is not in this dataset`);
  return f;
}

const numbers = (dataset: Dataset, field: string): (number | null)[] => dataset.rows.map(r => typeof r[field] === 'number' ? r[field] as number : null);
const asScalar = (f: FieldSpec, v: DatasetCell): ScalarValue => {
  if (f.type === 'timestamp') return timestamp(typeof v === 'string' || typeof v === 'number' ? v : null);
  if (f.type === 'boolean') return {type: 'boolean', value: typeof v === 'boolean' ? v : null};
  if (f.type === 'text') return {type: 'text', value: typeof v === 'string' ? v : null};
  return scalar(f.type, typeof v === 'number' ? v : null, f.unit);
};

interface Computed { value: MarketValue; unit: string; methodology: string; label: string }

function computeSeries(def: MarketObjectDefinition, input: ResolveInput): Computed {
  const s = seriesOf(input.primary, def.metric), t = def.transform, label = input.metricLabel?.(def.metric) ?? def.metric;
  const pts = s.points, interval = s.interval;
  const valid = pts.filter(([, v]) => v !== null).length;
  const base = `${label} (${valid} observations, ${interval} interval)`;
  switch (t.op) {
    case 'none': return {value: s, unit: s.unit, label, methodology: `${base}, as reported by the provider.`};
    case 'percent_change': return {value: percentage(T.seriesPercentChange(pts)), unit: '%', label: `${label} change`, methodology: `Percentage change of ${base} from the first to the last available observation: (last − first) ÷ |first| × 100.`};
    case 'moving_average': return {value: T.asSeries(T.movingAverage(pts, t.window!), s.valueType, interval, s.unit), unit: s.unit, label: `${t.window}-period SMA of ${label}`, methodology: `Simple moving average of the last ${t.window} observations of ${base}. Undefined until the window is full or when any value in it is missing.`};
    case 'ema': return {value: T.asSeries(T.exponentialMovingAverage(pts, t.window!), s.valueType, interval, s.unit), unit: s.unit, label: `${t.window}-period EMA of ${label}`, methodology: `Exponential moving average of ${base} with α = 2 ÷ (${t.window} + 1), seeded with the simple average of the first ${t.window} values; restarts after a missing value.`};
    case 'returns': return {value: T.asSeries(T.returns(pts, 'simple').map(([x, r]) => [x, r === null ? null : r * 100] as const), 'percentage', interval), unit: '%', label: `${label} period returns`, methodology: `Simple returns between consecutive available observations of ${base}: (Pₜ ÷ Pₜ₋₁ − 1) × 100. No return is computed across a missing value.`};
    case 'realized_volatility': {
      const r = T.realizedVolatility(pts);
      return {value: percentage(r.value), unit: '%', label: `${label} realized volatility (annualized)`, methodology: `Annualized realized volatility: sample standard deviation of ${r.observations} log returns ln(Pₜ ÷ Pₜ₋₁) of ${base}, × √(${r.periodsPerYear?.toFixed(1) ?? 'n/a'} periods per year; 365-day year, continuous trading) × 100. Requires at least 10 regularly spaced returns. Close-to-close only; this is not the 24 h high–low range.`};
    }
    case 'drawdown': return {value: T.asSeries(T.drawdownSeries(pts), 'percentage', interval), unit: '%', label: `${label} drawdown`, methodology: `Drawdown of ${base} from its running peak: (Pₜ ÷ max Pₛ for s ≤ t − 1) × 100.`};
    case 'max_drawdown': {
      const d = T.maxDrawdown(pts);
      const when = d.peakAt !== null && d.troughAt !== null ? ` Peak ${new Date(d.peakAt).toISOString()}, trough ${new Date(d.troughAt).toISOString()}.` : '';
      return {value: percentage(d.value), unit: '%', label: `${label} maximum drawdown`, methodology: `Largest peak-to-trough decline of ${base}: min over t of (Pₜ ÷ running peak − 1) × 100.${when}`};
    }
    case 'rebase': return {value: T.asSeries(T.rebase(pts, 100), 'quantity', interval, 'index'), unit: 'index', label: `${label} rebased to 100`, methodology: `${base} divided by its first available value × 100.`};
    case 'relative_performance': {
      const b = seriesOf(input.benchmark!, t.benchmark!.metric);
      return {value: T.asSeries(T.relativePerformance(pts, b.points), 'percentage', interval), unit: '%', label: `${label} vs benchmark`, methodology: `Relative performance against the benchmark over shared timestamps: (Aₜ ÷ A₀) ÷ (Bₜ ÷ B₀) × 100 − 100, where 0 is the first shared timestamp. Positive values mean outperformance.`};
    }
    case 'correlation': {
      const b = seriesOf(input.benchmark!, t.benchmark!.metric);
      const c = T.correlation(pts, b.points);
      return {value: ratio(c.value), unit: '', label: `${label} correlation with benchmark`, methodology: `Pearson correlation of log returns over ${c.pairs} shared periods (inner join on timestamps, no interpolation). Requires at least 10 pairs. Range −1 to 1.`};
    }
    case 'weighted_index': {
      const comps = (input.components ?? []).map((d, i) => ({id: String(i), points: seriesOf(d, def.metric).points, weight: t.components![i]!.weight}));
      return {value: T.asSeries(T.weightedIndex(comps, 100), 'quantity', interval, 'index'), unit: 'index', label: `Weighted index of ${comps.length} components`, methodology: `Fixed-weight index, base 100 at the first timestamp where every component has a value: 100 × Σ wᵢ(Pᵢ,ₜ ÷ Pᵢ,₀) ÷ Σ wᵢ, weights ${t.components!.map(c => c.weight).join(', ')}. A timestamp where any component is missing is omitted (no re-weighting).`};
    }
    default: throw new ResolveError(`"${t.op}" does not apply to time series`);
  }
}

function computeDataset(def: MarketObjectDefinition, input: ResolveInput, dataset: Dataset): Computed {
  const t = def.transform, label = input.metricLabel?.(def.metric) ?? fieldOf(dataset, def.metric).label;
  if (def.subject !== undefined) {
    const row = dataset.rows.find(r => r.id === def.subject);
    if (!row) throw new ResolveError(`"${def.subject}" is not in this dataset`);
    if (t.op === 'ratio') {
      const n = fieldOf(dataset, t.numerator!), d = fieldOf(dataset, t.denominator!);
      if (n.unit !== d.unit) throw new ResolveError(`A ratio needs fields in the same unit (${n.unit || 'none'} vs ${d.unit || 'none'})`);
      return {value: ratio(T.positiveRatio(row[n.name] as number | null, row[d.name] as number | null)), unit: '×', label: `${n.label} ÷ ${d.label}`, methodology: `${n.label} ÷ ${d.label} (both ${n.unit}); unavailable when either is missing or the denominator is not positive.`};
    }
    if (t.op !== 'none') throw new ResolveError(`"${t.op}" needs a time series or a whole column; remove the asset or choose another transformation`);
    const f = fieldOf(dataset, def.metric);
    return {value: asScalar(f, row[f.name] ?? null), unit: f.unit, label, methodology: `${f.label} as reported by the provider. ${f.description}`};
  }
  const f = fieldOf(dataset, def.metric);
  const column = (name: string, type: FieldSpec['type'], unit: string, values: DatasetCell[], descr: string): Dataset => ({type: 'dataset',
    fields: [{name: 'id', label: 'Identifier', type: 'text', unit: '', description: 'Provider identifier'}, {name: 'name', label: 'Name', type: 'text', unit: '', description: 'Display name'}, {name, label: name, type, unit, description: descr}],
    rows: dataset.rows.map((r, i) => ({id: r.id ?? null, name: r.name ?? null, [name]: values[i] ?? null}))});
  const xs = numbers(dataset, f.name);
  switch (t.op) {
    case 'none': return {value: column(f.name, f.type, f.unit, dataset.rows.map(r => r[f.name] ?? null), f.description), unit: f.unit, label, methodology: `${f.label} for each of ${dataset.rows.length} rows, as reported. ${f.description}`};
    case 'rank': return {value: column('rank', 'quantity', 'rank', T.rank(xs, t.direction ?? 'desc'), `Rank by ${f.label}`), unit: 'rank', label: `Rank by ${label}`, methodology: `Standard competition ranking by ${f.label} (${t.direction === 'asc' ? 'smallest' : 'largest'} first; ties share a rank, the next rank is skipped). Rows with missing values are not ranked.`};
    case 'zscore': return {value: column('zscore', 'ratio', '', T.zScores(xs), `z-score of ${f.label}`), unit: 'σ', label: `${label} z-score`, methodology: `(x − mean) ÷ population standard deviation of ${f.label} across available rows.`};
    case 'minmax': return {value: column('scaled', 'ratio', '', T.minMaxScale(xs), `${f.label} scaled to 0–1`), unit: '', label: `${label} scaled 0–1`, methodology: `(x − min) ÷ (max − min) of ${f.label} across available rows.`};
    case 'aggregate': {
      const v = T.aggregate(xs, t.fn!);
      const value = t.fn === 'count' ? quantity(v, 'rows') : f.type === 'money' ? money(v) : f.type === 'percentage' ? percentage(v) : scalar(f.type as NumericScalarType, v, f.unit);
      return {value, unit: t.fn === 'count' ? 'rows' : f.unit, label: `${t.fn} of ${label}`, methodology: `${t.fn} of ${f.label} over ${xs.filter(x => x !== null).length} of ${xs.length} rows with available values (missing values skipped).`};
    }
    case 'ratio': {
      const n = fieldOf(dataset, t.numerator!), d = fieldOf(dataset, t.denominator!);
      if (n.unit !== d.unit) throw new ResolveError(`A ratio needs fields in the same unit (${n.unit || 'none'} vs ${d.unit || 'none'})`);
      return {value: column('ratio', 'ratio', '×', dataset.rows.map(r => T.positiveRatio(r[n.name] as number | null, r[d.name] as number | null)), `${n.label} ÷ ${d.label}`), unit: '×', label: `${n.label} ÷ ${d.label}`, methodology: `${n.label} ÷ ${d.label} per row (both ${n.unit}); unavailable when either is missing or the denominator is not positive.`};
    }
    default: throw new ResolveError(`"${t.op}" needs a time series; choose a historical dataset`);
  }
}

/** Resolves a validated definition against normalized data into a fully declared Market Object. */
export function resolveDefinition(def: MarketObjectDefinition, input: ResolveInput): MarketObject {
  const computed = input.primary.kind === 'dataset' ? computeDataset(def, input, input.primary.dataset) : computeSeries(def, input);
  const p = input.provenance;
  return {
    id: definitionId(def),
    schemaVersion: MARKET_OBJECT_SCHEMA_VERSION,
    title: def.title,
    provider: p.provider,
    source: {endpoint: p.endpoint, path: p.path, docsUrl: p.docsUrl, params: def.params},
    subject: def.subject !== undefined ? input.subjectRef?.(def.subject) ?? null : null,
    metric: {name: def.metric, label: computed.label},
    unit: computed.unit,
    dataType: computed.value.type,
    window: input.window,
    refresh: input.refresh,
    timestamp: {observedAt: input.primary.observedAt, retrievedAt: p.retrievedAt},
    methodology: computed.methodology + (input.primary.rejected ? ` ${input.primary.rejected} malformed provider record(s) were rejected during validation.` : ''),
    freshness: input.freshness,
    missingValuePolicy: MISSING_VALUE_POLICY.propagate,
    failurePolicy: {mode: def.failurePolicy, description: FAILURE_POLICY_TEXT[def.failurePolicy]},
    mode: p.mode,
    attribution: p.attribution,
    value: computed.value,
  };
}

export type {SeriesPoint};
