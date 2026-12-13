# Test report: v0.10.0 (2026-12-11)

All results below come from runs on 2026-12-11 on one development machine (Apple M3 Pro, macOS, Node
v26.7.0, PostgreSQL 16 at port 55432). Nothing here was run on CI or against a deployed URL. The CI
workflow exists but has never run.

## Summary

| Suite | Command | Result |
|---|---|---|
| Type check | `npx tsc -p tsconfig.json` | clean |
| Unit + integration (JSON store) | `npm test` | **244 passed, 0 failed, 4 skipped** (the 4 need PostgreSQL) |
| Unit + integration (PostgreSQL) | `TEST_DATABASE_URL=… npm test` | **256 passed, 0 failed, 0 skipped** |
| Browser end-to-end | `npx playwright test` (5 projects) | **98 passed, 0 failed, 1 skipped** in 3.4 min |
| Production dependency audit | `npm audit --omit=dev` | 0 vulnerabilities |
| Finance reference fixture | `python3 scripts/finance-reference.py --check` | matches |

### Browser projects

| Project | Device | Specs | Passed |
|---|---|---|---|
| chromium | Desktop Chrome | all 12 | 35 |
| firefox | Desktop Firefox | creator and visitor workflows, regression, runtime, explorer, XSS | 21 |
| webkit | Desktop Safari | same as Firefox | 21 |
| mobile-chrome | Pixel 7 | regression, runtime, responsive | 11 |
| mobile-safari | iPhone 14 | same as mobile-chrome | 10 + 1 skipped |

The skip: the keyboard walk-through on iOS Safari. iOS does not move focus to links with Tab by
default, so the test cannot pass there by design. Keyboard coverage comes from the other four projects.

Defects found by running more browsers, both fixed:
- **Firefox:** the handle field's `pattern` was invalid under the `v` regex flag that browsers now use for `pattern`. Firefox logged an error on every profile form and skipped validation. The hyphen in the character class is now escaped.
- **WebKit:** a same-origin request cancelled by navigation is reported as "access control checks". The console-error fixture now ignores only that exact message for FOUNDRY's own `/api/` URLs.

## What the new tests cover

| Area | Tests |
|---|---|
| Access control | `security.test.ts` builds its matrix from the live route table: 45 routes, anonymous and other-creator callers, private reads, admin-only routes. The owner's data must be unchanged afterwards. |
| XSS | `e2e/xss.spec.ts` stores a markup payload in every writable text field and checks 11 pages in 3 engines for injected elements and inline handlers. |
| Rate-limit bypass | `security.test.ts`: forged `X-Forwarded-For`; `clientIp` unit cases |
| Hostile specs | `security.test.ts`: `__proto__`, 500-node graph, >64 KB body, malformed JSON, unknown node type |
| Transport | HSTS, `Secure` cookie, origin-bound sign-in message, cross-site Origin 403 |
| Financial correctness | `finance-reference.test.ts` compares 20+ values against an **independent** Python reference (`scripts/finance-reference.py`, written from textbook definitions) at 1e-9 relative tolerance: % change, sample volatility, Pearson correlation, max drawdown with dates, relative return, index, coverage, premium, SMA, EMA and summary statistics. Data includes a gap and a null. |
| Incomplete history | `market-service.test.ts`: 12 days returned for a 90-day request produces a warning; a full window does not. |
| Provider failures | `ingestion.test.ts`: 429 backoff, invalid key cooldown, 5xx, timeouts, unavailable endpoints, malformed payloads, stale serving up to 24 h and never beyond. `credits.test.ts`: daily budget exhaustion, next-day reset, ledger kept across restarts, shared between instances, 50 concurrent increments on PostgreSQL. |
| Shared cache under load | `market-service.test.ts`: 50 concurrent visitors through real HTTP produce 1 upstream call, and 20 later refreshes produce 0. `ingestion.test.ts`: a batch arriving mid-fetch joins it, and failures propagate to joined requests. |
| Metrics | 404 without a token, 401 with a wrong one, Prometheus text with the right one; values match the run; no secrets. |
| Static delivery | `static.test.ts`: brotli and gzip decode to the original bytes, `q=0` is respected, ETag gives 304. |
| Attribution | `tests/web/attribution.test.ts`: CoinGecko data shows "Powered by CoinGecko"; Solana-only and synthetic data do not. `explorer.spec.ts`: the attribution renders at ≥ 10 pt. |
| Config | Production refuses the JSON store and a missing `PUBLIC_ORIGIN`. |

## Performance (measured)

### Page loads

Production build (`NODE_ENV=production`, minified), production server, Chromium. Each value is the
median of 5 cold loads. "Ready" means the page's main content is visible: landing h1, discovery
grid, app metrics, or Studio graph nodes. The slow 4G profile is CDP throttling: 1.6 Mbps down and 150 ms latency.

| Profile | Encoding | Page | FCP ms | Ready ms | Transferred |
|---|---|---|---|---|---|
| broadband | br | landing | 80 | 113 | 347 KB |
| broadband | br | discovery | 84 | 110 | 344 KB |
| broadband | br | app | 64 | 93 | 401 KB |
| broadband | br | studio | 64 | 180 | 565 KB |
| slow 4G | br | landing | 1,284 | 2,589 | 347 KB |
| slow 4G | br | discovery | 1,284 | 2,568 | 344 KB |
| slow 4G | br | app | 1,280 | 2,912 | 401 KB |
| slow 4G | br | studio | 1,284 | 3,772 | 565 KB |
| slow 4G | identity | landing | 2,964 | 4,271 | 674 KB |
| slow 4G | identity | discovery | 2,964 | 4,250 | 671 KB |
| slow 4G | identity | app | 2,968 | 4,596 | 728 KB |
| slow 4G | identity | studio | 2,960 | 6,954 | 1,185 KB |

The "identity" rows show the same build without compression, which is how every earlier version was
served. On localhost broadband the two encodings are within noise of each other.

### Optimizations made, each measured

1. **Studio editor loaded on demand.**
   - Before: `main.js` statically imported the chunk containing React and React Flow (692 KB raw, 226 KB gzip, production build), so every page downloaded it.
   - After: it loads with `import()` only on `/studio`. The static import graph of `main.js` is now 13 files, 383 KB raw, 122 KB gzip.
2. **Brotli and gzip compression** for scripts and styles, cached per file. Transfer roughly halved, and first paint on slow 4G went from ~2.96 s to ~1.28 s (table above).
3. **ETag revalidation** for `no-cache` files (the HTML shell, entry modules, CSS). Repeat visits get 304 instead of the full files. Before, they carried no validator and were downloaded again every time.
4. **Fewer upstream calls.** In-flight batch items are now joined (see the shared-cache tests).

### Found but not changed

- Fonts are 206 KB of the 347 KB landing transfer. The Newsreader variable font with its optical-size axis is 130 KB on its own. Subsetting it, or dropping the `opsz` axis, is the largest remaining saving. Left for a typography decision.
- `studio.css` (5 KB) loads on every page.

### Runtime engine (`npm run bench`)

Fixture data, no network.

| Measure | Result |
|---|---|
| 12 templates, compile + first settled pass | median 1.40 ms, p95 5.02 ms; slowest "Index" 4.44 ms |
| Input change → incremental recompute (400 changes) | median 0.01 ms, p95 0.05 ms |
| 5,000-row table (platform row limit): first pass | 6.32 ms |
| 5,000 rows, input change through filter → sort → limit → 2 aggregates (60 changes) | median 2.53 ms, p95 3.24 ms; time budget (500 ms) never exceeded |

### Database

The PostgreSQL suite (256 tests, including the store contract, migrations, immutability triggers and
50 concurrent credit increments) runs in about 3.7 s in total. Per-query latency on a production-sized
dataset was **not** measured: there is no production data yet.

## Not tested

- **Real CoinGecko in automated tests:** the suite uses fakes that reproduce the documented status codes and payloads, so it never spends credits. A manual live check on 2026-12-11 is recorded in SUBMISSION.md: all 19 datasets live on the Analyst plan; on the basic plan the 2 Analyst-only datasets were refused, as designed.
- **Deployment:**
  - Docker image build: the daemon is not running.
  - Fly configuration validation: no login.
  - CI on GitHub: no repository.
  - Any public URL.
- **Automated accessibility audit with axe-core:** installing the package was refused by this environment's permission policy. The built-in scan (`e2e/a11y-scan.spec.ts`) checks names, labels, alt text, headings and duplicate ids, not contrast or ARIA semantics in depth.
- **Load testing** beyond 50 concurrent requests, multi-machine behaviour, and real wallets on real devices.
