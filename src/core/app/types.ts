// Types shared by the v3 application runtime: port types (compile time) and values (run time).
// Isomorphic and pure: no DOM, no network, no clock.
import type {Dataset, FieldSpec, OhlcvSeries, TimeSeries, NumericScalarType} from '../market/values.ts';

/** What a port carries. Tables carry rows, series carry time-indexed numbers, OHLCV carries candles. */
export type PortKind = 'table' | 'series' | 'ohlcv' | 'number' | 'boolean' | 'text';
export const PORT_KINDS: readonly PortKind[] = ['table', 'series', 'ohlcv', 'number', 'boolean', 'text'];
export const SCALAR_KINDS: readonly PortKind[] = ['number', 'boolean', 'text'];

/** Static type of a port, known before any data is loaded. */
export type TypeInfo =
  | {kind: 'table'; fields: readonly FieldSpec[]}
  | {kind: 'series'; unit: string; valueType: NumericScalarType}
  | {kind: 'ohlcv'; unit: string}
  | {kind: 'number'; unit: string}
  | {kind: 'boolean'}
  | {kind: 'text'};

/** Run-time value of a port. `null` always means unavailable, never zero. */
export type Value =
  | {kind: 'table'; data: Dataset}
  | {kind: 'series'; data: TimeSeries}
  | {kind: 'ohlcv'; data: OhlcvSeries}
  | {kind: 'number'; value: number | null; unit: string}
  | {kind: 'boolean'; value: boolean | null}
  | {kind: 'text'; value: string | null};

export type Scalar = number | string | boolean | null;

/** State variable kinds. Each maps to one scalar type used by expressions and ports. */
export type VarKind = 'number' | 'text' | 'boolean' | 'asset' | 'timeframe' | 'choice';
export const varPortKind = (k: VarKind): PortKind => k === 'number' ? 'number' : k === 'boolean' ? 'boolean' : 'text';

/** A request for provider data. The core never performs it: the host loads it through the gateway. */
export type DataRequest =
  | {kind: 'snapshot'; source: 'coins' | 'pools'}
  | {kind: 'dataset'; dataset: string; params: Record<string, string | number>}
  /** A Market Object definition resolved by the server (POST /api/market/objects/resolve). */
  | {kind: 'object'; definition: Record<string, unknown>};

const sortedJson = (x: unknown): string => Array.isArray(x) ? `[${x.map(sortedJson).join(',')}]` : x && typeof x === 'object' ? `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${sortedJson((x as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(x);
export const requestKey = (r: DataRequest): string => r.kind === 'snapshot' ? `snapshot:${r.source}` : r.kind === 'dataset' ? `dataset:${r.dataset}:${sortedJson(r.params)}` : `object:${sortedJson(r.definition)}`;

/** Where loaded data came from. Shown by the inspector and the data-sources panel. */
export interface Provenance {
  provider: string;
  endpoint: string;
  mode: string;
  retrievedAt: string | null;
  observedAt?: string | null;
  freshness: 'fresh' | 'stale' | 'synthetic' | 'unknown';
  note?: string;
  rows?: number;
  rejected?: number;
  attribution?: {text: string; url: string | null};
  warnings?: string[];
}

/** What the host returns for a DataRequest. */
export interface LoadedData { payload: unknown; provenance: Provenance }

export const describeType = (t: TypeInfo): string => t.kind === 'number' ? `number${t.unit ? ` (${t.unit})` : ''}` : t.kind === 'series' ? `series${t.unit ? ` (${t.unit})` : ''}` : t.kind;

/** Numeric field types (usable in arithmetic, aggregation, charts). */
export const isNumericField = (f: FieldSpec) => f.type === 'money' || f.type === 'percentage' || f.type === 'ratio' || f.type === 'quantity';
export const fieldUnit = (f: FieldSpec) => f.unit;
