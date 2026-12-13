# Signal Terminal design QA

Final result: passed

## Source and captures

Selected source: `.impeccable/review/signal-terminal-target.png`, 848 × 1855 pixels. The board contains two framed concept views, without a specified CSS viewport or pixel density.

Rendered routes: `/foundry` and `/foundry/studio?project=…` on the local preview. Captures use deviceScaleFactor 1, desktop 1440 × 1000, phone 390 × 844, plus a homepage capture at 848 pixels wide. Full-page phone captures include below-fold content.

Combined comparison inputs, opened and inspected after the corrections:

- `.impeccable/review/signal-home-comparison.png`
- `.impeccable/review/signal-studio-comparison.png`

Source content frames were cropped from the board. Desktop implementations were scaled to 808 pixels wide alongside the 808-pixel source frames. This comparison assesses hierarchy, region placement and theme. The board has no reliable CSS viewport, so this is not a pixel-accuracy claim. Original captures were also inspected at their native size for table values, graph ports, controls and phone overflow.

## Corrections and subsequent evidence

1. P1: The initial runtime chart spanned both columns and pushed the filter and table below. Scoped grid rules now keep chart and result regions side by side on wide screens. Tablet layouts stack the regions for readable plots. Subsequent desktop and phone captures confirm the change.
2. P1: The new results drawer hid validation diagnostics after an invalid formula. Errors now open Problems automatically. The existing invalid-formula browser test passes through error reporting, publication blocking and recovery.
3. P2: The selected example lost its visual treatment during hover. Explicit copper selection and hover rules now preserve the active state.
4. P2: Small plot labels shrank with the SVG on phones. The plot now scrolls inside a keyboard-focusable region, with larger labels. Exact values also appear in the adjacent ranked table. Whole-page horizontal overflow checks pass.
5. P2: Save version became difficult to reach inside the secondary menu. The project bar now exposes the action directly. Save to account and private preview remain available under Project actions.

## Fidelity review

Typography: shared self-hosted Schibsted Grotesk and IBM Plex Mono. The homepage has a two-line headline and compact data labels. Studio uses the established UI scale for technical fields and typed ports.

Spacing: one analysis stage dominates the homepage. A three-step explanation follows the stage. The Studio separates the project bar, mode toolbar, tool rail, graph, inspector and results drawer. Tablet and phone layouts adapt rather than shrinking the desktop workspace into a static image.

Colors: graphite surfaces, copper selection/actions, amber synthetic-data labels and signed green/red financial values. Creator-selected paper/graphite surfaces and all four accents still match Design, Preview, private previews and publication pages.

Images and icons: original shared Foundry SVG logo and Hugeicons. Charts and graph nodes render from runtime data and editable specification bindings. No rasterized application screenshot substitutes for working controls.

Copy and data: the concept's illustrative seven-day pool values have been replaced by supported 24-hour fields and ordinary synthetic fixtures. No fabricated update timestamp appears. Synthetic mode is explicit. The complete template catalog, publication archive, provider methodology and global navigation remain available.

Product adaptations: the production graph exposes all five real input/source/calculation nodes, typed ports and computed summaries. The inspector retains full binding and configuration controls. Global account/navigation controls and debugger/version/specification tools remain accessible. These add detail beyond the simplified board.

## Verification

- TypeScript check and production build passed.
- Unit suite: 250 passed, 4 skipped, 0 failed. PostgreSQL integration requires its optional database configuration.
- Broad browser pass: 23 Chromium checks passed, including every surface at desktop, tablet and phone sizes, accessibility assertions, editing, publishing, recovery and theme matching.
- Final cross-browser pass: 6 checks passed across Chromium, Firefox, WebKit, mobile Chrome and mobile Safari.
- Final responsive and example workflow pass: 4 checks passed after the tablet adjustment.
- Homepage threshold changes filter runtime rows. Opening Studio preserves the chosen threshold. Changing the filter operation updates results, and Undo restores the previous rows.
- Preview server: HTTP 200 at `http://127.0.0.1:3001/foundry`.

No unresolved P0, P1 or P2 findings from the selected-direction review.


# Platform extension, 12 December 2026

Result: passed visual inspection.

The selected Signal Terminal direction now covers the static HTML shell and all platform routes. Shared graphite tokens, copper primary actions, catalog card borders, selected filter states, section spacing, dataset navigation, account forms, dialogs, tables and footers live in `web/theme/platform.css` and the existing semantic palette. Light and dark creator-selected application surfaces stay inside a consistent preview frame.

Visual review round one inspected the catalog, dashboard, explorer, account and application views. Activity labels needed stronger grouping and dashboard project lists had nested borders. Both issues were corrected in one batch. Round two confirmed the revised screens through desktop and phone contact sheets, alongside native-size screenshots. No further visual changes followed this confirmation.

Evidence:

- `.impeccable/review/platform-desktop-contact.png`
- `.impeccable/review/platform-phone-contact.png`
- `test-results/screens/desktop-*.png`, `tablet-*.png`, `phone-*.png`

The route review covers homepage, Apps, application, remix, dashboard, explorer, marketplace, account, Solana inspector, original player, Studio launcher, private preview, creator page, public profile, collection and moderation. Captures use 1440 × 900, 834 × 1112 and 390 × 844 CSS viewports. Automated assertions verify graphite background, dark color scheme, shared typography, overflow, financial values and accessibility. Studio Logic, Design and Preview receive additional captures.

Build and TypeScript checks passed. The unit suite reports 250 passed, four skipped and zero failures. The initial seven browser checks passed. The final browser pass covers the revised visual set, all creator theme combinations, full creator workflows in Chromium, Firefox and WebKit, and themed dropdowns on desktop and both phone profiles. Published configuration, payment boundaries, data provenance, error recovery and account actions remain intact.

The running preview returned HTTP 200 at `http://127.0.0.1:3001/foundry/apps`.

# Simpler main flow, 12 December 2026

Visual result: passed.

The first-use path now offers three goal-based starters. The complete template catalog stays available behind a disclosure. Starter projects open in Preview, with the graph and design editors available through the existing tabs. Mobile catalog filters collapse above results. Explorer moves into More alongside the other specialist pages.

The first inspection covered desktop and phone starter pages and the initial working preview. The preview plot incorrectly occupied a full row, pushing controls below the first screen. Compact starter components now declare their column spans, and the shared renderer CSS respects explicit spans on layout containers. The confirmation capture shows controls and results beside the chart. Empty project sections are omitted for first-time users.

Evidence:

- `.impeccable/review/simpler-starters-desktop.png`
- `.impeccable/review/simpler-starters-phone.png`
- `.impeccable/review/simpler-preview.png`
- `test-results/screens/phone-apps.png`

The first functional pass completed 16 checks, including starter creation, carried input values, editing, undo, autosave, recovery, publishing, themes and responsive layout. The final broad pass completed 17 checks across Chromium, Firefox, WebKit, mobile Chrome and mobile Safari, including all-page captures, accessibility assertions, creator workflows and dropdown interactions. Advanced controls, provider status, synthetic labels and publishing boundaries remain available.
# Learning pages, 12 December 2026

Added Docs, How it works and FAQ routes with shared navigation, graphite surfaces and copper links. The landing page includes five FAQ entries. The full FAQ includes ten entries. Native details elements support independent toggles, keyboard activation and direct links which open the selected answer.

Inspected desktop and phone captures. The documentation covers Studio modes, local projects, private account drafts, export, data modes, publishing and wallet actions. TypeScript and build checks passed. The guide checks passed in Chromium, Firefox, WebKit, mobile Chrome and mobile Safari, including three viewport widths, overflow, accessibility, anchors and FAQ interactions.

Evidence: `.impeccable/review/guide-docs-1440.png`, `.impeccable/review/guide-docs-390.png`, `.impeccable/review/guide-how-it-works-1440.png` and `.impeccable/review/guide-faq-390.png`.
