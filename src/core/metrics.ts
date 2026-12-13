import type {MetricId, Unit} from './types.ts';

export interface MetricInfo { label: string; unit: Unit; min: number; max: number }

/** Base metric registry (order and values are part of the v0.2 contract). */
export const metrics: Record<MetricId, MetricInfo> = {
  change: {label: '24h price change', unit: '%', min: -20, max: 20},
  range: {label: '24h high-low range proxy', unit: '%', min: 0, max: 25},
  volume: {label: '24h volume', unit: 'USD', min: 0, max: 1e9},
  liquidity: {label: 'Pool liquidity', unit: 'USD', min: 0, max: 1e6},
  price: {label: 'Price', unit: 'USD', min: 0, max: 200},
  marketCap: {label: 'Market capitalization', unit: 'USD', min: 0, max: 1e10},
};

export const METRIC_IDS = Object.keys(metrics) as MetricId[];
export const isMetricId = (x: unknown): x is MetricId => typeof x === 'string' && Object.hasOwn(metrics, x);

/** Text fields every row carries; usable in expressions but not in aggregations. */
export const TEXT_FIELDS = ['id', 'name'] as const;
