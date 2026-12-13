// Financial calculations, checked against values computed by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../src/core/market/transforms.ts';
import {series, finite, type SeriesPoint} from '../../src/core/market/values.ts';

const DAY = 86_400_000;
const daily = (values: (number | null)[], start = 0): SeriesPoint[] => values.map((v, i) => [start + i * DAY, v] as const);
const close = (a: number | null, b: number, eps = 1e-9) => { assert.ok(a !== null && Math.abs(a - b) < eps, `${a} ≉ ${b}`); };

test('percentage change, ratios and missing values', () => {
  assert.equal(T.percentChange(100, 110), 10);
  assert.equal(T.percentChange(-50, -25), 50, 'relative to |from|');
  assert.equal(T.percentChange(0, 5), null, 'undefined from zero');
  assert.equal(T.percentChange(null, 5), null);
  assert.equal(T.liquidityRatio(3_000_000, 1_000_000), 3);
  assert.equal(T.liquidityRatio(3, 0), null, 'non-positive denominator');
  assert.equal(T.volumeToMarketCap(null, 10), null);
  close(T.volumeToMarketCap(5e9, 1e11), 0.05);
  assert.equal(finite(NaN), null);
  assert.equal(finite(Infinity), null);
});

test('aggregation skips missing values; weighted mean ignores incomplete pairs', () => {
  const xs = [4, null, 1, 3, 2];
  assert.equal(T.aggregate(xs, 'count'), 4);
  assert.equal(T.aggregate(xs, 'sum'), 10);
  assert.equal(T.aggregate(xs, 'mean'), 2.5);
  assert.equal(T.aggregate(xs, 'median'), 2.5, 'even count averages the middle pair');
  assert.equal(T.aggregate([5, 1, 3], 'median'), 3);
  assert.equal(T.aggregate([null, null], 'mean'), null);
  assert.equal(T.aggregate([], 'count'), 0);
  assert.equal(T.weightedMean([10, 20, null], [1, 3, 5]), 17.5);
  assert.equal(T.weightedMean([10], [0]), null);
  assert.throws(() => T.weightedMean([1, 2], [1]), /same length/);
});

test('standard deviation: sample (n−1) by default, population on request', () => {
  const xs = [2, 4, 4, 4, 5, 5, 7, 9];
  assert.equal(T.standardDeviation(xs, {sample: false}), 2);
  close(T.standardDeviation(xs), Math.sqrt(32 / 7));
  assert.equal(T.standardDeviation([5]), null, 'one value has no sample dispersion');
});

test('returns: log and simple, broken by missing or non-positive prices', () => {
  const pts = daily([100, 110, null, 121, 0, 50]);
  const simple = T.returns(pts, 'simple');
  assert.deepEqual(simple.map(([t]) => t / DAY), [1], 'only 100→110 has two consecutive valid prices');
  close(simple[0]![1], 0.1);
  close(T.returns(daily([100, 110]))[0]![1], Math.log(1.1));
  close(T.seriesPercentChange(daily([100, null, 125])), 25);
});

test('moving averages: SMA needs a full window; EMA seeds with the SMA', () => {
  assert.deepEqual(T.movingAverage(daily([1, 2, 3, 4, null, 6]), 3).map(([, v]) => v), [null, null, 2, 3, null, null]);
  assert.deepEqual(T.exponentialMovingAverage(daily([1, 2, 3, 4, 5]), 3).map(([, v]) => v), [null, null, 2, 3, 4], 'α = 0.5: 0.5·4 + 0.5·2 = 3');
  assert.throws(() => T.movingAverage(daily([1, 2]), 5), /exceeds/);
  assert.throws(() => T.movingAverage(daily([1, 2]), 0), /positive integer/);
});

test('realized volatility = sample stdev of log returns × √(periods/year) × 100', () => {
  // Alternating ±1 % log returns: mean 0, sample sd = 0.01 · √(n/(n−1)).
  const prices = [100];
  for (let i = 0; i < 20; i++) prices.push(prices.at(-1)! * Math.exp(i % 2 ? -0.01 : 0.01));
  const r = T.realizedVolatility(daily(prices));
  assert.equal(r.observations, 20);
  close(r.periodsPerYear, 365);
  close(r.value, 0.01 * Math.sqrt(20 / 19) * Math.sqrt(365) * 100, 1e-9);
  // Hourly spacing annualizes with 8760 periods.
  const hourly = prices.map((p, i) => [i * 3_600_000, p] as const);
  close(T.realizedVolatility(hourly).periodsPerYear, 8760);
  assert.equal(T.realizedVolatility(daily(prices.slice(0, 5))).value, null, 'fewer than 10 returns');
  const gappy = daily(prices).filter((_, i) => i !== 7 && i !== 8);
  assert.throws(() => T.realizedVolatility(gappy), /regularly spaced/);
});

test('correlation uses log returns on shared timestamps; levels on request', () => {
  const a = [100], b = [50], c = [80];
  for (let i = 0; i < 15; i++) { const r = Math.sin(i) / 50; a.push(a.at(-1)! * Math.exp(r)); b.push(b.at(-1)! * Math.exp(2 * r)); c.push(c.at(-1)! * Math.exp(-r)); }
  close(T.correlation(daily(a), daily(b)).value, 1, 1e-12);
  close(T.correlation(daily(a), daily(c)).value, -1, 1e-12);
  assert.equal(T.correlation(daily(a), daily(b)).pairs, 15);
  assert.equal(T.correlation(daily(a.slice(0, 5)), daily(b.slice(0, 5))).value, null, 'too few pairs');
  assert.equal(T.correlation(daily(Array(15).fill(1)), daily(b), {on: 'levels'}).value, null, 'zero variance');
  // Shifted timestamps share nothing: no pairs, no correlation.
  assert.equal(T.correlation(daily(a), daily(b, DAY / 2)).pairs, 0);
});

test('drawdown and maximum drawdown', () => {
  const pts = daily([100, 120, 90, 130, null, 65]);
  assert.deepEqual(T.drawdownSeries(pts).map(([, v]) => v), [0, 0, -25, 0, null, -50]);
  assert.deepEqual(T.maxDrawdown(pts), {value: -50, peakAt: 3 * DAY, troughAt: 5 * DAY});
  assert.equal(T.maxDrawdown(daily([1, 2, 3])).value, 0, 'monotonic rise: no drawdown');
  assert.equal(T.maxDrawdown(daily([5])).value, null);
});

test('relative performance against a benchmark', () => {
  const rel = T.relativePerformance(daily([100, 110, 121]), daily([100, 110, 110]));
  close(rel[0]![1], 0); close(rel[1]![1], 0); close(rel[2]![1], 10);
  assert.deepEqual(T.relativePerformance(daily([1]), daily([1], DAY / 3)), []);
});

test('normalization and ranking', () => {
  assert.deepEqual(T.rebase(daily([null, 50, 75])).map(([, v]) => v), [null, 100, 150]);
  assert.deepEqual(T.zScores([1, 2, 3, null]).map(x => x === null ? null : +x.toFixed(6)), [-1.224745, 0, 1.224745, null]);
  assert.deepEqual(T.minMaxScale([10, 20, null, 15]), [0, 1, null, 0.5]);
  assert.deepEqual(T.minMaxScale([3, 3]), [null, null]);
  assert.deepEqual(T.rank([5, 3, 5, null, 1]), [1, 3, 1, null, 4], 'competition ranking 1-1-3-4');
  assert.deepEqual(T.rank([5, 3, 5, null, 1], 'asc'), [3, 2, 3, null, 1]);
});

test('weighted index: fixed base-date weights, strict on missing components', () => {
  const a = daily([100, 200, 300]), b = daily([50, 50, null]);
  const idx = T.weightedIndex([{id: 'a', points: a, weight: 1}, {id: 'b', points: b, weight: 1}]);
  assert.deepEqual(idx, [[0, 100], [DAY, 150]], 'day 2 omitted: component b missing');
  const capW = T.marketCapWeights([300, 100, null]);
  assert.deepEqual(capW, [0.75, 0.25, 0]);
  close(T.weightedIndex([{id: 'a', points: a, weight: 0.75}, {id: 'b', points: daily([50, 100, 25]), weight: 0.25}])[2]![1], 100 * (0.75 * 3 + 0.25 * 0.5));
  assert.throws(() => T.weightedIndex([]), /at least one/);
  assert.throws(() => T.weightedIndex([{id: 'a', points: a, weight: -1}]), /non-negative/);
  assert.throws(() => T.weightedIndex([{id: 'a', points: a, weight: 0}]), /not all be zero/);
});

test('typed series are sorted, de-duplicated and carry units', () => {
  const s = series([[3, 1], [1, NaN], [2, 5], [2, 6]], {valueType: 'percentage', interval: 'daily'});
  assert.deepEqual(s.points, [[1, null], [2, 6], [3, 1]]);
  assert.equal(s.unit, '%');
  assert.equal(series([], {valueType: 'money', interval: 'daily'}).unit, 'USD');
});
