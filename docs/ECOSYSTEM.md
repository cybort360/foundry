# Creator ecosystem (v0.7)

FOUNDRY's creation loop: **build** in Studio → **publish** an application → **distribute** it by a
stable link → **discover** it through search and rankings → **remix** it → **improve** it with new
versions → **monetize** it (a labelled devnet demonstration only).

The ecosystem lives in `src/server/services/ecosystem/` (services), `src/server/http/ecosystem-routes.ts`
(HTTP), `web/ecosystem.ts` (pages) and `drizzle/0005_ecosystem.sql` (tables). Both storage drivers
(JSON for development, PostgreSQL for deployment) run the same services through one small repository
interface (`src/server/persistence/repo.ts`, `postgres/repo.ts`), and the workflow tests run against both.

## Accounts

- Creators sign in with a Solana wallet (an off-chain message signature; no transaction).
- Each account gets a **creator profile**:
  - a handle, which gives the profile URL `/foundry/u/HANDLE`
  - a headline and an https-only website
  - a default license, and whether it accepts tips
- Each account also gets a **personal workspace**. Creators can make **team workspaces** and add other accounts by wallet:
  - **editors** may change drafts
  - **viewers** may only read
  - only a project's **owner** may publish, roll back, unpublish or delete it
- **Visitors need no account** to discover, open and run public applications.
- **An account is required to publish or change anything stored.**
  - The v0.2 anonymous publication endpoint now needs `ALLOW_ANONYMOUS_PUBLISH=true`, which is off by default.
- **Account deletion** (`POST /api/me/delete`, confirmed by typing the wallet address):
  - unpublishes every application
  - deletes projects, drafts, reviews, comments, favourites, collections, listings, components and the profile
  - anonymizes usage events and reports
  - ends every session
  - Immutable version and payment records remain, unlinked from the person.
- **Suspended accounts** can read but cannot write. Their applications drop out of discovery.

## Projects, drafts and publishing

| Concept | Where | Notes |
|---|---|---|
| Local project | browser (`localStorage`) | Studio's working copy; private until published |
| Account project | `projects` + its draft | created on first publish (or by remixing); `revision` detects concurrent edits (409) |
| Private preview | `/foundry/preview?project=ID` | runs the working copy, only in that browser |
| Application | `applications` | the published identity: slug, category, tags, visibility, remix policy, license |
| Version | `application_versions` → `publications` | immutable; numbered 1, 2, 3… |

**URLs**
- `/foundry/a/SLUG` is the stable project URL and always shows the latest version.
- `/foundry/a/SLUG/v/N` is an immutable version.
- `/foundry/p/ID` is the underlying publication record.

**Immutability**
- A new version never modifies an earlier one.
- Every version is a new `publications` row; that table has been guarded by a trigger since v0.3.
- Each version row is also guarded by `foundry_application_versions_guard`: no updates (except unlinking a deleted creator) and no deletes.
- A rollback publishes a **new** version with the old content (`rolled_back_from`), so history stays linear.

**Visibility**
- `public` applications are listed in discovery.
- `unlisted` applications open only by link.
- Unpublishing hides the application and **every** version URL, including `/foundry/p/ID` for those versions, from everyone except the owner. Nothing is deleted.
- Republishing restores them.
- Removal by moderation hides them in the same way and blocks republishing until staff restore the application.

**Checks before publishing**
- The same compiler validates the spec on the server (module versions resolved).
- A credential scanner rejects:
  - CoinGecko keys
  - bearer tokens, `sk_`/`pk_` keys and PEM private keys
  - credentials embedded in URLs
  - 64-byte secret-key arrays
  - labelled secrets such as `api_key = …`

**Version comparison** (`GET /api/apps/SLUG/compare?from=1&to=2`) reports changes to:
- nodes
- connections
- calculations (formula keys: `expr`, `where`, `by`…)
- data sources
- interface components
- inputs
- other settings

## Remixing

- A remix is allowed only when the creator chose **Allow remixes** and the license is not `ALL-RIGHTS-RESERVED`.
  - Premium templates also need a (devnet-demo) purchase.
- A remix copies **only the published spec of one version**. It never copies:
  - the creator's later drafts
  - other projects
  - API keys (the server holds those)
  - private Market Objects
  - provider data (applications store configuration, not data)
- Module dependencies are re-resolved and must compile for the remixer. The credential scan runs again.
- The remix records:
  - the source application, version, publication and creator
  - the license at the time of remixing
- Its first published version's `parent` is the source version's publication.
- The details page shows "remix of TITLE vN by CREATOR". The **remix family** shows ancestors and a tree of published public descendants.
- `CC-BY-SA-4.0` sources pass their license on to remixes.

## Discovery

- `/foundry` shows these sections:
  - featured
  - staff selections
  - trending
  - recently published
  - top rated
  - categories with counts
  - creator collections
  - and, when signed in, recently viewed and favourites
- `/foundry/apps` searches title, description, tags and creator. It filters by category, data source and remixability, and sorts by recent, trending, rating, remixes or favourites.

**Recorded usage only.** Nothing is seeded, estimated or fabricated.

- A **view** is recorded when someone opens an application's page.
- A **run** is recorded when they first interact with the running app (change an input, switch a tab, click).
- The creator's own use is not counted.
- The same visitor is counted once per 30 minutes per kind.
- Anonymous visitors are identified by a salted hash that changes daily; no IP address is stored.

**Trending.** The score is Σ weight × 0.5^(age in days / 2) over the last 7 days.
- Weights: view 1, run 3, favourite 4, remix 5.
- Applications with no recorded activity do not appear in trending, rating, remix or favourite rankings.

## Community and moderation

- **Favourites:** one per account per application.
- **Reviews:** one per account per application, rated 1–5 with optional text.
  - Creators cannot review their own applications.
  - A review removed by moderation cannot be re-posted.
- **Comments:** the author, the application's creator and staff can delete them.
- **Collections:** creators curate their own. Staff selections are staff-only. Only public published applications can be added.
- **Reports:** an account is required, with one open report per reporter and target.
  - Targets: applications, comments, reviews or accounts.
  - Reasons: spam, abuse, misleading, copyright, malicious, other.
  - Staff (`ADMIN_WALLETS`) work through the queue at `/foundry/admin`. **Dismiss** closes the report. **Remove** takes down the content or suspends the account.
  - Resolving a report closes every open report on the same target.
- **Rate limits** (per process):
  - `SOCIAL_RATE_PER_MINUTE` for writes
  - `USAGE_RATE_PER_MINUTE` for events
  - the existing publish and auth limits

## Marketplace and payments (devnet demonstration)

Monetization is **off** unless the server sets `MARKETPLACE_MODE`. `devnet` (v0.8) moves real **devnet** SOL with wallet-signed, server-verified transfers; see [SOLANA.md](SOLANA.md#devnet-payments-marketplace_modedevnet). The rest of this section describes `devnet-demo`, which only writes simulated records:

- **Records only:**
  - Purchases and tips are `payment_records` with `network = 'devnet'` and `status = 'simulated'`; database checks enforce both.
  - No wallet is charged, no transaction is built, and no funds move.
  - The UI labels every price and payment as a devnet demonstration.
- **Splits** (proposed; subject to legal and payment-security review):
  - 85% creator / 15% FOUNDRY for purchases
  - 95% / 5% for tips
  - The creator's share is rounded down to a whole minor unit and the platform takes the remainder, so the parts always add up. A database check enforces this.
- **What can be listed:** creator-authored configuration only.
  - published public remixable applications (premium templates)
  - reusable interface components
  - Market Object definitions
  - modules
- **Never sold:** CoinGecko API access or provider data.
- **Append-only:** payment records cannot be changed or deleted (`foundry_payment_records_guard`).

Before real payments, the following still need verifying: payment security (custody, signing, refunds, chargebacks), legal and tax obligations, CoinGecko data licensing for derived products, and marketplace terms.

## HTTP API (summary)

| Area | Routes |
|---|---|
| Vocabulary | `GET /api/ecosystem/vocabulary` |
| Profile/account | `GET/PATCH /api/me/profile`, `POST /api/me/delete`, `GET /api/u/:handle` |
| Workspaces | `GET/POST /api/workspaces`, `GET/POST /api/workspaces/:id/members`, `DELETE /api/workspaces/:id/members/:user` |
| Projects | `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`, `POST /api/projects/:id/draft`, `POST /api/projects/:id/publish` |
| Applications | `GET /api/apps`, `GET /api/discover`, `GET /api/apps/:slug`, `GET /api/apps/:slug/versions/:n`, `GET /api/apps/:slug/compare`, `GET /api/apps/:slug/family`, `PATCH /api/apps/:slug`, `POST /api/apps/:slug/{rollback,unpublish,republish,remix}` |
| Community | `POST/DELETE /api/apps/:slug/favourite`, `GET/POST/DELETE /api/apps/:slug/reviews`, `GET/POST /api/apps/:slug/comments`, `DELETE /api/comments/:id`, `POST /api/apps/:slug/events`, collections under `/api/collections` |
| Components | `GET/POST /api/components`, `GET/DELETE /api/components/:id` |
| Marketplace | `GET/POST /api/marketplace/listings`, `POST /api/marketplace/listings/:id/{status,purchase}`, `POST /api/apps/:slug/tip`, `GET /api/me/payments` |
| Moderation | `POST /api/reports`, `GET /api/admin/reports`, `POST /api/admin/reports/:id/resolve`, `POST /api/admin/apps/:slug/{remove,restore,feature}`, `POST /api/admin/users/:id/suspend` |
| Dashboard | `GET /api/dashboard` |

Authorization is checked in the services, not the routes:
- **Projects:** people outside the workspace get 404, so a project's existence is not revealed; viewers get 403 on writes.
- **Applications:** non-owners get 404 on owner-only actions.

## Tests

- `tests/server/ecosystem.test.ts` runs one end-to-end workflow over real HTTP with five wallet-signed accounts, on the JSON store and on PostgreSQL. It covers:
  - ownership and unauthorized access
  - draft conflicts
  - immutable versions and comparison
  - rollback and unpublishing (including the `/api/publications/:id` record)
  - unlisted visibility
  - remix attribution, lineage and family trees
  - remix permissions and the credential scan
  - recorded usage and its deduplication
  - rankings, reviews, comments and favourites
  - reports and moderation
  - collections and staff selections
  - premium templates, splits and tips
  - the dashboard and team workspaces
  - account deletion and suspension
  - the database triggers and checks
- `tests/app/ecosystem-core.test.ts` covers splits, trending decay, credential scanning, version comparison, capabilities and slugs.
- `e2e/creator-ecosystem.spec.ts` runs the loop in Chromium with four browser contexts (two creators, an anonymous visitor and staff).
