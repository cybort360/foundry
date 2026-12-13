// Explicit value types for Market Objects. Every number carries what it measures, so a percentage
// can never be added to a dollar amount by accident and `null` always means "unavailable".
//
// Conventions (used everywhere in FOUNDRY):
//   - Percentages are expressed in percent points: 5 means 5 %, not 0.05.
//   - Money is a nominal amount in `currency` (FOUNDRY requests USD from providers).
//   - Ratios are unitless (e.g. 24 h volume ÷ liquidity = 3.2 means 3.2× turnover).
//   - Timestamps are ISO-8601 UTC strings; series timestamps are Unix epoch milliseconds.

export type Currency = 'usd';

export interface MoneyValue { readonly type: 'money'; readonly value: number | null; readonly currency: Currency }
export interface PercentageValue { readonly type: 'percentage'; readonly value: number | null }
export interface RatioValue { readonly type: 'ratio'; readonly value: number | null }
/** A count or token amount, e.g. circulating supply (unit "tokens") or holders (unit "holders"). */
export interface QuantityValue { readonly type: 'quantity'; readonly value: number | null; readonly unit: string }
export interface TimestampValue { readonly type: 'timestamp'; readonly value: string | null }
export interface BooleanValue { readonly type: 'boolean'; readonly value: boolean | null }
export interface TextValue { readonly type: 'text'; readonly value: string | null }

export type ScalarValue = MoneyValue | PercentageValue | RatioValue | QuantityValue | TimestampValue | BooleanValue | TextValue;
export type NumericScalarType = 'money' | 'percentage' | 'ratio' | 'quantity';

/** What a Market Object is about. `id` is the provider's identifier (coin id, pool address, …). */
export interface AssetRef {
  readonly kind: 'coin' | 'pool' | 'token' | 'category' | 'rwa' | 'market' | 'account';
  readonly provider: 'coingecko' | 'geckoterminal' | 'fixture' | 'solana';
  readonly id: string;
  readonly network?: string;
  readonly symbol?: string;
  readonly name?: string;
}

export type SeriesPoint = readonly [t: number, v: number | null];

export interface TimeSeries {
  readonly type: 'timeseries';
  readonly valueType: NumericScalarType;
  readonly unit: string;
  /** Nominal spacing between observations as reported/requested, e.g. "5m", "hourly", "daily". */
  readonly interval: string;
  /** Sorted ascending by time, unique timestamps. */
  readonly points: readonly SeriesPoint[];
}

export interface Candle { readonly t: number; readonly open: number | null; readonly high: number | null; readonly low: number | null; readonly close: number | null; readonly volume: number | null }
export interface OhlcvSeries {
  readonly type: 'ohlcv';
  readonly unit: string;
  readonly interval: string;
  /** Whether `t` marks the start or the close of each candle (providers differ). */
  readonly timestampMarks: 'open' | 'close';
  readonly candles: readonly Candle[];
}

export type FieldType = NumericScalarType | 'timestamp' | 'boolean' | 'text';
export interface FieldSpec { readonly name: string; readonly label: string; readonly type: FieldType; readonly unit: string; readonly description: string }
export type DatasetCell = string | number | boolean | null;
export interface Dataset {
  readonly type: 'dataset';
  readonly fields: readonly FieldSpec[];
  readonly rows: readonly Readonly<Record<string, DatasetCell>>[];
}

export type MarketValue = ScalarValue | TimeSeries | OhlcvSeries | Dataset;
export type DataType = MarketValue['type'];

export const unitOf = (t: FieldType, unit?: string): string => t === 'money' ? 'USD' : t === 'percentage' ? '%' : t === 'ratio' ? '×' : unit ?? '';

export const money = (value: number | null): MoneyValue => ({type: 'money', value: finite(value), currency: 'usd'});
export const percentage = (value: number | null): PercentageValue => ({type: 'percentage', value: finite(value)});
export const ratio = (value: number | null): RatioValue => ({type: 'ratio', value: finite(value)});
export const quantity = (value: number | null, unit: string): QuantityValue => ({type: 'quantity', value: finite(value), unit});
export const timestamp = (value: string | number | null): TimestampValue => ({type: 'timestamp', value: value === null ? null : toIso(value)});
export const condition = (value: boolean | null): BooleanValue => ({type: 'boolean', value});

/** Builds a scalar of the given numeric type. */
export function scalar(type: NumericScalarType, value: number | null, unit = ''): ScalarValue {
  return type === 'money' ? money(value) : type === 'percentage' ? percentage(value) : type === 'ratio' ? ratio(value) : quantity(value, unit);
}

/** Non-finite numbers (NaN, ±Infinity) are not observations: they become `null`. */
export function finite(x: number | null | undefined): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

export function toIso(x: string | number): string | null {
  const d = typeof x === 'number' ? new Date(x) : new Date(x);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** Sorts by time, drops duplicate timestamps (last wins) and non-finite timestamps. */
export function series(points: Iterable<readonly [number, number | null]>, meta: {valueType: NumericScalarType; unit?: string; interval: string}): TimeSeries {
  const byTime = new Map<number, number | null>();
  for (const [t, v] of points) if (Number.isFinite(t)) byTime.set(t, finite(v));
  const sorted = [...byTime].sort((a, b) => a[0] - b[0]).map(([t, v]) => Object.freeze([t, v] as const));
  return Object.freeze({type: 'timeseries', valueType: meta.valueType, unit: unitOf(meta.valueType, meta.unit), interval: meta.interval, points: Object.freeze(sorted)});
}
