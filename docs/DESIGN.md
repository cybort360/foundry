# FOUNDRY design system (v0.10)

The shared system starts in [`web/theme/foundry.css`](../web/theme/foundry.css). `npm run build` bundles it
to `/style.css`, together with the self-hosted fonts under `/assets/`. The Studio adds workspace-specific rules in
[`web/studio/studio.css`](../web/studio/studio.css). Those rules use the same tokens.

## Concept: Signal Terminal

FOUNDRY builds financial applications from data sources, calculations and interface components. The theme prioritizes readable data, clear controls and visible data provenance. Dark working surfaces separate editing tools from neutral application output:

- **Graphite** identifies the shared platform environment. It covers the masthead, the Studio workspace, the interactive homepage and application covers.
- **Neutral paper** carries data and application output. Creators select paper for application output. Platform pages use graphite, including catalogs, dashboards, profiles, collections, account forms, marketplace, explorer and moderation.
- **Copper** marks the next action and nothing else: the primary call to action (*Create application*, *Publish*), focus
  rings, the current selection and the active navigation rule.
- **Amber** marks data that needs a second look: synthetic fixtures, stale data and demonstration modes.

The neutral palette supports sustained reading of tables and charts. Copper identifies actions and selection. Green and red identify positive and negative market values, with text and signs alongside color. Amber identifies synthetic or stale data. The interface has no decorative gradients, glass effects or neon. Charts use a neutral graphite first
series so that the accent is never doing two jobs.

## Homepage and Studio

The selected Signal Terminal direction leads with a working analysis screen. `web/signal-home.ts` mounts the regular application runtime. Scout starts with synthetic pool fixtures and a liquidity slider. Pulse and Compare provide alternative working examples. Opening an example in Studio copies the current control values into the new local project.

`web/theme/signal.css` styles the homepage. `web/theme/platform.css` applies the same direction to the rest of the platform. The chart and ranked table share two columns on wide screens. Tablet and phone layouts stack those regions. Phone charts scroll within their own region to preserve readable labels. The complete template catalog and published archive sit inside expandable sections.

Studio uses a compact project bar, a tool rail, the graph, a contextual inspector and a result drawer. Populated projects start with the library closed. Blank projects show the library. Existing browser panel preferences take precedence. Selecting a node opens the inspector. Results show real runtime rows and graph cards show computed summaries. Validation errors open Problems automatically.

Application output retains each creator's chosen accent and surface in Design, Preview, private previews and published pages. Native select menus inherit the surrounding surface, including open pickers.

## Tokens

| Group | Tokens | Notes |
|---|---|---|
| Palette | `--graphite-*`, `--ivory-*`, `--copper-*`, `--amber-*`, `--moss-*` (up), `--oxide-*` (down), `--slate-*`, `--plum-*` | Raw values. Components never use them directly. |
| Semantic colour | `--bg`, `--surface`, `--surface-2`, `--sunken`, `--text`, `--text-2`, `--rule`, `--rule-strong`, `--accent`, `--accent-strong`, `--good`, `--bad`, `--warn`, `--focus` | Redefined per surface, so the same component works on paper and graphite. |
| Series | `--series-0…3`, `--up`, `--down` | `--series-0` is the creator's accent. The others are re-picked per accent so that four series stay distinct. |
| Type | `--font-display` and `--font-ui` (Schibsted Grotesk), `--font-mono` (IBM Plex Mono); `--t-xs…--t-4xl` | Sans-serif headings and controls establish a consistent software interface. Mono supports numbers, identifiers and hashes. |
| Space | `--s-1…--s-10`, `--gutter`, `--page` (1320px) | 4px base. |
| Borders | `--hair`, `--r-1` (3px), `--r-2` (5px), `--r-3` (8px) | Fine borders. The radius grows with the size of the object. |
| Elevation | `--e-0…--e-3` | Used only for floating things: dialogs, toasts, the device proof. |
| Motion | `--dur-1/2/3`, `--ease` | Motion answers an action. `prefers-reduced-motion` turns it off. |
| Ports | `--k-*` | One colour per graph port type (table, series, number, …), shared by the canvas and the library. |

## Surfaces and themes

- `.surface-paper` or `[data-surface=paper]` and `.surface-graphite` or `[data-surface=graphite]` switch every semantic token.
- Application themes are `[data-theme=amber|violet|mint|blue]` and set only the accent and the series derived from it.
- Creators choose both in the Studio inspector under *Accent* and *Layout › Surface*. They are stored in the app spec as
  `theme` and `layout.surface`. `layout.surface` is optional, so existing specifications keep their hashes.
  `applyAppearance()` in `web/ui.ts` applies them in the Studio preview, the player and public application pages.
- Dark accent overrides apply to the application's own surface. A paper preview inside the graphite Studio retains
  the same colors as its standalone preview and published version.
- Studio control, field and version-list overrides stay inside `.ws`. Loading the editor stylesheet does not change
  the typography or spacing of account, catalog, creator or application pages. React Flow controls use shared tokens.
- Application covers read palette and font tokens, with fallbacks for standalone SVG rendering.
- The shared logo is `public/brand/foundry-mark.svg`: a modular F and copper output block. The header, footer and
  browser icon use the same SVG source.
- Select controls and their options inherit the current surface. Supporting browsers use `appearance: base-select`
  for themed top-layer menus, selected rows and checkmarks. Other browsers retain native controls with matching
  light/dark color schemes. Native labels, keyboard navigation, disabled options and form behavior stay intact.

## States

The stylesheet defines these states, and every page uses them:

- `.loading`: a quiet shimmer.
- `.empty`: an instruction to act, not an apology.
- `.notice.error` with a retry button where a retry makes sense.
- `.notice.demo`, `.notice.stale`, `.notice.good`, `.notice.warn`.
- `.tag.live`, `.tag.demo`, `.tag.bad` for source freshness.
- `.checks` for the publish checklist.

Graph validation errors appear in two places: on the node itself (a red category rule plus the message) and in the
Problems panel, which lists the path of each problem.

## Responsive behaviour and accessibility

- **Breakpoints** are 1080, 860 and 600px. On phones the masthead navigation scrolls sideways, with a faded edge to show
  there is more, and statistic rows become label/value rows.
- **The Studio** is desktop-first. Below 900px a notice says that panels stack and that dragging on the canvas is
  limited. Editing, preview and publishing keep working. The Library, Tools and Inspector panels can be hidden, and the
  choice is remembered. The graph stays fitted to its canvas until the person pans or zooms.
- **Focus** is a 2px copper outline on `:focus-visible`. Segmented controls use `aria-pressed`. Studio toolbar selects
  keep their labels for screen readers (`.sr-only`).
- **Forced-colours mode and print** are supported.

`e2e/visual-review.spec.ts` checks every surface at 1440, 834 and 390px wide. It drives real flows: sign in, publish
two versions, remix, and compare versions. For each surface it saves full-page screenshots to `test-results/screens/`,
fails on horizontal overflow, and at desktop width runs a dependency-free accessibility scan: unlabelled controls,
unnamed buttons and links, and WCAG AA text contrast computed from the actual rendered colours.
`e2e/a11y-scan.spec.ts` checks that the scan itself catches planted problems.
`e2e/theme-consistency.spec.ts` compares Studio Design, Studio Preview and saved previews across all four accents and
both surfaces, then compares a published version with Studio. The visual review also covers profiles, collections,
moderation, the Studio launcher and private previews at all three viewport sizes.
`e2e/dropdown-brand.spec.ts` checks logo delivery and dropdown theme inheritance across the catalog, graph, Studio
controls and application previews in Chromium, Firefox and WebKit.

## Platform-wide consistency

The static HTML shell starts with graphite classes on both html and body, so the initial render and native form controls share the final surface. The browser entry sets a route identifier on body for route-specific behavior without duplicating theme definitions.

All platform pages share the Signal Terminal palette, font families, panel borders, copper primary actions, selected filters, catalog cards and section spacing. Dataset navigation and catalog filters use the same selected-state treatment. Account and dashboard forms, dialogs, notices, table headers, footer links and dropdown pickers inherit semantic tokens.

Application previews sit inside a bordered stage. The surrounding page follows the platform theme. Inside the stage, each specification retains its selected surface and accent. Published specifications and hashes are unchanged. Platform theme rules do not rewrite application configuration.

Dashboard and application activity counts group each label with its value. Project lists inside dashboard panels use separators rather than nested borders.

Verification captures all 16 route types at 1440, 834 and 390 pixels. Each capture checks the shared body background, dark color scheme, font family, horizontal overflow and readable financial values. Existing accessibility, theme parity, dropdown and creator workflow checks cover interactions.

## Interface icons

Interface icons use `@hugeicons/core-free-icons` through `src/core/icons.ts`. React views consume the same map through `web/studio/icon.tsx`. CSS disclosure markers, select arrows, selected-option checks and search clear controls use Hugeicons data URLs. Table sorting and dashboard favourites use the shared SVG helper rather than Unicode symbols. Accessible names stay on the surrounding controls and table headers.

The Foundry brand mark, application structure previews, graph connectors and data charts retain their own vector rendering. These represent identity or application data rather than interface icons.

## Simpler starting flow

Studio leads with three goals: screen Solana pools, track market momentum and compare two assets. Scout is the recommended first app. The complete 12-template catalog sits behind Browse all templates. Empty local project sections are omitted. Existing projects, blank creation, import and all advanced editors stay available.

Starter links create a local project from the same compact example specifications used on the homepage. New starter projects and copied homepage examples open in Preview with the ordinary runtime and synthetic mode visible. Viewer input values carry into the new project. Design changes appearance and layout, while Logic changes calculations and data bindings. Preview hides the technical results drawer by default. The rail still opens tools on demand.

Compact starter root components declare a one-column span inside their two-column layout. Explicit layout spans now override automatic full-width container rules. Wide screens show the plot beside its controls and results. Small screens stack the regions using the existing responsive rules.

Primary navigation focuses on Discover, Apps and Studio. Explorer joins Marketplace and Solana in More. On phones, the Apps filter rail becomes a native disclosure above results. Active-filter counts stay synchronized when filters change. Desktop filters stay open, including after a viewport change.

## Selection treatment

Selected lists, dataset navigation, component trees, versions and recomputed rows use text or background changes. Vertical accent stripes and inset left-edge shadows are omitted. Keyboard focus outlines and validation borders remain visible.

## Wallet selection

Sign-in and wallet linking offer a chooser when multiple compatible providers are detected. A single detected provider connects directly. Wallet Standard registration and removal update the chooser, and distinct legacy providers remain visible alongside standard wallets. Duplicate legacy entries for a registered wallet are omitted.

The selected provider is remembered per tab across page navigation. Later signing and transaction actions use this choice. An unavailable remembered provider produces an explicit error rather than switching wallets. Closing the chooser contacts no provider. No-wallet states explain extension and wallet-browser options. The chooser uses native dialog focus handling, keyboard cancellation, shared surface tokens and Hugeicons controls.

Wallet tests use simulated Backpack, Phantom and Solflare providers backed by real test keys. Coverage includes signing-method fallback, rejection, cancellation, late registration, removal, mixed standard/legacy providers and retained selection. Existing signed-challenge, linking, publishing, attestation and simulated devnet-transfer checks still apply.

### Disconnect and switch

The wallet-options dropdown beside the account name exposes Switch wallet and Disconnect. Disconnect first ends the server session, then clears the remembered provider and calls optional wallet cleanup. A failed sign-out request preserves the current session and selection. The account page's Sign out action uses the same path.

Switch wallet always opens the chooser. The new wallet signs a fresh challenge before the account changes. Cancellation or failure restores the previous provider selection. After success, the former provider receives optional disconnect cleanup and the page reloads with the new authenticated account. Local Studio work follows its existing beforeunload autosave path. Wallet cleanup does not revoke extension permissions or transfer funds.

## Landing and examples

`/foundry` introduces the product. `web/landing.ts` presents a short value proposition, Start building and Try an example actions, a small working pool screen, the build workflow, three use cases and data-context guidance. `web/theme/landing.css` uses the existing Signal Terminal palette, fonts, icons and controls. No account is required to use the preview or enter Studio.

The hero runs a compact Scout specification through the regular compiler and synthetic runtime. The threshold filters actual fixture rows. Demo mode and row limits stay explicit. No sample market values are embedded in the page markup.

`/foundry/examples` retains the complete interactive examples, data methodology, template catalog and publication archive. `?app=pulse`, `?app=scout` and `?app=compare` open the matching example. The primary Examples navigation points here, while the brand mark returns to the landing page. Existing Apps and Studio routes keep their behavior.
