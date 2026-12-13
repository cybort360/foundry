#!/usr/bin/env python3
"""Independent reference for FOUNDRY's financial calculations.

Written from the textbook definitions in plain Python (math and statistics modules only), not ported
from the TypeScript. It prints the expected values that tests/core/finance-reference.test.ts asserts.
Regenerate with: python3 scripts/finance-reference.py > tests/fixtures/finance-reference.json
"""
import json, math, os, statistics, sys

DAY = 86_400_000
T0 = 1767225600000  # 2026-01-01T00:00:00Z
A = [100, 102, 101, 105, 107, 104, 103, 108, 110, 109, 112, 111, 115, 113, 116]
# B: a missing observation (None) on day 5, and no observation at all on day 9.
B = {i: v for i, v in enumerate([50, 50.5, 51, 50.8, 51.5, None, 52, 52.4, 52.1, 'absent', 53, 53.5, 53.2, 54, 54.3]) if v != 'absent'}
ts = lambda i: T0 + i * DAY

def pct(a, b): return (b - a) / abs(a) * 100

# Shared observations: days where both have a value (inner join, nothing interpolated).
common = [i for i in range(15) if B.get(i) is not None]
# Log returns between consecutive shared observations (a gap makes a two-day return in both series).
ra = [math.log(A[j] / A[i]) for i, j in zip(common, common[1:])]
rb = [math.log(B[j] / B[i]) for i, j in zip(common, common[1:])]
def pearson_r(x, y):
    mx, my = sum(x) / len(x), sum(y) / len(y)
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y))
    return sxy / math.sqrt(sum((a - mx) ** 2 for a in x) * sum((b - my) ** 2 for b in y))
pearson = pearson_r(ra, rb)

# Realized volatility of A: sample stdev of daily log returns x sqrt(365) x 100.
rA = [math.log(A[i + 1] / A[i]) for i in range(14)]
vol = statistics.stdev(rA) * math.sqrt(365) * 100

# Maximum drawdown of A from its running peak.
peak, worst, at = -math.inf, 0.0, None
for i, p in enumerate(A):
    if p > peak: peak, peak_i = p, i
    dd = (p / peak - 1) * 100
    if dd < worst: worst, at = dd, (peak_i, i)

# Relative performance A vs B from the first shared day to the last.
f, l = common[0], common[-1]
rel = (A[l] / A[f]) / (B[l] / B[f]) * 100 - 100

# Fixed-weight index (A weight 2, B weight 1), base 100 at the first shared day.
index_last = 100 * (2 * A[l] / A[f] + 1 * B[l] / B[f]) / 3
index_mid = 100 * (2 * A[10] / A[f] + 1 * B[10] / B[f]) / 3

# Premium of A over B on shared days.
prem = [(A[i] / B[i] - 1) * 100 for i in common]

# Moving averages of A.
sma3 = sum(A[-3:]) / 3
alpha = 2 / (5 + 1)
ema = sum(A[:5]) / 5
for p in A[5:]: ema = alpha * p + (1 - alpha) * ema

vals = [4.0, None, 9.0, 1.0, 6.0, None, 2.0]
present = [v for v in vals if v is not None]

result = {
  "inputs": {"t0": T0, "day": DAY, "a": A, "b": [[i, B[i]] for i in sorted(B)]},
  "pctChangeA": pct(A[0], A[-1]), "pctChangeB": pct(50, 54.3),
  "volatilityA": vol, "volatilityReturns": len(rA),
  "correlation": pearson, "correlationPairs": len(ra),
  "maxDrawdown": worst, "maxDrawdownPeakAt": ts(at[0]), "maxDrawdownTroughAt": ts(at[1]),
  "relativeLatest": rel, "indexLast": index_last, "indexDay10": index_mid,
  "coverage": len(common) / 15 * 100, "shared": len(common),
  "premiumLatest": prem[-1], "premiumMean": sum(prem) / len(prem), "premiumMaxAbs": max(abs(x) for x in prem),
  "sma3": sma3, "ema5": ema,
  "stats": {"values": vals, "sum": sum(present), "mean": sum(present) / len(present), "median": statistics.median(present),
            "stdevSample": statistics.stdev(present), "stdevPopulation": statistics.pstdev(present), "count": len(present)},
}

if "--check" in sys.argv:
    # Python versions and platform math libraries differ at the last floating-point
    # digit. Keep integers and structure exact, with a strict tolerance for floats.
    def same(a, b):
        if isinstance(a, dict) and isinstance(b, dict):
            return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
        if isinstance(a, list) and isinstance(b, list):
            return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
        if isinstance(a, (int, float)) and isinstance(b, (int, float)) and (isinstance(a, float) or isinstance(b, float)):
            return math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-12)
        return type(a) is type(b) and a == b
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures", "finance-reference.json")
    with open(path) as fh:
        committed = json.load(fh)
    if not same(committed, json.loads(json.dumps(result))):
        sys.exit("tests/fixtures/finance-reference.json differs from scripts/finance-reference.py: regenerate and review")
    print("finance reference fixture matches")
else:
    print(json.dumps(result, indent=2))
