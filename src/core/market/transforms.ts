// Reusable market transformations. Pure functions over plain numbers and time series.
//
// Shared rules:
//   - `null` is "unavailable" and is never treated as zero. A calculation that needs a missing
//     input returns `null`; aggregations skip missing values and say so in their methodology.
//   - Percentages are in percent points (5 = 5 %). Ratios are unitless.
//   - Series are sorted ascending by timestamp (Unix ms). Two series are combined only on
//     timestamps present in both (inner join); nothing is interpolated or forward-filled.
//   - Crypto markets trade continuously, so annualization uses 365 days of 24 hours.
import {finite, series, type SeriesPoint, type TimeSeries} from './values.ts';

export class TransformError extends Error {
  constructor(message: string) { super(message); this.name = 'TransformError'; }
}

const MS_PER_YEAR = 365 * 24 * 60 * 60 * 1000;
const present = (xs: readonly (number | null)[]): number[] => xs.filter((x): x is number => x !== null && Number.isFinite(x));

// ── Point calculations ─────────────────────────────────────────────────────

/** Percentage change from `from` to `to`: (to − from) ÷ |from| × 100. Null if either is missing or `from` is 0. */
export function percentChange(from: number | null, to: number | null): number | null {
  if (from === null || to === null || from === 0) return null;
  return finite((to - from) / Math.abs(from) * 100);
}

/** Safe division; null when either side is missing or the denominator is not positive. */
export function positiveRatio(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || !(denominator > 0)) return null;
  return finite(numerator / denominator);
}

/**
 * Liquidity turnover: traded volume over a window ÷ pool liquidity (reserve in USD), unitless.
 * 3 means the pool's entire liquidity traded three times in the window. Both inputs must be USD.
 */
export const liquidityRatio = (volumeUsd: number | null, liquidityUsd: number | null) => positiveRatio(volumeUsd, liquidityUsd);

/** 24 h volume ÷ market capitalization, unitless (share of market value traded in 24 h). */
export const volumeToMarketCap = (volumeUsd: number | null, marketCapUsd: number | null) => positiveRatio(volumeUsd, marketCapUsd);

// ── Aggregation and descriptive statistics ─────────────────────────────────

export type AggregateFn = 'count' | 'sum' | 'mean' | 'median' | 'min' | 'max';

/** Aggregates available values. `count` counts available values; the others return null when none are available. */
export function aggregate(values: readonly (number | null)[], fn: AggregateFn): number | null {
  const xs = present(values);
  if (fn === 'count') return xs.length;
  if (!xs.length) return null;
  switch (fn) {
    case 'sum': return xs.reduce((a, b) => a + b, 0);
    case 'mean': return mean(xs);
    case 'min': return Math.min(...xs);
    case 'max': return Math.max(...xs);
    case 'median': {
      const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
      return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
    }
  }
}

/** Σ wᵢxᵢ ÷ Σ wᵢ over pairs where both value and weight are available and the weight is ≥ 0. */
export function weightedMean(values: readonly (number | null)[], weights: readonly (number | null)[]): number | null {
  if (values.length !== weights.length) throw new TransformError('values and weights must have the same length');
  let num = 0, den = 0;
  values.forEach((x, i) => { const w = weights[i]; if (x !== null && w !== null && w !== undefined && w >= 0 && Number.isFinite(x) && Number.isFinite(w)) { num += w * x; den += w; } });
  return den > 0 ? num / den : null;
}

function mean(xs: readonly number[]): number { return xs.reduce((a, b) => a + b, 0) / xs.length; }

/**
 * Standard deviation of the available values. `sample` (default) divides by n − 1 (Bessel's
 * correction), appropriate when the values are a sample of a longer process such as returns.
 */
export function standardDeviation(values: readonly (number | null)[], {sample = true}: {sample?: boolean} = {}): number | null {
  const xs = present(values);
  const dof = sample ? xs.length - 1 : xs.length;
  if (dof < 1) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / dof);
}

// ── Series utilities ───────────────────────────────────────────────────────

/** Inner join of two series on identical timestamps, skipping points where either value is missing. */
export function align(a: readonly SeriesPoint[], b: readonly SeriesPoint[]): [t: number, a: number, b: number][] {
  const right = new Map(b.map(([t, v]) => [t, v]));
  const out: [number, number, number][] = [];
  for (const [t, x] of a) { const y = right.get(t); if (x !== null && y !== null && y !== undefined) out.push([t, x, y]); }
  return out;
}

/** Median spacing between consecutive timestamps (ms); null with fewer than two points. */
export function medianSpacing(points: readonly SeriesPoint[]): number | null {
  const gaps: number[] = [];
  for (let i = 1; i < points.length; i++) gaps.push(points[i]![0] - points[i - 1]![0]);
  return gaps.length ? aggregate(gaps, 'median') : null;
}

/**
 * Period returns between consecutive available observations.
 * `log` (default): ln(Pₜ ÷ Pₜ₋₁) — additive over time, used for volatility and correlation.
 * `simple`: Pₜ ÷ Pₜ₋₁ − 1, as a fraction (not percent).
 * A missing or non-positive price breaks the chain: no return is produced across the gap.
 */
export function returns(points: readonly SeriesPoint[], kind: 'log' | 'simple' = 'log'): SeriesPoint[] {
  const out: SeriesPoint[] = [];
  for (let i = 1; i < points.length; i++) {
    const [, p0] = points[i - 1]!, [t, p1] = points[i]!;
    if (p0 === null || p1 === null || !(p0 > 0) || !(p1 > 0)) continue;
    out.push([t, kind === 'log' ? Math.log(p1 / p0) : p1 / p0 - 1]);
  }
  return out;
}

/** Percentage change between the first and last available observations of a series. */
export function seriesPercentChange(points: readonly SeriesPoint[]): number | null {
  const xs = points.filter(([, v]) => v !== null);
  return xs.length < 2 ? null : percentChange(xs[0]![1], xs[xs.length - 1]![1]);
}

/**
 * Simple moving average over the last `window` observations. A point is null until the window is
 * full, and null whenever any value inside the window is missing (no silent shrinking).
 */
export function movingAverage(points: readonly SeriesPoint[], window: number): SeriesPoint[] {
  assertWindow(window, points.length);
  return points.map(([t], i) => {
    if (i + 1 < window) return [t, null] as const;
    const slice = points.slice(i + 1 - window, i + 1).map(([, v]) => v);
    return [t, slice.includes(null) ? null : mean(slice as number[])] as const;
  });
}

/**
 * Exponential moving average with α = 2 ÷ (window + 1), seeded with the simple average of the
 * first `window` values. A missing value restarts the seed after the gap.
 */
export function exponentialMovingAverage(points: readonly SeriesPoint[], window: number): SeriesPoint[] {
  assertWindow(window, points.length);
  const alpha = 2 / (window + 1);
  const out: SeriesPoint[] = [];
  let ema: number | null = null, seed: number[] = [];
  for (const [t, v] of points) {
    if (v === null) { ema = null; seed = []; out.push([t, null]); continue; }
    if (ema === null) {
      seed.push(v);
      if (seed.length === window) { ema = mean(seed); out.push([t, ema]); } else out.push([t, null]);
    } else { ema = alpha * v + (1 - alpha) * ema; out.push([t, ema]); }
  }
  return out;
}

function assertWindow(window: number, n: number) {
  if (!Number.isInteger(window) || window < 1) throw new TransformError('window must be a positive integer');
  if (window > Math.max(1, n)) throw new TransformError(`window of ${window} exceeds the ${n} available observations`);
}

export interface VolatilityResult {
  /** Annualized realized volatility in percent points. */
  readonly value: number | null;
  readonly observations: number;
  readonly periodMs: number | null;
  readonly periodsPerYear: number | null;
}

/**
 * Realized (historical) volatility: the sample standard deviation of log returns, annualized by
 * √(periods per year), in percent.
 *
 *     σ_annual = stdev(ln(Pₜ ÷ Pₜ₋₁)) × √(365 d ÷ Δt) × 100
 *
 * Δt is the median spacing of the input, so the series must be (approximately) regularly spaced;
 * irregular inputs (any gap more than 1.5× the median) are rejected rather than mis-scaled.
 * Needs at least `minReturns` returns (default 10). Uses close-to-close prices only: it is not an
 * intraday high–low estimator, and the 24 h high–low range field is not a volatility measure.
 */
export function realizedVolatility(points: readonly SeriesPoint[], {minReturns = 10}: {minReturns?: number} = {}): VolatilityResult {
  const available = points.filter(([, v]) => v !== null);
  const periodMs = medianSpacing(available);
  const r = returns(available, 'log');
  if (periodMs === null || periodMs <= 0 || r.length < minReturns) return {value: null, observations: r.length, periodMs, periodsPerYear: null};
  for (let i = 1; i < available.length; i++) {
    if (available[i]![0] - available[i - 1]![0] > periodMs * 1.5) throw new TransformError('realized volatility needs regularly spaced observations; the series has gaps');
  }
  const periodsPerYear = MS_PER_YEAR / periodMs;
  const sd = standardDeviation(r.map(([, v]) => v));
  return {value: sd === null ? null : sd * Math.sqrt(periodsPerYear) * 100, observations: r.length, periodMs, periodsPerYear};
}

/**
 * Pearson correlation in [−1, 1]. By default computed on log returns of the two series over their
 * common timestamps (correlating price levels of trending assets is spurious). Needs at least
 * `minPairs` (default 10) aligned pairs. Returns null when either side has zero variance.
 */
export function correlation(a: readonly SeriesPoint[], b: readonly SeriesPoint[], {on = 'returns', minPairs = 10}: {on?: 'returns' | 'levels'; minPairs?: number} = {}): {value: number | null; pairs: number} {
  const common = align(a, b);
  const pairs = on === 'levels'
    ? common.map(([, x, y]) => [x, y] as const)
    : align(returns(common.map(([t, x]) => [t, x] as const)), returns(common.map(([t, , y]) => [t, y] as const))).map(([, x, y]) => [x, y] as const);
  if (pairs.length < minPairs) return {value: null, pairs: pairs.length};
  const mx = mean(pairs.map(p => p[0])), my = mean(pairs.map(p => p[1]));
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of pairs) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  if (sxx === 0 || syy === 0) return {value: null, pairs: pairs.length};
  return {value: Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy))), pairs: pairs.length};
}

/**
 * Drawdown from the running peak, in percent (≤ 0): (Pₜ ÷ maxₛ≤ₜ Pₛ − 1) × 100.
 * Missing observations produce null drawdown points but do not reset the peak.
 */
export function drawdownSeries(points: readonly SeriesPoint[]): SeriesPoint[] {
  let peak = -Infinity;
  return points.map(([t, v]) => {
    if (v === null || !(v > 0)) return [t, null] as const;
    peak = Math.max(peak, v);
    return [t, (v / peak - 1) * 100] as const;
  });
}

/** Maximum drawdown (most negative drawdown, in percent) with the peak and trough timestamps. */
export function maxDrawdown(points: readonly SeriesPoint[]): {value: number | null; peakAt: number | null; troughAt: number | null} {
  let peak = -Infinity, peakAt: number | null = null, worst = 0, best: {peakAt: number | null; troughAt: number | null} = {peakAt: null, troughAt: null}, seen = 0;
  for (const [t, v] of points) {
    if (v === null || !(v > 0)) continue;
    seen++;
    if (v > peak) { peak = v; peakAt = t; }
    const dd = (v / peak - 1) * 100;
    if (dd < worst) { worst = dd; best = {peakAt, troughAt: t}; }
  }
  return seen < 2 ? {value: null, peakAt: null, troughAt: null} : {value: worst, ...best};
}

/**
 * Relative performance of `asset` against `benchmark`, in percent, over their common timestamps:
 *     (Aₜ ÷ A₀) ÷ (Bₜ ÷ B₀) × 100 − 100
 * where 0 is the first common timestamp. +10 means the asset outperformed by 10 % (ratio-based).
 */
export function relativePerformance(asset: readonly SeriesPoint[], benchmark: readonly SeriesPoint[]): SeriesPoint[] {
  const common = align(asset, benchmark).filter(([, a, b]) => a > 0 && b > 0);
  if (!common.length) return [];
  const [, a0, b0] = common[0]!;
  return common.map(([t, a, b]) => [t, ((a / a0) / (b / b0)) * 100 - 100] as const);
}

/** The two series restricted to the timestamps where both have a value, with coverage: the share
 *  of all distinct timestamps (of either series) that both observed. Nothing is interpolated, so
 *  differing market hours and missing observations reduce coverage instead of inventing prices. */
export function alignPair(a: readonly SeriesPoint[], b: readonly SeriesPoint[]): {a: SeriesPoint[]; b: SeriesPoint[]; shared: number; coverage: number | null} {
  const common = align(a, b);
  const all = new Set<number>();
  for (const [t, v] of a) if (v !== null) all.add(t);
  for (const [t, v] of b) if (v !== null) all.add(t);
  return {a: common.map(([t, x]) => [t, x] as const), b: common.map(([t, , y]) => [t, y] as const), shared: common.length, coverage: all.size ? common.length / all.size * 100 : null};
}

/** Premium or discount of A over B at each shared timestamp: (A ÷ B − 1) × 100. A tracking
 *  difference between two prices, not a tradable spread: fees, transfer limits, redemption terms
 *  and market hours are not included. */
export function spread(a: readonly SeriesPoint[], b: readonly SeriesPoint[]): {series: SeriesPoint[]; latest: number | null; mean: number | null; maxAbs: number | null} {
  const pts = align(a, b).filter(([, , y]) => y > 0).map(([t, x, y]) => [t, (x / y - 1) * 100] as const);
  if (!pts.length) return {series: [], latest: null, mean: null, maxAbs: null};
  const vals = pts.map(p => p[1]);
  return {series: pts, latest: vals.at(-1)!, mean: vals.reduce((s, v) => s + v, 0) / vals.length, maxAbs: Math.max(...vals.map(Math.abs))};
}

// ── Normalization and ranking ──────────────────────────────────────────────

/** Rebases a series so its first available value equals `base` (default 100). */
export function rebase(points: readonly SeriesPoint[], base = 100): SeriesPoint[] {
  const first = points.find(([, v]) => v !== null && v !== 0)?.[1];
  if (first === undefined || first === null) return points.map(([t]) => [t, null] as const);
  return points.map(([t, v]) => [t, v === null ? null : v / first * base] as const);
}

/** z-score (x − mean) ÷ population stdev; null for missing inputs or zero dispersion. */
export function zScores(values: readonly (number | null)[]): (number | null)[] {
  const xs = present(values);
  if (xs.length < 2) return values.map(() => null);
  const m = mean(xs), sd = standardDeviation(xs, {sample: false})!;
  return values.map(x => x === null || sd === 0 ? null : (x - m) / sd);
}

/** Min–max scaling to [0, 1]; null for missing inputs or when all values are equal. */
export function minMaxScale(values: readonly (number | null)[]): (number | null)[] {
  const xs = present(values);
  if (!xs.length) return values.map(() => null);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  return values.map(x => x === null || hi === lo ? null : (x - lo) / (hi - lo));
}

/**
 * Standard competition ranking ("1224"): ties share the best rank and the next rank is skipped.
 * Missing values are not ranked (null). `desc` ranks the largest value first.
 */
export function rank(values: readonly (number | null)[], direction: 'asc' | 'desc' = 'desc'): (number | null)[] {
  const sorted = values.map((v, i) => [v, i] as const).filter((p): p is readonly [number, number] => p[0] !== null).sort((x, y) => direction === 'desc' ? y[0] - x[0] : x[0] - y[0]);
  const out: (number | null)[] = values.map(() => null);
  sorted.forEach(([v, i], k) => { out[i] = k > 0 && sorted[k - 1]![0] === v ? out[sorted[k - 1]![1]]! : k + 1; });
  return out;
}

// ── Indices ────────────────────────────────────────────────────────────────

export interface IndexComponent { readonly id: string; readonly points: readonly SeriesPoint[]; readonly weight: number }

/**
 * Fixed-weight price index (base-date weights, Laspeyres-style), starting at `base`:
 *     Iₜ = base × Σ wᵢ (Pᵢ,ₜ ÷ Pᵢ,₀) ÷ Σ wᵢ
 * over timestamps where **every** component has a price (strict: a missing component makes the
 * index point unavailable rather than silently re-weighting). Weights must be ≥ 0 and not all 0.
 */
export function weightedIndex(components: readonly IndexComponent[], base = 100): SeriesPoint[] {
  if (!components.length) throw new TransformError('an index needs at least one component');
  if (components.some(c => !(c.weight >= 0) || !Number.isFinite(c.weight))) throw new TransformError('index weights must be finite and non-negative');
  const total = components.reduce((a, c) => a + c.weight, 0);
  if (!(total > 0)) throw new TransformError('index weights must not all be zero');
  const maps = components.map(c => new Map(c.points.filter(([, v]) => v !== null && v > 0) as [number, number][]));
  const times = [...maps[0]!.keys()].filter(t => maps.every(m => m.has(t))).sort((a, b) => a - b);
  if (!times.length) return [];
  const t0 = times[0]!;
  return times.map(t => [t, base * components.reduce((acc, c, i) => acc + c.weight * maps[i]!.get(t)! / maps[i]!.get(t0)!, 0) / total] as const);
}

/** Weights proportional to market capitalization; components without a market cap get weight 0. */
export function marketCapWeights(marketCaps: readonly (number | null)[]): number[] {
  const total = present(marketCaps).filter(x => x > 0).reduce((a, b) => a + b, 0);
  return marketCaps.map(m => m !== null && m > 0 && total > 0 ? m / total : 0);
}

/** Wraps transform output as a typed percentage/ratio/money series. */
export const asSeries = (points: Iterable<SeriesPoint>, valueType: TimeSeries['valueType'], interval: string, unit?: string) => series(points, {valueType, interval, ...(unit ? {unit} : {})});
