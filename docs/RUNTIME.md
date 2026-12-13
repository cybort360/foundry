# FOUNDRY application runtime (v0.5)

Every FOUNDRY app is a **declarative specification**: a JSON document that the runtime validates,
compiles to a typed dependency graph, executes incrementally, and renders from a schema. Creators
never write code, and the platform never runs creator code. Pulse, Scout, Compare and the other
originals are ordinary specifications in [`src/core/app/templates.ts`](../src/core/app/templates.ts).
The runtime has no special case for any of them.

Source: [`src/core/app/`](../src/core/app/). It is isomorphic: the same compiler and executor run on the server (publish
validation, `/api/validate`), in Node tests, and in the browser (studio preview and the published player).

## Specification (version 3)

```jsonc
{
  "type": "foundry", "version": 3,
  "title": "…", "description": "…", "author": "…", "theme": "mint",
  "meta": {"tags": ["pools"]},
  "sources":    [{"id": "pools", "type": "data.pools", "config": {"source": "curated"}}],
  "objects":    [{"id": "btcVol", "definition": { /* a Market Object, see MARKET_DATA.md */ }}],
  "inputs":     [{"id": "minTurnover", "label": "Minimum turnover", "kind": "number", "initial": 1, "min": 0, "max": 20, "step": 0.5}],
  "state":      [{"id": "clicks", "kind": "number", "initial": 0}],
  "graph":      [{"id": "turnover", "type": "liquidity_ratio", "inputs": {"rows": "pools"}, "config": {"numerator": "volume", "denominator": "liquidity", "as": "turnover"}}],
  "conditions": [{"id": "busy", "when": "@count > 3"}],
  "ui":         {"type": "grid", "id": "root", "children": [ /* components */ ]},
  "events":     [{"id": "reset", "actions": [{"reset": "all"}]}],
  "layout":     {"columns": 2, "density": "comfortable", "width": "wide"},
  "refresh":    {"mode": "manual"},            // or {"mode": "interval", "intervalSeconds": 300} (≥ 60)
  "permissions": {"marketData": true, "wallet": "none"},   // wallet: "address" to read the signed-in wallet
  "limits":     {"maxRows": 2000}              // may lower, never raise, the platform limits
}
```

| Section | Meaning |
|---|---|
| `sources` | Data nodes. They load through the server's market gateway only. |
| `objects` | Market Objects (v0.4) used as graph nodes. They output a value or a series with provenance. |
| `inputs` | Viewer-controlled variables (`number`, `boolean`, `text`, `choice`, `asset`, `timeframe`), bounded and validated. Written `$name`. |
| `state` | Internal variables, changed only by events. |
| `graph` | Transform, financial, logic and state nodes. |
| `conditions` | Named boolean expressions, usable as `@name`. |
| `ui` | The component tree. |
| `events` | Named lists of actions (`set`/`to`, `toggle`, `reset`, `refresh`), run by buttons. |

The schema is in [`spec.ts`](../src/core/app/spec.ts). Unknown keys are rejected. Specs from v0.2 (version 1) and v0.3
(version 2) are still accepted. They are upgraded to version 3 when read (see Migration).

## Typed dependency graph

Every node type in [`nodes.ts`](../src/core/app/nodes.ts) declares input ports (each with the value kinds it accepts), typed
configuration parameters, an inference function that produces output port types from input types, and execution
behaviour (`run` for computations; `request` + `decode` for data). Value kinds: `table` (with a field schema:
name, type, unit), `series`, `ohlcv`, `number` (with unit), `boolean`, `text`.

Inputs are bound as `"node"` (default output), `"node.port"`, `"$variable"` or `{"value": literal}`.

| Category | Node types |
|---|---|
| Data | `data.asset`, `data.collection`, `data.pools`, `data.history`, `data.categories`, `data.rwa`, `data.wallet`, `data.static` |
| Transform | `filter`, `sort`, `limit`, `select`, `group`, `merge`, `join`, `normalize`, `map`, `aggregate`, `lookup`, `resample` |
| Financial | `pct_change`, `relative_return`, `portfolio_value`, `weighted_return`, `volatility`, `drawdown`, `correlation`, `liquidity_ratio`, `moving_average`, `index` |
| Logic | `compare`, `and`, `or`, `not`, `threshold`, `branch`, `coalesce`, `drop_missing`, `when`, `formula` |
| State | `variable`, `select_dataset` (plus inputs, internal state and events) |

The financial nodes use the same functions as Market Objects (`core/market/transforms.ts`). The tests check that
they produce identical numbers. `data.history` with `candles: true` reads CoinGecko's OHLC endpoint and is the only
source of `ohlcv`, so candlesticks appear only where genuine OHLC data exists.

## Compiler

`compileApp(spec)` ([`compile.ts`](../src/core/app/compile.ts)) returns `{ok, diagnostics, order, nodes, readers, …}`.
Each diagnostic has a severity, a path into the spec (`graph.2.config.where`) and, where relevant, a node id.

The compiler checks:

- unknown or duplicate ids;
- unknown node and component types (no `javascript`, `iframe` or similar exists);
- missing or extra ports;
- port type compatibility;
- configuration against parameter schemas;
- fields against the inferred schema;
- unit compatibility (for example a ratio of `%` to `USD`);
- expression types;
- variable kinds and bounds;
- permissions (wallet, market data);
- cycles (reported on every node in them);
- graph depth, node, component, UI-depth, variable, event and state-size limits;
- UI bindings (a chart's value field must be numeric, a slider must edit a numeric input, a button needs a known event).

Unused nodes are warnings.

The execution plan is Kahn's algorithm with the ready set kept in declaration order, so it is deterministic.
`readers` maps each variable to the nodes that read it (through bindings, expressions or configuration).

**Invalid graphs cannot be published:** `POST /api/publications` compiles every version (v1/v2 through their own
compiler as well) and rejects errors with `400 validation_failed`. The studio disables publishing while there are errors.

## Execution

`createSession(app, {load, clock, wallet})` ([`session.ts`](../src/core/app/session.ts)):

- **Incremental.** `set($x)` recomputes only the transitive dependents of the nodes that read `$x`. `lastPass()` reports
  exactly which nodes recomputed. A changed variable that no node reads (one that drives only visibility) still notifies
  subscribers, with nothing recomputed.
- **Asynchronous loading without inconsistent state.** A data node whose request changes is marked `loading`, and so is
  everything downstream. Downstream nodes never compute from partial data. Every load carries a generation token, so a
  slower, older response is discarded (`stats().discarded`) and can never overwrite newer data.
- **Explicit states:** `idle`, `loading`, `ok`, `unavailable` (source failed, with the provider's reason), `error`
  (an invalid calculation, for example a moving-average window longer than the series), and `blocked` (an input is not ok).
  Missing values are `null` and propagate. They are never zero.
- **Events** apply all their actions to a draft state, validate the result, and then recompute once. An out-of-bounds result
  changes nothing.
- **Limits** are enforced at run time: a per-pass time budget (`timeBudgetMs`); `maxRows` on sources and on every table
  a node produces; bounded state (`maxStateBytes`, text `maxLength`); bounded expressions.

## Security model

- **No code execution.** Formulas use the allowlisted expression language in `core/expr`: parse to an AST, type-check, then
  interpret. Limits: 500 characters, 200 nodes, depth 32. Only these functions exist: abs, floor, ceil, sqrt, ln, log10,
  round, pow, min, max, clamp, ratio, pct_change, is_null, coalesce, if, contains, starts_with, lower, upper. The runtime
  never uses `eval`, `new Function` or dynamic imports.
- **No network access from specs.** Data nodes have no URL, path, header or host parameter (a test enforces this). They
  produce a typed request (`snapshot`, catalog `dataset` id plus validated params, or a Market Object definition). The
  loader sends it to the FOUNDRY server, which validates it against the endpoint catalog and plan. Secrets stay on the server.
- **No HTML from creators.** Every string is escaped. Markdown is a small subset rendered after escaping, with `https:` links only.
  No component has a `src`, `href`, `html` or `script` parameter.
- **Bounded everything:** platform ceilings in `PLATFORM_LIMITS` (80 nodes, 120 components, graph depth 24, UI depth 8,
  5000 rows, 500 ms per pass, 4 KB state, 32 variables, 16 events × 8 actions, 8 objects). Specs can only lower them.
- Wallet data requires `permissions.wallet = "address"` and exposes only the signed-in address.

## Renderer

[`render.ts`](../src/core/app/render.ts) turns the component tree into HTML from the session state. The browser host
([`web/app-host.ts`](../web/app-host.ts)) re-renders **only** the components whose nodes recomputed or whose variables
changed, and keeps the control the viewer is using (a dragged slider keeps focus).

| Group | Components |
|---|---|
| Layout | `grid`, `container`, `section`, `tabs` |
| Output | `metric`, `table`, `line`, `area`, `bar`, `candles` (ohlcv only), `scatter`, `progress`, `indicator`, `text` (`{{@node}}`/`{{$var}}` interpolation), `markdown` |
| Controls | `number_input`, `slider`, `select`, `toggle`, `button` (runs an event) |

Any component can have `visibleWhen` (a boolean expression) and `span` (`auto`, `half`, `full`). Controls write real state.
Every dependent calculation and component updates.

## Execution inspector

`inspect(session)` / `inspectorHtml(session)` ([`inspector.ts`](../src/core/app/inspector.ts)), shown in the studio and the
player. For each node in evaluation order it lists status, input and output summaries, errors, run count, duration, and
for data nodes the provider, endpoint, mode, retrieval time, freshness and row count. It also shows the last pass (reason,
recomputed nodes, duration, whether it timed out).

## Studio

[`web/builder.ts`](../web/builder.ts) generates every form from the node and component registries. Creators add sources, steps,
inputs, conditions, components and events. They pick connections from type-compatible options, and edit formulas with
inline, path-addressed errors. A dependency graph is shown, and clicking a node or pressing Enter on it opens its editor.
The live preview, the execution inspector and the JSON view all work on the same specification. Renaming an id updates
every reference.

## Migration

[`migrate.ts`](../src/core/app/migrate.ts) upgrades v1 (v0.2 widgets) and v2 (v0.3 graph) specs to v3 when they are read.
Stored publications are never rewritten, so their content hashes stay valid. The tests run every golden spec, template and
legacy publication through both the old engine and the v3 runtime in every demo scenario. Metrics, chart bars, table rows
and match counts are identical. Markup is no longer byte-identical to v0.2, because components are rendered by the new
schema renderer.

## API

- `POST /api/validate {spec}` → `{ok, version, order, diagnostics, stats, limits, nodes: {id: {type, category, deps, vars, depth, outputs}}}`
- `POST /api/publications {spec}` accepts versions 1, 2 and 3. The stored `specVersion` is 3 for new apps.
