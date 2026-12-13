# FOUNDRY design research

Date: 11 December 2026

## Research scope

Audience assumption: market analysts and creators building applications from CoinGecko and Solana data. Scope: the public website, application discovery, first project, Studio, and published application experience. Reference horizon: public material available on the research date, including older documentation whose workflow descriptions remain accessible.

Evidence combines the current local source, generated desktop and phone screenshots, official product documentation, vendor design explanations, and two public community discussions. No FOUNDRY usability interviews, session recordings or conversion analytics were supplied. Proposed benefits require validation. Community posts provide examples of friction, without establishing frequency among FOUNDRY users.

## Executive assessment

Recent changes improved consistency across surfaces, fonts, controls and branding. The composition still follows the original structure. The homepage presents an explanatory graph and a long sequence of similar application cards. Covers describe application structure rather than showing the actual result. Studio places a detailed library and inspector beside a graph whose nodes become small when the full graph fits the available canvas. Frequent and occasional controls share toolbar space. These are structural issues, so another palette or logo adjustment offers limited improvement.

The recommended direction is a market application studio whose first screen demonstrates a working result. Keep recognizable copper actions and graphite editing surfaces. Give the application output more prominence, reveal calculations in context, and distinguish discovery from returning-user work.

## Reference map

| Reference | Observed evidence | Application to FOUNDRY |
|---|---|---|
| [Linear design refresh](https://linear.app/now/behind-the-latest-design-refresh) | Dimmer sidebars, compact tabs and softer separators prioritize the working area. | Reduce editor chrome and make task-specific controls predictable. |
| [n8n UI mapper](https://docs.n8n.io/build/work-with-data/reference-data/use-the-ui-mapper.md) | Fields drag from an input pane into parameters, generating references. | Show actual field names and sample values beside calculation settings. |
| [Tines Storyboard](https://www.tines.com/stories/storyboard/) | Connected actions form workflows, with reusable nested stories. | Present meaningful calculation stages and expose existing reusable modules. |
| [TradingView layouts](https://www.tradingview.com/support/solutions/43000746975-tradingview-layouts-a-quick-guide/) | Workspaces retain symbols, intervals, chart settings and other configuration. | Preserve the analyst's working context and offer named saved views. |
| [Koyfin navigation](https://www.koyfin.com/help/release-notes/customizable-left-navigation/amp/) | Favorites, collapsible sections, reordering and saved organization support repeat use. | Give returning creators a focused workspace with recent and pinned work. |
| [Koyfin dashboards](https://www.koyfin.com/help/mydashboards-myd/) | Templates and movable, resizable widgets support task-specific analysis. | Compose applications around an analytical question with adjustable output emphasis. |
| [Observable showcase dashboards](https://old.observablehq.com/blog/takeaways-from-building-showcase-dashboards) | Six working examples demonstrate different data-app outcomes and visualization approaches. | Showcase Pulse, Scout and Compare through distinct working outputs. |

The Retool app-builder URL failed through the research tool. No conclusions depend on its unavailable page.

## Ranked opportunities

### 1. Demonstrate the finished application in the first viewport

Priority: P1. Confidence: high for the observed presentation issue, unmeasured for conversion impact.

Visitor goal: understand the result and try a relevant task. Current friction: the hero explains graph construction before showing a finished market tool.

Replace the split copy/graph composition with a short introduction and a large interactive application stage. Offer three examples: Pulse for market momentum, Scout for pool screening, and Compare for relative performance. A changed filter updates the table or chart. A compact calculation strip explains the result, with an explicit route into Studio. Use actual runtime outputs and label fixture data. Preserve a static or reduced-motion fallback.

Proposed page order: working demo, three outcome-focused examples, one concise explanation of building and publishing, relevant data-source information, and a closing action. Move the full template catalog and legacy publication records into dedicated discovery views.

### 2. Recompose Studio around the active task

Priority: P1. Confidence: high for screen-space allocation, medium for the proposed defaults.

Builder goal: understand and change one calculation without losing the result. Current friction: the full library, inspector and toolbar compete with the canvas. At 1440 pixels, the default 260-pixel library and 330-pixel inspector consume about 41% of workspace width before canvas content.

Use two clear toolbar levels: project identity and publishing, then mode-specific tools. Keep undo, redo, mode switching and publish easy to reach. Put viewport and scenario controls in Preview, and advanced execution controls in a drawer. Open the library through search or an insertion action. Show the inspector for the selected object. Preserve panel preferences and keyboard access. Target at least 70% canvas width when secondary panels are closed.

Expose existing graph grouping and fit-selection actions. Keep labels readable and provide an overview for large graphs. Group data retrieval, transformations and outputs into named stages. Add actual input and output summaries to selected nodes. Any new output inspection must use runtime records rather than fabricated values.

Two [n8n community discussions](https://community.n8n.io/t/auto-layout-nodes-please-got-created/44603) illustrate graph organization friction, while a [panel visibility question](https://community.n8n.io/t/newbie-how-do-i-shrink-the-code-edit-box-to-see-my-inputs-and-outputs/144526) illustrates difficulty finding input and output panes. The auto-layout thread later records a shipped feature. These are workflow lessons, rather than evidence of a current unresolved n8n defect or a measured FOUNDRY problem.

### 3. Replace schematic catalog repetition with output previews

Priority: P1. Confidence: high for the current repetition, medium for adoption impact.

Creator goal: select a useful starting point. Show a real saved preview for each flagship, with its purpose and one primary action. Put graph structure in an inspectable secondary view. Categorize templates by goals such as screening pools, comparing performance and tracking exposure. Show three recommended examples before the larger library. Use consistent image crops and disclose data mode. Avoid manufactured popularity, testimonials or financial performance.

### 4. Separate public discovery from personal work

Priority: P2. Confidence: medium. Validate with returning creators.

Keep a concise public navigation. Give signed-in users a workspace containing recent projects, saved applications, templates and data sources. Keep settings and administration secondary. Preserve deep links and browsing without an account. Consolidate overlapping discovery and marketplace entry points through clear labels. Never hide a needed destination solely to reduce the visible link count.

### 5. Give financial outputs a deliberate hierarchy

Priority: P2. Confidence: medium. Validate per application.

Reader goal: answer one market question. Start with a dominant chart or ranked table, then supporting metrics and controls. Reduce repeated nested panel borders. Give charts useful crosshairs, comparison legends, explicit units and date windows where supported. Make missing, stale and synthetic values legible beside the affected content. Keep methodology available without making every viewer read the execution model.

### 6. Make interaction express cause and effect

Priority: P2. Confidence: medium, performance-sensitive.

When a value changes, briefly identify the affected calculation and resulting output. Keep focus stable. Use connected selection between a chart component and its graph node. Expose save, data and publish status with clear language. Respect reduced motion and avoid ornamental particle effects, repeated entrances or fake activity tickers.

## Delivery order

First design pass: homepage demo, one flagship application, and Studio as one coordinated system. Produce three image-based directions using current screenshots, product facts and the existing brand assets. Select a direction before implementation.

First implementation increment: the chosen homepage plus Scout, then the Studio path used to remix Scout. Reuse the current runtime, source attribution, immutable publications, validation and recovery behavior. Expand to the catalog, Explorer, profiles and account surfaces only after the first path demonstrates the chosen design.

Later work: saved analytical views, advanced chart interactions, personalized navigation and richer execution inspection. Separate visual improvements from new backend or product features during estimation.

## Acceptance and research plan

- Ask first-time participants to explain FOUNDRY's purpose after viewing the first screen. Proposed target: four of five describe building and sharing a market application.
- Ask participants to open an example, change a relevant control, and observe the resulting output. Proposed target: completion within 60 seconds without assistance.
- Ask participants to identify the data mode, source and observation window. Record errors before choosing a numerical target.
- Ask returning creators to reopen a project and resume their last task. Compare navigation actions and completion time with the current design.
- Test locating an affected node and resolving a failed source. Preserve project and viewer state through recovery.
- Verify desktop, tablet and phone layouts, keyboard navigation, reduced motion, contrast, readable metric values and loading performance. Browser checks complement participant testing.

All numerical targets above are proposed acceptance criteria. No measured conversion or task-time improvement is claimed.

## Implementation entry points

- Homepage and launcher: `web/main.ts`.
- Discovery and public application shell: `web/ecosystem.ts`.
- Global design tokens and runtime presentation: `web/theme/foundry.css`.
- Studio composition and mode controls: `web/studio/workspace.ts`.
- Studio graph interaction: `web/studio/logic.tsx`.
- Editor-specific rules: `web/studio/studio.css`.
- Schematic application covers: `web/cover.ts`, a replacement candidate for catalog preview presentation.

This research pass changes the brief only. The website implementation is unchanged.
