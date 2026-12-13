// Incremental execution of a compiled app.
//
// - Changing a variable recomputes only the nodes that (transitively) depend on it, in plan order.
// - Data nodes are loaded through a host-provided loader. Each load carries a generation number; a
//   response is applied only if it is still the latest request for that node, so a slow response
//   can never overwrite newer data (no inconsistent state).
// - Any node downstream of a loading source is "loading" (never computed from mixed old/new data);
//   downstream of a failed source it is "blocked"; a failed calculation is "error" with its message.
// - A pass stops when it exceeds the app's time budget; remaining nodes report the limit.
import {evaluate, type Scope} from '../expr/index.ts';
import {TransformError} from '../market/transforms.ts';
import type {MarketObject} from '../market/object.ts';
import {fmt} from '../format.ts';
import {defaultScalarPort, type CompiledApp, type CompiledNode, type ResolvedBinding, type VarDef} from './compile.ts';
import {CalcError, resolveBindings, type Row} from './nodes.ts';
import {requestKey, type DataRequest, type LoadedData, type Provenance, type Scalar, type Value} from './types.ts';

export type NodeStatus = 'idle' | 'loading' | 'ok' | 'unavailable' | 'error' | 'blocked';

export interface NodeRecord {
  status: NodeStatus;
  outputs: Record<string, Value>;
  error: string | null;
  /** Duration of the last computation (or load) in milliseconds. */
  ms: number;
  /** Times computed (or loaded) since the session started. */
  runs: number;
  /** Pass number in which the node last changed. */
  pass: number;
  provenance?: Provenance;
  request?: DataRequest;
}

export interface PassInfo { pass: number; reason: string; recomputed: string[]; ms: number; timedOut: boolean }

export interface SessionOptions {
  /** Loads provider data through the server gateway. Without it data nodes stay unavailable. */
  load?: (req: DataRequest) => Promise<LoadedData>;
  /** Monotonic clock in ms (injectable for tests). */
  clock?: () => number;
  /** Signed-in viewer's wallet (only exposed to apps with the wallet permission). */
  wallet?: string | null;
}

export type Listener = (pass: PassInfo) => void;

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Converts a resolved Market Object (server) into a port value of the declared kind. */
function objectValue(o: MarketObject, declared: Value['kind'], unit: string): Value {
  const v = o.value;
  if (declared === 'number' && (v.type === 'money' || v.type === 'percentage' || v.type === 'ratio' || v.type === 'quantity')) return {kind: 'number', value: v.value, unit: unit || (v.type === 'money' ? 'USD' : v.type === 'percentage' ? '%' : v.type === 'ratio' ? '×' : '')};
  if (declared === 'series' && v.type === 'timeseries') return {kind: 'series', data: v};
  if (declared === 'table' && v.type === 'dataset') return {kind: 'table', data: v};
  if (declared === 'boolean' && v.type === 'boolean') return {kind: 'boolean', value: v.value};
  if (declared === 'text' && (v.type === 'text' || v.type === 'timestamp')) return {kind: 'text', value: v.value};
  throw new CalcError(`Market Object produced ${v.type}, but the app declares ${declared}`);
}

export function summarize(v: Value | undefined): string {
  if (!v) return '—';
  switch (v.kind) {
    case 'table': return `${v.data.rows.length} row${v.data.rows.length === 1 ? '' : 's'} × ${v.data.fields.length} fields`;
    case 'series': { const last = v.data.points.at(-1); return `${v.data.points.length} points${last ? `, last ${fmt(last[1], v.data.unit === '%' || v.data.unit === 'USD' ? v.data.unit : '')}` : ''}`; }
    case 'ohlcv': return `${v.data.candles.length} candles (${v.data.interval})`;
    case 'number': return v.value === null ? 'unavailable' : `${fmt(v.value, v.unit === '%' || v.unit === 'USD' ? v.unit : '')}${v.unit && v.unit !== '%' && v.unit !== 'USD' ? ` ${v.unit}` : ''}`;
    case 'boolean': return v.value === null ? 'unavailable' : String(v.value);
    case 'text': return v.value === null ? 'unavailable' : JSON.stringify(v.value.length > 40 ? `${v.value.slice(0, 40)}…` : v.value);
  }
}

export function createSession(app: CompiledApp, opts: SessionOptions = {}) {
  if (!app.ok) throw new Error('Cannot run an app with errors');
  const clock = opts.clock ?? (() => (globalThis.performance ?? Date).now());
  const state: Record<string, Scalar> = Object.fromEntries([...app.vars].map(([k, v]) => [k, v.initial]));
  const records = new Map<string, NodeRecord>(app.order.map(id => [id, {status: 'idle', outputs: {}, error: null, ms: 0, runs: 0, pass: 0}]));
  const generation = new Map<string, number>();
  const listeners = new Set<Listener>();
  const inflight = new Set<Promise<unknown>>();
  let pass = 0, discarded = 0, disposed = false;
  let last: PassInfo = {pass: 0, reason: 'not started', recomputed: [], ms: 0, timedOut: false};
  const position = new Map(app.order.map((id, i) => [id, i]));
  const env = {wallet: app.spec.permissions.wallet === 'address' ? opts.wallet ?? null : null};

  // Scalar outputs available to `@ref` in expressions.
  const refs = (): Record<string, Scalar> => {
    const out: Record<string, Scalar> = {};
    for (const [id, r] of records) {
      if (r.status !== 'ok') continue;
      const port = defaultScalarPort(app.nodes.get(id)!.outputs);
      const v = port ? r.outputs[port] : undefined;
      if (v && (v.kind === 'number' || v.kind === 'boolean' || v.kind === 'text')) out[id] = v.value;
    }
    return out;
  };
  const varValue = (name: string): Value => {
    const v = state[name] ?? null, kind = app.vars.get(name)!.kind;
    return kind === 'number' ? {kind: 'number', value: num(v) ? v : null, unit: ''} : kind === 'boolean' ? {kind: 'boolean', value: typeof v === 'boolean' ? v : null} : {kind: 'text', value: typeof v === 'string' ? v : null};
  };
  const valueOf = (b: ResolvedBinding): Value | undefined => b.kind === 'const' ? b.value : b.kind === 'var' ? varValue(b.var) : records.get(b.node)?.outputs[b.port];

  /** All nodes downstream of `roots` (roots included), in plan order. */
  function closure(roots: Iterable<string>): string[] {
    const seen = new Set<string>(), stack = [...roots];
    while (stack.length) { const id = stack.pop()!; if (seen.has(id)) continue; seen.add(id); stack.push(...(app.dependents.get(id) ?? [])); }
    return [...seen].sort((a, b) => position.get(a)! - position.get(b)!);
  }

  function requestFor(n: CompiledNode): DataRequest | string {
    if (n.type.type === 'object') return {kind: 'object', definition: app.spec.objects.find(o => o.id === n.id)!.definition};
    const config = resolveBindings(n.config, n.type.params, state);
    for (const d of n.type.params) if (d.kind === 'bindable' && (config[d.name] === null || config[d.name] === undefined) && d.required) return `No value for ${String(n.config[d.name])}`;
    return n.type.request!(config, env) ?? 'No request';
  }

  function startLoad(n: CompiledNode, force: boolean): boolean {
    const rec = records.get(n.id)!;
    const req = requestFor(n);
    if (typeof req === 'string') { Object.assign(rec, {status: 'unavailable', error: req, outputs: {}, pass}); delete rec.request; return true; }
    if (!force && rec.request && requestKey(rec.request) === requestKey(req) && rec.status !== 'idle') return false; // same data: nothing to do
    if (!opts.load) { Object.assign(rec, {status: 'unavailable', error: 'No data loader is available here', outputs: {}, request: req, pass}); return true; }
    const gen = (generation.get(n.id) ?? 0) + 1;
    generation.set(n.id, gen);
    Object.assign(rec, {status: 'loading', error: null, outputs: {}, request: req, pass});
    const started = clock();
    const p = opts.load(req).then(
      loaded => settle(n, gen, started, loaded, null),
      err => settle(n, gen, started, null, err instanceof Error ? err.message : 'Data could not be loaded'),
    );
    inflight.add(p);
    void p.finally(() => inflight.delete(p));
    return true;
  }

  function settle(n: CompiledNode, gen: number, started: number, loaded: LoadedData | null, err: string | null) {
    if (disposed) return;
    if (generation.get(n.id) !== gen) { discarded++; return; } // superseded by a newer request
    const rec = records.get(n.id)!;
    rec.ms = clock() - started; rec.runs++;
    if (loaded) {
      try {
        if (n.type.type === 'object') { const o = app.spec.objects.find(x => x.id === n.id)!; rec.outputs = {value: objectValue(loaded.payload as MarketObject, n.outputs.value!.kind, o.unit)}; }
        else rec.outputs = n.type.decode!(loaded.payload, resolveBindings(n.config, n.type.params, state));
        for (const v of Object.values(rec.outputs)) if (v.kind === 'table' && v.data.rows.length > app.limits.maxRows) throw new CalcError(`Source has ${v.data.rows.length} rows, above this app's limit of ${app.limits.maxRows}`);
        rec.status = 'ok'; rec.error = null; rec.provenance = loaded.provenance;
      } catch (e) { rec.status = 'unavailable'; rec.error = e instanceof Error ? e.message : 'Unreadable data'; rec.outputs = {}; }
    } else { rec.status = 'unavailable'; rec.error = err; rec.outputs = {}; delete rec.provenance; }
    run(new Set(app.dependents.get(n.id) ?? []), `loaded ${n.id}`, [n.id]);
  }

  function compute(n: CompiledNode): void {
    const rec = records.get(n.id)!;
    const upstream = n.deps.map(d => [d, records.get(d)!] as const);
    const loading = upstream.find(([, r]) => r.status === 'loading' || r.status === 'idle');
    if (loading) { Object.assign(rec, {status: 'loading', error: null, outputs: {}}); return; }
    const failed = upstream.find(([, r]) => r.status !== 'ok');
    if (failed) { Object.assign(rec, {status: 'blocked', error: `Waiting on "${failed[0]}" (${failed[1].status})`, outputs: {}}); return; }
    const inputs: Record<string, Value | Value[]> = {};
    for (const [port, b] of Object.entries(n.inputs)) {
      const v = Array.isArray(b) ? b.map(valueOf) : valueOf(b);
      if (Array.isArray(v) ? v.some(x => !x) : !v) { Object.assign(rec, {status: 'blocked', error: `Input "${port}" has no value`, outputs: {}}); return; }
      inputs[port] = v as Value | Value[];
    }
    const scopeRefs = refs(), started = clock();
    try {
      rec.outputs = n.type.run!({
        config: n.config, inputs, state, env, maxRows: app.limits.maxRows,
        expr: (param, row?: Row) => evaluate(n.exprs[param]!, {row, inputs: state, refs: scopeRefs} as Scope),
      });
      rec.status = 'ok'; rec.error = null;
    } catch (e) {
      if (!(e instanceof CalcError || e instanceof TransformError || e instanceof RangeError)) throw e;
      rec.status = 'error'; rec.error = e.message; rec.outputs = {};
    }
    rec.ms = clock() - started; rec.runs++;
  }

  /** Recomputes `roots` and everything downstream, once each, in plan order. */
  function run(roots: Set<string>, reason: string, alreadyChanged: string[] = [], force = new Set<string>()) {
    pass++;
    const started = clock(), recomputed = [...alreadyChanged];
    let timedOut = false;
    for (const id of closure(roots)) {
      const n = app.nodes.get(id)!, rec = records.get(id)!;
      if (timedOut || clock() - started > app.limits.timeBudgetMs) {
        timedOut = true;
        Object.assign(rec, {status: 'error', error: `Execution time limit of ${app.limits.timeBudgetMs} ms exceeded`, outputs: {}, pass});
        recomputed.push(id);
        continue;
      }
      if (n.isData) { if (startLoad(n, force.has(id))) recomputed.push(id); continue; }
      compute(n); rec.pass = pass; recomputed.push(id);
    }
    last = {pass, reason, recomputed, ms: clock() - started, timedOut};
    for (const l of listeners) l(last);
  }

  function coerce(def: VarDef, value: unknown): {ok: true; value: Scalar} | {ok: false; error: string} {
    if (def.kind === 'number') {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (!num(n)) return {ok: false, error: `${def.label} must be a number`};
      if ((def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) return {ok: false, error: `${def.label} must be between ${def.min ?? '−∞'} and ${def.max ?? '∞'}`};
      return {ok: true, value: n};
    }
    if (def.kind === 'boolean') return typeof value === 'boolean' ? {ok: true, value} : {ok: false, error: `${def.label} must be true or false`};
    if (typeof value !== 'string') return {ok: false, error: `${def.label} must be text`};
    if (value.length > def.maxLength) return {ok: false, error: `${def.label} is limited to ${def.maxLength} characters`};
    if (def.options && !def.options.some(o => o.value === value)) return {ok: false, error: `"${value}" is not an option for ${def.label}`};
    if (def.kind === 'asset' && !/^[a-z0-9][a-z0-9-]{0,99}$/.test(value)) return {ok: false, error: `${def.label} must be a CoinGecko coin id`};
    return {ok: true, value};
  }

  /** Applies variable changes atomically, then recomputes once. */
  function applyChanges(changes: Map<string, Scalar>, refresh: Set<string>, reason: string) {
    const roots = new Set<string>();
    let changed = false;
    for (const [k, v] of changes) if (state[k] !== v) { changed = true; state[k] = v; for (const r of app.readers.get(k) ?? []) roots.add(r); }
    for (const id of refresh) roots.add(id);
    // A variable no node reads (one that only drives visibility or text) still starts an
    // (empty) pass, so subscribers learn that the state changed and can re-render.
    if (roots.size || changed) run(roots, reason, [], refresh);
  }

  return {
    app,
    /** Starts the session: loads every source and computes every node. */
    start(): void { run(new Set(app.order), 'start'); },
    state: (): Readonly<Record<string, Scalar>> => ({...state}),
    node: (id: string): NodeRecord | undefined => records.get(id),
    lastPass: (): PassInfo => last,
    /** Sets an input variable. Invalid values are rejected and change nothing. */
    set(name: string, value: unknown): {ok: true} | {ok: false; error: string} {
      const def = app.vars.get(name);
      if (!def) return {ok: false, error: `Unknown variable "${name}"`};
      if (!def.input) return {ok: false, error: `"${name}" is internal state; change it with an event`};
      const r = coerce(def, value);
      if (!r.ok) return r;
      applyChanges(new Map([[name, r.value]]), new Set(), `set $${name}`);
      return {ok: true};
    },
    /** Runs an event's actions in order against a draft state, then recomputes once. */
    dispatch(event: string): {ok: true} | {ok: false; error: string} {
      const actions = app.events.get(event);
      if (!actions) return {ok: false, error: `Unknown event "${event}"`};
      const draft = {...state}, refresh = new Set<string>(), scopeRefs = refs();
      for (const a of actions) {
        if ('set' in a) {
          const v = evaluate(a.to, {inputs: draft, refs: scopeRefs});
          const r = coerce(app.vars.get(a.set)!, v);
          if (!r.ok) return {ok: false, error: `Event "${event}": ${r.error}`};
          draft[a.set] = r.value;
        } else if ('toggle' in a) draft[a.toggle] = !draft[a.toggle];
        else if ('reset' in a) for (const v of a.reset) draft[v] = app.vars.get(v)!.initial;
        else for (const s of a.refresh) refresh.add(s);
      }
      applyChanges(new Map(Object.entries(draft)), refresh, `event ${event}`);
      return {ok: true};
    },
    /** Reloads data sources (all when omitted). */
    refresh(ids?: string[]): void {
      const list = (ids ?? app.order.filter(id => app.nodes.get(id)!.isData)).filter(id => app.nodes.get(id)?.isData);
      if (list.length) run(new Set(list), 'refresh', [], new Set(list));
    },
    /** Resolves when no data load is in flight (including loads started by loads). */
    async settled(): Promise<void> { while (inflight.size) await Promise.allSettled([...inflight]); },
    subscribe(l: Listener): () => void { listeners.add(l); return () => listeners.delete(l); },
    /** Evaluates a visibility or text expression against current state and values. */
    evaluate: (e: Parameters<typeof evaluate>[0]): Scalar => evaluate(e, {inputs: state, refs: refs()}),
    value: valueOf,
    stats: () => ({pass, discarded, inflight: inflight.size}),
    dispose(): void { disposed = true; listeners.clear(); },
  };
}

export type Session = ReturnType<typeof createSession>;
