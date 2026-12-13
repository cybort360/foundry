// FOUNDRY's financial calculations against an independent reference: scripts/finance-reference.py
// computes the expected values from the textbook definitions in plain Python (not a port of this
// code) over a dataset with a missing observation, an absent day and a drawdown. The fixture is
// committed; regenerate it with `python3 scripts/finance-reference.py > tests/fixtures/finance-reference.json`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as T from '../../src/core/market/transforms.ts';
import type {SeriesPoint} from '../../src/core/market/values.ts';

const ref = JSON.parse(readFileSync(new URL('../fixtures/finance-reference.json', import.meta.url), 'utf8'));
const {t0, day} = ref.inputs as {t0: number; day: number};
const A: SeriesPoint[] = (ref.inputs.a as number[]).map((v, i) => [t0 + i * day, v]);
const B: SeriesPoint[] = (ref.inputs.b as [number, number | null][]).map(([i, v]) => [t0 + i * day, v]);
/** Equal to 1e-9 relative (floating-point summation order differs between implementations). */
const close = (actual: number | null | undefined, expected: number, what: string) => {
  assert.ok(actual !== null && actual !== undefined, `${what} is unavailable`);
  assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${what}: ${actual} ≠ ${expected}`);
};

test('percentage change over a series uses the first and last available observations', () => {
  close(T.seriesPercentChange(A), ref.pctChangeA, 'A');
  close(T.seriesPercentChange(B), ref.pctChangeB, 'B (with a missing observation)');
});

test('realized volatility: sample stdev of daily log returns × √365 × 100', () => {
  const v = T.realizedVolatility(A);
  close(v.value, ref.volatilityA, 'volatility');
  assert.equal(v.observations, ref.volatilityReturns);
  assert.equal(v.periodsPerYear, 365);
  // B has an absent day: volatility refuses to annualize an irregular series instead of mis-scaling it.
  assert.throws(() => T.realizedVolatility(B), /regularly spaced/);
});

test('correlation: Pearson on log returns between shared observations, nothing interpolated', () => {
  const c = T.correlation(A, B);
  close(c.value, ref.correlation, 'correlation');
  assert.equal(c.pairs, ref.correlationPairs);
});

test('maximum drawdown from the running peak, with peak and trough dates', () => {
  const d = T.maxDrawdown(A);
  close(d.value, ref.maxDrawdown, 'max drawdown');
  assert.equal(d.peakAt, ref.maxDrawdownPeakAt);
  assert.equal(d.troughAt, ref.maxDrawdownTroughAt);
});

test('relative performance, fixed-weight index, coverage and premium on shared days', () => {
  close(T.relativePerformance(A, B).at(-1)![1], ref.relativeLatest, 'relative performance');
  const idx = T.weightedIndex([{id: 'a', points: A, weight: 2}, {id: 'b', points: B, weight: 1}]);
  close(idx.at(-1)![1], ref.indexLast, 'index, last day');
  close(idx.find(([t]) => t === t0 + 10 * day)![1], ref.indexDay10, 'index, day 10');
  assert.equal(idx.length, ref.shared, 'index points only where every component has a price');
  const pair = T.alignPair(A, B);
  assert.equal(pair.shared, ref.shared);
  close(pair.coverage, ref.coverage, 'coverage');
  const s = T.spread(A, B);
  close(s.latest, ref.premiumLatest, 'premium, latest');
  close(s.mean, ref.premiumMean, 'premium, mean');
  close(s.maxAbs, ref.premiumMaxAbs, 'premium, largest');
});

test('moving averages and descriptive statistics skip missing values instead of zero-filling', () => {
  close(T.movingAverage(A, 3).at(-1)![1], ref.sma3, 'SMA(3)');
  close(T.exponentialMovingAverage(A, 5).at(-1)![1], ref.ema5, 'EMA(5) seeded with the SMA');
  const st = ref.stats as {values: (number | null)[]; sum: number; mean: number; median: number; stdevSample: number; stdevPopulation: number; count: number};
  close(T.aggregate(st.values, 'sum'), st.sum, 'sum');
  close(T.aggregate(st.values, 'mean'), st.mean, 'mean');
  close(T.aggregate(st.values, 'median'), st.median, 'median');
  assert.equal(T.aggregate(st.values, 'count'), st.count);
  close(T.standardDeviation(st.values), st.stdevSample, 'sample stdev');
  close(T.standardDeviation(st.values, {sample: false}), st.stdevPopulation, 'population stdev');
});
