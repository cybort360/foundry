/** Shared domain types. Pure data: safe to import from the browser, the server and tests. */

/** Market universes FOUNDRY can load. Each one maps to one provider adapter. */
export type SourceId = 'coins' | 'pools';
export const SOURCE_IDS: readonly SourceId[] = ['coins', 'pools'];
export const isSourceId = (x: unknown): x is SourceId => typeof x === 'string' && (SOURCE_IDS as readonly string[]).includes(x);

export type DataMode = 'demo' | 'live';
export type Scenario = 'normal' | 'storm' | 'quiet';
export const SCENARIOS: readonly Scenario[] = ['normal', 'storm', 'quiet'];

/** Numeric market fields. `null` always means "unavailable", never zero. */
export type MetricId = 'change' | 'range' | 'volume' | 'liquidity' | 'price' | 'marketCap';
export type Unit = '%' | 'USD' | '';

/** A cell value. Derived fields may be numbers, booleans or text. */
export type Cell = string | number | boolean | null;

/**
 * A normalized market observation (wire format of `/api/market`, unchanged since v0.2).
 * Derived fields added by transforms are stored alongside the base metrics.
 */
export interface MarketRow {
  id: string;
  name: string;
  price: number | null;
  change: number | null;
  volume: number | null;
  marketCap: number | null;
  range: number | null;
  liquidity: number | null;
  updatedAt?: string | null;
  network?: string;
  [field: string]: Cell | undefined;
}

export interface Snapshot {
  source: SourceId;
  mode: DataMode;
  scenario?: Scenario;
  /** Retrieval time for live data; null for synthetic fixtures. */
  asOf: string | null;
  provider: string;
  rows: MarketRow[];
  cached?: boolean;
  /** Milliseconds since retrieval when served from cache. */
  ageMs?: number;
  /** Rows dropped by provider payload validation. */
  rejectedRows?: number;
}
