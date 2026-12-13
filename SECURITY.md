# Security

FOUNDRY v0.10.0. This is the security model, what was audited for this release, what was fixed, and
what is still open. Every "tested" claim names the test that shows it. Results: [TEST_REPORT.md](TEST_REPORT.md).

## Reporting a vulnerability

Do not open a public issue. Write to the operator's security contact. Before a public launch, add a
`/.well-known/security.txt` naming that contact. It does not exist yet.

## Model

- **No creator code runs.** An application is a declarative spec: a typed graph of allowlisted node
  types, UI components and a small expression language (no property access, calls or loops).
  - Unknown node types are rejected. Specs cannot contain JavaScript, HTML, shell commands or URLs to fetch.
  - Data requests name a catalog dataset id. The server builds the provider URL, so creators never supply one.
- **One outbound path.** The server talks only to the configured CoinGecko base URL and the configured
  Solana RPC. The RPC client accepts only read methods. There is no generic proxy (`/api/market` has no URL parameter).
- **Secrets stay on the server.** The CoinGecko key is never sent to browsers, published apps or logs:
  - the logger redacts it, with a test in `config-auth.test.ts`;
  - it never appears in metrics (`market-service.test.ts`).
- **Accounts** are Solana wallets (Sign-In With Solana):
  - Challenges are single-use, expire after 5 minutes, and are bound to `PUBLIC_ORIGIN`.
  - Sessions are HttpOnly SameSite=Lax cookies, `Secure` when the origin is https.
- **Payments** are devnet only. `MARKETPLACE_MODE=mainnet` is refused at startup. Payment records are append-only at the database level.

## Controls

| Attack class | Control | Evidence |
|---|---|---|
| XSS (stored and reflected) | Every rendered string is escaped. Markdown is escaped first and allows only `https:` links. CSP is `script-src 'self'`, with no inline scripts and `object-src 'none'`. | `e2e/xss.spec.ts` stores markup in every writable field (spec text, profile, notes, tags, collections, comments, reviews) and visits 11 pages in Chromium, Firefox and WebKit. It finds zero injected elements and zero inline handlers. |
| Injection (SQL) | Drizzle query builder and parameterized `pg` queries only. No string-built SQL from input. | Code review. `store.test.ts` contract runs on Postgres. |
| Broken access control | Owner checks on every mutating route. Private projects, drafts and collections are owner-only. Admin routes check `ADMIN_WALLETS`. | `tests/server/security.test.ts` builds its matrix from the router's own route list. It covers 45 routes for anonymous and other-creator callers, then checks that the owner's data is unchanged. |
| CSRF | Non-GET API requests must carry a same-origin `Origin`. Cookies are SameSite=Lax. | `security.test.ts`: a cross-site Origin gets 403. |
| Clickjacking / embeds | `frame-ancestors 'none'` and `X-Frame-Options: DENY`. FOUNDRY does not support embedding, so no embed can expose the provider API or restricted datasets. | Header assertions in `security.test.ts`. |
| SSRF | No user-supplied URLs are fetched. Coin ids are validated (`^[a-z0-9][a-z0-9-]{0,99}$`) and encoded. | `market-service.test.ts`, `ingestion.test.ts` |
| Signature replay | SIWS challenges are single-use. Payment and attestation signatures are recorded and rejected on reuse. | `api.test.ts` (replay and forgery), `solana.test.ts` (expiry, payment and attestation reuse) |
| Request flooding | Per-IP limits (auth, publish, market, social, usage). Client IP comes from the socket, or behind a trusted proxy from `CLIENT_IP_HEADER` or the rightmost `X-Forwarded-For` hop. | `security.test.ts`: a forged `X-Forwarded-For` cannot reset the sign-in limit. |
| Resource exhaustion | 64 KB request bodies, 15 s header and 30 s request timeouts. Spec limits: 80 nodes, 120 components, depth 24, 5,000 rows, 500 ms evaluation budget; expressions ≤ 500 characters, depth 32, 200 nodes. Lists are capped before parsing their items. | `security.test.ts` (a 500-node graph is refused with a named limit; >64 KB gets 413), `session.test.ts` (time budget) |
| Unsafe specs / prototype pollution | Schema validation (zod) on every stored or published spec. `__proto__` keys are ignored. | `security.test.ts` |
| Malicious dependency graphs | Cycle detection, depth limit, module version pinning, and nested-module expansion limits. | `compile.test.ts`, `modules.test.ts`, `graph.test.ts` |
| Unauthorized data access | Public apps run against the public catalog only. They cannot reach secrets, other creators' private projects or the wallet of anyone but the signed-in viewer (and only with the declared permission). | `security.test.ts` private-read checks, `ecosystem.test.ts` |
| Provider spend abuse | Shared cache, in-flight de-duplication (including items in an in-flight batch), per-minute ceiling, daily and monthly credit caps shared across instances in PostgreSQL. | `ingestion.test.ts`, `credits.test.ts`, `market-service.test.ts` (50 concurrent visitors → 1 upstream call) |

Transport: HSTS (`max-age=31536000; includeSubDomains`) when `PUBLIC_ORIGIN` is https. The host terminates TLS and redirects HTTP (`force_https` in `fly.toml`).

## Fixed in this release

1. **Spoofable client IP.** Rate limits were keyed on the *first* `X-Forwarded-For` entry, which the client controls. Any caller could bypass every limit. Now: socket peer, or the trusted header or the rightmost hop.
2. **No HSTS.** Added for https origins.
3. **Uncapped list parsing.** Graph, component and input arrays were parsed item by item before the count check. Now capped first (`cappedList`, v3 specs).
4. **Credit budget reset on restart.** The CoinGecko credit ledger lived in memory, so a restart or a second instance started from zero. It is now stored in `provider_usage` (migration 0007) with atomic increments.
5. **Duplicate upstream calls under load.** A request arriving while a batch was fetching the same coins called CoinGecko again. Now it joins the in-flight fetch.
6. **Misattribution.** A Solana-only app showed "Powered by CoinGecko API". Attribution now follows the data actually shown.
7. **Production accepted the JSON file store**, which is lost on redeploy. Production now requires PostgreSQL unless `ALLOW_JSON_STORAGE=true` is set explicitly.

## Dependencies

- `npm audit --omit=dev`: **0 vulnerabilities**.
- Four moderate advisories are dev-only: `drizzle-kit` pulls in `@esbuild-kit` and an old `esbuild` (GHSA-67mh-4wv8-2f99, the esbuild dev server). FOUNDRY never runs that dev server, and none of these packages are in the production image (`npm prune --omit=dev`).

## Open items

- **Automated accessibility scanning with axe-core was not added.** Installing `@axe-core/playwright` was refused by this environment's permission policy. A smaller built-in scan (`e2e/a11y-scan.spec.ts`) runs instead.
- **No third-party penetration test** has been done.
- No `security.txt`; no WAF or bot protection beyond per-IP limits.
- Per-IP rate limits are per process. With more than one machine, each machine counts separately. Credit caps are shared through PostgreSQL.
- Wallet sign-in proves control of an address, not identity. Moderation depends on `ADMIN_WALLETS` key hygiene.
