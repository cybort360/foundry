// Compiler for v3 applications. Validates every node configuration and port connection, checks
// port and expression types, detects cycles, bounds graph depth and app size, validates the UI tree,
// events and permissions, and produces a deterministic execution plan. An app with any error
// diagnostic cannot run or be published.
import {check, parse, ExprError, type Expr, type ValueType} from '../expr/index.ts';
import {validateDefinition} from '../market/object.ts';
import type {FieldSpec} from '../market/values.ts';
import {SpecError} from '../spec/common.ts';
import {COMPONENT_TYPES, type ComponentType, type SlotDef} from './components.ts';
import {CATEGORY_LABEL, exprType, nodeType, type NodeType, type PortDef} from './nodes.ts';
import {isBinding, validateParams, type ParamDesc} from './params.ts';
import {IDENT_RE, componentStyle, parseSpecV3, PLATFORM_LIMITS, type ActionSpec, type Binding, type ComponentStyle, type Limits, type NodeSpec, type SpecV3} from './spec.ts';
import {expandModules, remapDiagnostic, type ModuleDefinition, type ModuleSet, type ModuleUse} from './modules.ts';
import {describeType, isNumericField, varPortKind, type PortKind, type Scalar, type TypeInfo, type Value, type VarKind} from './types.ts';

export interface Diagnostic { severity: 'error' | 'warning'; path: string; message: string; node?: string; pos?: number }

export type ResolvedBinding = {kind: 'node'; node: string; port: string} | {kind: 'var'; var: string} | {kind: 'const'; value: Value};

export interface CompiledNode {
  id: string;
  /** Where the node is declared: sources.N, objects.N, graph.N or conditions.N. */
  path: string;
  type: NodeType;
  label: string;
  config: Record<string, unknown>;
  inputs: Record<string, ResolvedBinding | ResolvedBinding[]>;
  exprs: Record<string, Expr>;
  /** Direct upstream nodes (ports and @refs), deterministic order. */
  deps: string[];
  /** State variables read directly (port bindings, $ in expressions, bindable data parameters). */
  vars: string[];
  outputs: Record<string, TypeInfo>;
  /** Longest path from a node with no dependencies (0 for sources). */
  depth: number;
  isData: boolean;
}

export interface VarDef { id: string; kind: VarKind; label: string; initial: Scalar; min?: number; max?: number; step?: number; unit?: '' | 'USD' | '%'; options?: {value: string; label: string}[]; maxLength: number; input: boolean }

export interface CompiledComponent {
  id: string;
  path: string;
  type: ComponentType;
  config: Record<string, unknown>;
  /** "full" spans every grid column, "half" one column; "auto" uses the component's default width. */
  span: 'auto' | 'half' | 'full';
  slots: Record<string, ResolvedBinding | ResolvedBinding[]>;
  visible?: Expr;
  children: CompiledComponent[];
  tabs?: {label: string; children: CompiledComponent[]}[];
  /** Text component placeholders. */
  refs: string[];
  /** Presentation tokens (validated; never raw CSS). */
  style: ComponentStyle;
}

export type CompiledAction = {set: string; to: Expr} | {toggle: string} | {reset: string[]} | {refresh: string[]};

export interface CompiledApp {
  spec: SpecV3;
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Deterministic topological order (dependencies first; ties in declaration order). */
  order: string[];
  nodes: Map<string, CompiledNode>;
  /** Direct downstream nodes of each node. */
  dependents: Map<string, string[]>;
  /** Nodes that read each variable directly. */
  readers: Map<string, string[]>;
  vars: Map<string, VarDef>;
  ui: CompiledComponent | null;
  components: Map<string, CompiledComponent>;
  events: Map<string, CompiledAction[]>;
  limits: Limits;
  stats: {nodes: number; components: number; graphDepth: number; uiDepth: number; stateBytes: number};
  /** Module nodes expanded into this app (id → use), and expanded node → owning app node. */
  modules?: Map<string, ModuleUse>;
  owner?: Map<string, string>;
}

export class AppCompileError extends Error {
  readonly diagnostics: Diagnostic[];
  constructor(diagnostics: Diagnostic[]) { super(`${diagnostics[0]!.path}: ${diagnostics[0]!.message}`); this.name = 'AppCompileError'; this.diagnostics = diagnostics; }
}

const varExprType = (k: VarKind): ValueType => k === 'number' ? 'number' : k === 'boolean' ? 'boolean' : 'string';
const varType = (k: VarKind): TypeInfo => k === 'number' ? {kind: 'number', unit: ''} : k === 'boolean' ? {kind: 'boolean'} : {kind: 'text'};
const scalarType = (t: TypeInfo): ValueType | null => t.kind === 'number' ? 'number' : t.kind === 'boolean' ? 'boolean' : t.kind === 'text' ? 'string' : null;
const constValue = (v: Scalar): Value => typeof v === 'number' ? {kind: 'number', value: v, unit: ''} : typeof v === 'boolean' ? {kind: 'boolean', value: v} : {kind: 'text', value: v};
const constType = (v: Value): TypeInfo => v.kind === 'number' ? {kind: 'number', unit: v.unit} : v.kind === 'boolean' ? {kind: 'boolean'} : {kind: 'text'};
const outputValueKind = (o: string): TypeInfo['kind'] => o === 'series' ? 'series' : o === 'table' ? 'table' : o === 'boolean' ? 'boolean' : o === 'text' ? 'text' : 'number';

function refsIn(e: Expr, out: {refs: Set<string>; vars: Set<string>}) {
  if (e.k === 'ref') out.refs.add(e.name);
  else if (e.k === 'input') out.vars.add(e.name);
  else if (e.k === 'unary') refsIn(e.arg, out);
  else if (e.k === 'binary') { refsIn(e.left, out); refsIn(e.right, out); }
  else if (e.k === 'call') e.args.forEach(a => refsIn(a, out));
  return out;
}

/** The scalar port an `@node` reference reads: `value`, else the only scalar output. */
export function defaultScalarPort(outputs: Record<string, TypeInfo>): string | null {
  if (outputs.value && scalarType(outputs.value)) return 'value';
  const scalars = Object.entries(outputs).filter(([, t]) => scalarType(t));
  return scalars.length === 1 ? scalars[0]![0] : null;
}

/** Built-in node kinds generated from the spec's `objects` and `conditions` sections. */
const OBJECT_TYPE: NodeType = {type: 'object', category: 'data', label: 'Market Object', doc: 'A saved Market Object resolved by the server.', inputs: [], params: [], infer: () => ({})};
const CONDITION_TYPE: NodeType = {type: 'condition', category: 'logic', label: 'Named condition', doc: 'A boolean formula usable as @id anywhere.', inputs: [], params: [{name: 'when', label: 'Condition', kind: 'expr', scope: 'scalar', required: true}], infer: () => ({value: {kind: 'boolean'}}),
  run: ctx => { const v = ctx.expr('when'); return {value: {kind: 'boolean', value: typeof v === 'boolean' ? v : null}}; }};

/** Compiles a structurally valid v3 spec. Never throws for semantic problems: it reports them. */
export function compileApp(spec: SpecV3): CompiledApp {
  const diagnostics: Diagnostic[] = [];
  const error = (path: string, message: string, extra: Partial<Diagnostic> = {}) => diagnostics.push({severity: 'error', path, message, ...extra});
  const warn = (path: string, message: string, extra: Partial<Diagnostic> = {}) => diagnostics.push({severity: 'warning', path, message, ...extra});

  // ── Limits ──
  const limits = {...PLATFORM_LIMITS} as Limits;
  for (const [k, v] of Object.entries(spec.limits) as [keyof Limits, number | undefined][]) {
    if (v === undefined) continue;
    if (v > PLATFORM_LIMITS[k]) error(`limits.${k}`, `Cannot exceed the platform limit of ${PLATFORM_LIMITS[k]}`);
    else limits[k] = v;
  }

  // ── Variables ──
  const vars = new Map<string, VarDef>();
  const addVar = (v: VarDef, path: string) => {
    if (vars.has(v.id)) { error(`${path}.id`, `Duplicate variable "${v.id}"`); return; }
    const t = varExprType(v.kind), x = v.initial;
    if (x === null) error(`${path}.initial`, 'Initial value is required');
    else if (t === 'number' ? typeof x !== 'number' : t === 'boolean' ? typeof x !== 'boolean' : typeof x !== 'string') error(`${path}.initial`, `Initial value must be ${t === 'string' ? 'text' : t}`);
    if (v.min !== undefined && v.max !== undefined && v.min > v.max) error(`${path}.min`, 'Minimum exceeds maximum');
    if (typeof x === 'number' && ((v.min !== undefined && x < v.min) || (v.max !== undefined && x > v.max))) error(`${path}.initial`, 'Initial value is outside the allowed range');
    if ((v.kind === 'choice' || v.kind === 'timeframe') && !v.options) error(`${path}.options`, `${v.kind === 'choice' ? 'Choice' : 'Timeframe'} variables need options`);
    if (v.options && typeof x === 'string' && !v.options.some(o => o.value === x)) error(`${path}.initial`, 'Initial value must be one of the options');
    if (typeof x === 'string' && x.length > v.maxLength) error(`${path}.initial`, `Initial text exceeds ${v.maxLength} characters`);
    vars.set(v.id, v);
  };
  spec.inputs.forEach((v, i) => addVar({id: v.id, kind: v.kind, label: v.label, initial: v.initial, ...(v.min !== undefined ? {min: v.min} : {}), ...(v.max !== undefined ? {max: v.max} : {}), ...(v.step !== undefined ? {step: v.step} : {}), ...(v.unit ? {unit: v.unit} : {}), ...(v.options ? {options: v.options} : {}), maxLength: v.maxLength ?? 100, input: true}, `inputs.${i}`));
  spec.state.forEach((v, i) => addVar({id: v.id, kind: v.kind, label: v.label ?? v.id, initial: v.initial, ...(v.min !== undefined ? {min: v.min} : {}), ...(v.max !== undefined ? {max: v.max} : {}), maxLength: 200, input: false}, `state.${i}`));
  if (vars.size > limits.maxVars) error('inputs', `${vars.size} variables exceed the limit of ${limits.maxVars}`);
  const stateBytes = [...vars.values()].reduce((a, v) => a + v.id.length + (typeof v.initial === 'string' ? v.maxLength : 8) + 4, 0);
  if (stateBytes > limits.maxStateBytes) error('inputs', `Variables may hold ${stateBytes} bytes, above the limit of ${limits.maxStateBytes}`);
  const varTypes = new Map([...vars].map(([k, v]) => [k, varExprType(v.kind)]));
  const varKinds = new Map([...vars].map(([k, v]) => [k, v.kind]));

  // ── Collect nodes from sources, objects, graph and conditions ──
  type Entry = {spec: NodeSpec; path: string; type: NodeType | undefined; section: 'sources' | 'objects' | 'graph' | 'conditions'; object?: SpecV3['objects'][number]};
  const entries: Entry[] = [
    ...spec.sources.map((n, i): Entry => ({spec: n, path: `sources.${i}`, type: nodeType(n.type), section: 'sources'})),
    ...spec.objects.map((o, i): Entry => ({spec: {id: o.id, type: 'object', inputs: {}, config: {}, label: o.title}, path: `objects.${i}`, type: OBJECT_TYPE, section: 'objects', object: o})),
    ...spec.graph.map((n, i): Entry => ({spec: n, path: `graph.${i}`, type: nodeType(n.type), section: 'graph'})),
    ...spec.conditions.map((c, i): Entry => ({spec: {id: c.id, type: 'condition', inputs: {}, config: {when: c.when}, label: c.label ?? c.id}, path: `conditions.${i}`, type: CONDITION_TYPE, section: 'conditions'})),
  ];
  if (entries.length > limits.maxNodes) error('graph', `${entries.length} nodes exceed the limit of ${limits.maxNodes}`);
  if (spec.objects.length > limits.maxObjects) error('objects', `${spec.objects.length} Market Objects exceed the limit of ${limits.maxObjects}`);

  const byId = new Map<string, Entry>();
  for (const e of entries) {
    if (byId.has(e.spec.id)) { error(`${e.path}.id`, `Duplicate node id "${e.spec.id}"`, {node: e.spec.id}); continue; }
    if (!e.type) { error(`${e.path}.type`, `Unknown node type "${e.spec.type}"`, {node: e.spec.id}); continue; }
    if (e.section === 'sources' && e.type.category !== 'data') error(`${e.path}.type`, `"${e.type.label}" is not a data source; put it in the graph`, {node: e.spec.id});
    if (e.section === 'graph' && e.type.category === 'data') error(`${e.path}.type`, `Data sources belong in "sources", not the graph`, {node: e.spec.id});
    if (e.type.category === 'data' && e.type.type !== 'data.wallet' && e.type.type !== 'data.static' && !spec.permissions.marketData) error(`${e.path}.type`, 'This app does not declare the market data permission', {node: e.spec.id});
    if (e.type.wallet && spec.permissions.wallet !== 'address') error(`${e.path}.type`, 'Reading the viewer\'s wallet needs permissions.wallet = "address"', {node: e.spec.id});
    byId.set(e.spec.id, e);
  }

  // ── Configuration, expressions and bindings ──
  type Pending = {entry: Entry; config: Record<string, unknown>; exprs: Record<string, Expr>; inputs: Record<string, ResolvedBinding | ResolvedBinding[]>; deps: string[]; vars: Set<string>};
  const pending = new Map<string, Pending>();
  const resolveBinding = (b: Binding, path: string, node?: string): ResolvedBinding | null => {
    if (typeof b !== 'string') return {kind: 'const', value: constValue(b.value)};
    if (b.startsWith('$')) {
      const name = b.slice(1);
      if (name.includes('.')) { error(path, `Invalid variable reference "${b}"`, node ? {node} : {}); return null; }
      if (!vars.has(name)) { error(path, `Unknown variable "${b}"`, node ? {node} : {}); return null; }
      return {kind: 'var', var: name};
    }
    const [id, port] = b.split('.') as [string, string | undefined];
    if (!byId.has(id)) { error(path, `Unknown node "${id}"`, node ? {node} : {}); return null; }
    return {kind: 'node', node: id, port: port ?? ''};
  };

  for (const [id, e] of byId) {
    const t = e.type!;
    const {config, issues} = e.section === 'objects' ? {config: {}, issues: []} : validateParams(t.params, e.spec.config);
    for (const is of issues) error(`${e.path}.config${is.param ? `.${is.param}` : ''}`, is.message, {node: id});
    const p: Pending = {entry: e, config, exprs: {}, inputs: {}, deps: [], vars: new Set()};
    // Expressions become ASTs; their @refs and $vars become dependencies.
    for (const d of t.params) if (d.kind === 'expr' && typeof config[d.name] === 'string') {
      try {
        const ast = parse(config[d.name] as string);
        p.exprs[d.name] = ast;
        const r = refsIn(ast, {refs: new Set(), vars: new Set()});
        for (const ref of r.refs) if (byId.has(ref) && !p.deps.includes(ref)) p.deps.push(ref);
        for (const v of r.vars) p.vars.add(v);
      } catch (err) { if (err instanceof ExprError) error(`${e.path}.config.${d.name}`, err.message, {node: id, pos: err.pos}); else throw err; }
    }
    for (const d of t.params) if (d.kind === 'bindable' && isBinding(config[d.name])) {
      const v = (config[d.name] as string).slice(1);
      if (!vars.has(v)) error(`${e.path}.config.${d.name}`, `Unknown variable "$${v}"`, {node: id}); else p.vars.add(v);
    }
    for (const v of t.reads?.(config) ?? []) if (vars.has(v)) p.vars.add(v);
    if (e.section === 'objects') {
      try { validateDefinition(e.object!.definition); } catch (err) { error(`${e.path}.definition`, err instanceof SpecError ? err.message : 'Invalid Market Object definition', {node: id}); }
    }
    // Ports.
    for (const k of Object.keys(e.spec.inputs)) if (!t.inputs.some(port => port.name === k)) error(`${e.path}.inputs.${k}`, `"${t.label}" has no input "${k}"`, {node: id});
    for (const port of t.inputs) {
      const given = e.spec.inputs[port.name], path = `${e.path}.inputs.${port.name}`;
      if (given === undefined) { if (!port.optional) error(path, `Connect "${port.label}"`, {node: id}); continue; }
      if (port.multi) {
        const list = Array.isArray(given) ? given : [given];
        const min = port.minItems ?? 2;
        if (list.length < min || list.length > port.multi) error(path, `Connect ${min}–${port.multi} inputs to "${port.label}"`, {node: id});
        p.inputs[port.name] = list.map((b, k) => resolveBinding(b, `${path}.${k}`, id)).filter((x): x is ResolvedBinding => !!x);
      } else {
        if (Array.isArray(given)) { error(path, `"${port.label}" takes one connection`, {node: id}); continue; }
        const r = resolveBinding(given, path, id);
        if (r) p.inputs[port.name] = r;
      }
    }
    for (const r of Object.values(p.inputs).flat()) {
      if (r.kind === 'node' && !p.deps.includes(r.node)) p.deps.push(r.node);
      if (r.kind === 'var') p.vars.add(r.var);
    }
    pending.set(id, p);
  }

  // ── Deterministic topological order (Kahn, ties in declaration order) ──
  const ids = [...pending.keys()];
  const indegree = new Map(ids.map(id => [id, pending.get(id)!.deps.filter(d => pending.has(d)).length]));
  const order: string[] = [];
  const ready = ids.filter(id => indegree.get(id) === 0);
  while (ready.length) {
    const id = ready.shift()!;
    order.push(id);
    for (const other of ids) if (pending.get(other)!.deps.includes(id)) {
      const left = indegree.get(other)! - 1;
      indegree.set(other, left);
      if (left === 0) { ready.push(other); ready.sort((a, b) => ids.indexOf(a) - ids.indexOf(b)); }
    }
  }
  if (order.length < ids.length) {
    const stuck = ids.filter(id => !order.includes(id));
    for (const id of stuck) error(`${pending.get(id)!.entry.path}`, `"${id}" is part of a dependency cycle (${stuck.join(' → ')})`, {node: id});
  }

  // ── Types, in dependency order ──
  const nodes = new Map<string, CompiledNode>();
  const refTypes = new Map<string, ValueType>();
  let graphDepth = 0;
  const typeOf = (r: ResolvedBinding, path: string, node: string): TypeInfo | undefined => {
    if (r.kind === 'const') return constType(r.value);
    if (r.kind === 'var') return varType(vars.get(r.var)!.kind);
    const up = nodes.get(r.node);
    if (!up) return undefined; // upstream failed (already reported) or in a cycle
    if (!r.port) {
      const outs = Object.keys(up.outputs);
      if (outs.length === 1) { r.port = outs[0]!; return up.outputs[r.port]; }
      if (up.outputs.value) { r.port = 'value'; return up.outputs.value; }
      if (up.outputs.rows) { r.port = 'rows'; return up.outputs.rows; }
      error(path, `"${r.node}" has several outputs (${outs.join(', ')}); choose one as "${r.node}.port"`, {node});
      return undefined;
    }
    const t = up.outputs[r.port];
    if (!t) error(path, `"${r.node}" has no output "${r.port}" (outputs: ${Object.keys(up.outputs).join(', ') || 'none'})`, {node});
    return t;
  };
  const checkExprIn = (src: Expr, path: string, node: string | undefined, fields?: readonly FieldSpec[]): ValueType => {
    const r = check(src, {...(fields ? {fields: new Map(fields.map(f => [f.name, exprType(f.type)]))} : {}), inputs: varTypes, refs: refTypes});
    for (const d of r.errors) error(path, d.message, {...(node ? {node} : {}), pos: d.pos});
    return r.errors.length ? 'null' : r.type;
  };

  for (const id of order) {
    const p = pending.get(id)!, e = p.entry, t = e.type!;
    const inputTypes: Record<string, TypeInfo | (TypeInfo | undefined)[] | undefined> = {};
    for (const port of t.inputs) {
      const r = p.inputs[port.name];
      if (!r) continue;
      const check1 = (b: ResolvedBinding, path: string): TypeInfo | undefined => {
        const ti = typeOf(b, path, id);
        if (ti && !port.accepts.includes(ti.kind)) { error(path, `"${port.label}" accepts ${port.accepts.join(' or ')}, but this connection is ${describeType(ti)}`, {node: id}); return undefined; }
        return ti;
      };
      inputTypes[port.name] = Array.isArray(r) ? r.map((b, k) => check1(b, `${e.path}.inputs.${port.name}.${k}`)) : check1(r, `${e.path}.inputs.${port.name}`);
    }
    let outputs: Record<string, TypeInfo>;
    if (e.section === 'objects') {
      const o = e.object!, kind = outputValueKind(o.output);
      outputs = {value: kind === 'number' ? {kind: 'number', unit: o.unit} : kind === 'series' ? {kind: 'series', unit: o.unit, valueType: o.unit === '%' ? 'percentage' : o.unit === 'USD' ? 'money' : 'quantity'} : kind === 'table' ? {kind: 'table', fields: []} : kind === 'boolean' ? {kind: 'boolean'} : {kind: 'text'}};
    } else if (e.section === 'conditions') {
      const ty = p.exprs.when ? checkExprIn(p.exprs.when, `${e.path}.when`, id) : 'null';
      if (ty !== 'boolean' && ty !== 'null') error(`${e.path}.when`, `A condition must be true/false, got ${ty}`, {node: id});
      outputs = {value: {kind: 'boolean'}};
    } else {
      outputs = t.infer({
        config: p.config, inputs: inputTypes, vars: varKinds,
        error: (where, message) => error(`${e.path}.${t.params.some(d => d.name === where) ? 'config' : 'inputs'}.${where}`, message, {node: id}),
        expr: (param, fields) => p.exprs[param] ? checkExprIn(p.exprs[param]!, `${e.path}.config.${param}`, id, fields) : 'null',
      });
    }
    const depth = Math.max(0, ...p.deps.map(d => (nodes.get(d)?.depth ?? -1) + 1));
    graphDepth = Math.max(graphDepth, depth);
    nodes.set(id, {id, path: e.path, type: t, label: e.spec.label ?? t.label, config: p.config, inputs: p.inputs, exprs: p.exprs, deps: p.deps, vars: [...p.vars], outputs, depth, isData: t.category === 'data' && t.type !== 'data.static' && t.type !== 'data.wallet' || e.section === 'objects'});
    const port = defaultScalarPort(outputs);
    if (port) refTypes.set(id, scalarType(outputs[port]!)!);
  }
  if (graphDepth + 1 > limits.maxGraphDepth) error('graph', `The graph is ${graphDepth + 1} levels deep, above the limit of ${limits.maxGraphDepth}`);

  const dependents = new Map<string, string[]>(order.map(id => [id, []]));
  for (const n of nodes.values()) for (const d of n.deps) dependents.get(d)?.push(n.id);
  const readers = new Map<string, string[]>([...vars.keys()].map(v => [v, []]));
  for (const n of nodes.values()) for (const v of n.vars) readers.get(v)?.push(n.id);

  // ── Events ──
  const sources = new Set(spec.sources.map(s => s.id).concat(spec.objects.map(o => o.id)));
  const events = new Map<string, CompiledAction[]>();
  spec.events.forEach((ev, i) => {
    if (events.has(ev.id)) { error(`events.${i}.id`, `Duplicate event "${ev.id}"`); return; }
    const actions: CompiledAction[] = [];
    ev.actions.forEach((a: ActionSpec, k) => {
      const path = `events.${i}.actions.${k}`;
      if ('set' in a) {
        const v = vars.get(a.set);
        if (!v) { error(`${path}.set`, `Unknown variable "${a.set}"`); return; }
        try { const ast = parse(a.to); const ty = checkExprIn(ast, `${path}.to`, undefined); if (ty !== 'null' && ty !== varExprType(v.kind)) error(`${path}.to`, `"${a.set}" holds ${varExprType(v.kind)}, but the formula produces ${ty}`); actions.push({set: a.set, to: ast}); }
        catch (err) { if (err instanceof ExprError) error(`${path}.to`, err.message, {pos: err.pos}); else throw err; }
      } else if ('toggle' in a) {
        const v = vars.get(a.toggle);
        if (!v) error(`${path}.toggle`, `Unknown variable "${a.toggle}"`); else if (v.kind !== 'boolean') error(`${path}.toggle`, `"${a.toggle}" is not true/false`); else actions.push({toggle: a.toggle});
      } else if ('reset' in a) {
        const list = a.reset === 'all' ? [...vars.keys()] : a.reset;
        for (const v of list) if (!vars.has(v)) error(`${path}.reset`, `Unknown variable "${v}"`);
        actions.push({reset: list.filter(v => vars.has(v))});
      } else {
        const list = a.refresh === 'all' ? [...sources] : a.refresh;
        for (const s of list) if (!sources.has(s)) error(`${path}.refresh`, `"${s}" is not a data source`);
        actions.push({refresh: list.filter(s => sources.has(s))});
      }
    });
    events.set(ev.id, actions);
  });

  // ── UI tree ──
  const components = new Map<string, CompiledComponent>();
  let uiDepth = 0;
  const usedNodes = new Set<string>();
  function compileComponent(raw: unknown, path: string, depth: number): CompiledComponent | null {
    uiDepth = Math.max(uiDepth, depth);
    if (depth > limits.maxUiDepth) { error(path, `Components are nested deeper than ${limits.maxUiDepth} levels`); return null; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { error(path, 'Invalid component'); return null; }
    const c = raw as Record<string, unknown>;
    const ct = typeof c.type === 'string' ? COMPONENT_TYPES.get(c.type) : undefined;
    if (!ct) { error(`${path}.type`, `Unknown component type "${String(c.type)}"`); return null; }
    const id = typeof c.id === 'string' && IDENT_RE.test(c.id) ? c.id : null;
    if (!id) { error(`${path}.id`, 'Each component needs an id (letters, digits, _)'); return null; }
    if (components.has(id)) error(`${path}.id`, `Duplicate component id "${id}"`);
    if (components.size >= limits.maxComponents) { error(path, `More than ${limits.maxComponents} components`); return null; }
    const reserved = new Set(['type', 'id', 'visibleWhen', 'span', 'style', 'children', 'tabs', ...ct.slots.map(s => s.name)]);
    const cfgRaw = Object.fromEntries(Object.entries(c).filter(([k]) => !reserved.has(k)));
    const {config, issues} = validateParams(ct.params, cfgRaw);
    for (const is of issues) error(`${path}.${is.param}`, is.message);
    if (c.span !== undefined && c.span !== 'auto' && c.span !== 'full' && c.span !== 'half') error(`${path}.span`, 'Span must be "auto", "half" or "full"');
    let style: ComponentStyle = {};
    if (c.style !== undefined) {
      const r = componentStyle.safeParse(c.style);
      if (r.success) style = r.data;
      else for (const is of r.error.issues) error(`${path}.style${is.path.length ? `.${is.path.join('.')}` : ''}`, is.code === 'unrecognized_keys' ? `Unknown style property ${(is as {keys?: string[]}).keys?.join(', ')}` : is.message);
    }
    const cc: CompiledComponent = {id, path, type: ct, config, span: c.span === 'full' || c.span === 'half' ? c.span : 'auto', slots: {}, children: [], refs: [], style};
    components.set(id, cc);
    // Slots.
    const slotTypes: Record<string, TypeInfo | undefined> = {};
    for (const slot of ct.slots) {
      const given = c[slot.name];
      if (given === undefined) { if (!slot.optional) error(`${path}.${slot.name}`, `Connect "${slot.label}"`); continue; }
      const checkSlot = (b: unknown, p: string, s: SlotDef): ResolvedBinding | null => {
        const parsed = typeof b === 'string' || (b && typeof b === 'object' && 'value' in (b as object)) ? b as Binding : null;
        if (!parsed) { error(p, 'Invalid binding'); return null; }
        const r = resolveBinding(parsed, p);
        if (!r) return null;
        const ty = r.kind === 'node' ? typeOf(r, p, id) : r.kind === 'var' ? varType(vars.get(r.var)!.kind) : constType(r.value);
        if (ty && !s.accepts.includes(ty.kind)) error(p, `"${s.label}" accepts ${s.accepts.join(' or ')}, but this connection is ${describeType(ty)}`);
        if (r.kind === 'node') usedNodes.add(r.node);
        slotTypes[s.name] = ty;
        return r;
      };
      if (slot.multi) {
        const list = Array.isArray(given) ? given : [given];
        if (list.length < 1 || list.length > slot.multi) error(`${path}.${slot.name}`, `Connect 1–${slot.multi} to "${slot.label}"`);
        cc.slots[slot.name] = list.map((b, k) => checkSlot(b, `${path}.${slot.name}.${k}`, slot)).filter((x): x is ResolvedBinding => !!x);
      } else {
        const r = checkSlot(given, `${path}.${slot.name}`, slot);
        if (r) cc.slots[slot.name] = r;
      }
    }
    // Field parameters refer to the table in their slot.
    for (const d of ct.params) {
      if ((d.kind !== 'field' && d.kind !== 'fields') || !d.of || config[d.name] === undefined) continue;
      const t = slotTypes[d.of];
      if (!t || t.kind !== 'table') continue;
      for (const name of (Array.isArray(config[d.name]) ? config[d.name] : [config[d.name]]) as string[]) {
        const f = t.fields.find(x => x.name === name);
        if (!f) error(`${path}.${d.name}`, `Unknown field "${name}"`);
        else if (d.numeric && !isNumericField(f)) error(`${path}.${d.name}`, `"${name}" is not numeric`);
      }
    }
    if ((ct.type === 'line' || ct.type === 'area')) {
      const hasSeries = cc.slots.series !== undefined, hasRows = cc.slots.rows !== undefined;
      if (hasSeries === hasRows) error(path, 'Connect either series or a table, not both');
      if (hasRows && (!config.x || !config.y)) error(path, 'Choose the x and y fields for the table');
    }
    // Controls.
    if (ct.controls) {
      const v = vars.get(config.var as string);
      if (!v) error(`${path}.var`, `Unknown variable "${String(config.var)}"`);
      else if (!v.input) error(`${path}.var`, `"${v.id}" is internal state; controls edit input variables only (use a button event)`);
      else if (!ct.controls.includes(v.kind)) error(`${path}.var`, `${ct.label} cannot edit a ${v.kind} variable`);
      else if (ct.type === 'slider' && (v.min === undefined || v.max === undefined)) error(`${path}.var`, `Sliders need "${v.id}" to have a minimum and a maximum`);
      else if (ct.type === 'select' && !v.options && !cc.slots.options) error(`${path}.var`, `Give "${v.id}" options, or connect an options table`);
      if (ct.type === 'select' && cc.slots.options && (!config.valueField || !config.labelField)) error(path, 'Choose the value and label fields of the options table');
    }
    if (ct.type === 'button' && !events.has(config.event as string)) error(`${path}.event`, `Unknown event "${String(config.event)}"`);
    if (ct.type === 'progress' && typeof config.min === 'number' && typeof config.max === 'number' && config.min >= config.max) error(`${path}.max`, 'Maximum must exceed minimum');
    if (ct.type === 'text') {
      // {{$var}}, {{@node}} (its first scalar output) or {{@node.port}} (a scalar output by name).
      for (const m of String(config.text ?? '').matchAll(/\{\{\s*([@$])([A-Za-z][A-Za-z0-9_]*)(?:\.([A-Za-z][A-Za-z0-9_]*))?\s*\}\}/g)) {
        const ref = `${m[1]}${m[2]}${m[3] ? `.${m[3]}` : ''}`;
        const outs = m[1] === '@' ? nodes.get(m[2]!)?.outputs : undefined;
        if (m[1] === '$' ? !vars.has(m[2]!) || !!m[3] : m[3] ? !outs?.[m[3]] || !['number', 'text', 'boolean'].includes(outs[m[3]]!.kind) : !refTypes.has(m[2]!)) error(`${path}.text`, `Unknown ${m[1] === '$' ? 'variable' : 'value'} "${ref}"`);
        else { cc.refs.push(`${m[1]}${m[2]}`); if (m[1] === '@') usedNodes.add(m[2]!); }
      }
    }
    // Visibility.
    if (c.visibleWhen !== undefined) {
      if (typeof c.visibleWhen !== 'string' || !c.visibleWhen.trim()) error(`${path}.visibleWhen`, 'Visibility must be a formula');
      else try {
        const ast = parse(c.visibleWhen);
        const ty = checkExprIn(ast, `${path}.visibleWhen`, undefined);
        if (ty !== 'boolean' && ty !== 'null') error(`${path}.visibleWhen`, `Visibility must be true/false, got ${ty}`);
        refsIn(ast, {refs: usedNodes, vars: new Set()});
        cc.visible = ast;
      } catch (err) { if (err instanceof ExprError) error(`${path}.visibleWhen`, err.message, {pos: err.pos}); else throw err; }
    }
    // Children.
    if (ct.container === 'children') {
      const kids = c.children;
      if (kids !== undefined && !Array.isArray(kids)) error(`${path}.children`, 'Children must be a list');
      cc.children = ((kids ?? []) as unknown[]).map((k, i) => compileComponent(k, `${path}.children.${i}`, depth + 1)).filter((x): x is CompiledComponent => !!x);
    } else if (ct.container === 'tabs') {
      const tabs = c.tabs;
      if (!Array.isArray(tabs) || tabs.length < 1 || tabs.length > 8) error(`${path}.tabs`, 'Tabs need 1–8 tabs');
      else cc.tabs = tabs.map((t, i) => {
        const tab = t as {label?: unknown; children?: unknown};
        if (typeof tab.label !== 'string' || !tab.label.trim() || tab.label.length > 40) error(`${path}.tabs.${i}.label`, 'Each tab needs a label (max 40)');
        return {label: String(tab.label ?? ''), children: (Array.isArray(tab.children) ? tab.children : []).map((k, j) => compileComponent(k, `${path}.tabs.${i}.children.${j}`, depth + 1)).filter((x): x is CompiledComponent => !!x)};
      });
    } else if (c.children !== undefined || c.tabs !== undefined) error(path, `${ct.label} cannot contain other components`);
    return cc;
  }
  const ui = compileComponent(spec.ui, 'ui', 1);
  if (ui && ui.type.group !== 'layout') error('ui.type', 'The root component must be a layout (grid, container, section or tabs)');

  // Event `set` expressions and conditions keep their referenced nodes in use.
  for (const acts of events.values()) for (const a of acts) if ('set' in a) refsIn(a.to, {refs: usedNodes, vars: new Set()});
  const used = new Set<string>();
  const mark = (id: string) => { if (used.has(id)) return; used.add(id); for (const d of nodes.get(id)?.deps ?? []) mark(d); };
  for (const id of usedNodes) mark(id);
  for (const id of order) if (!used.has(id)) warn(nodes.get(id)!.path, `"${id}" is not used by any component`, {node: id});

  return {
    spec, ok: !diagnostics.some(d => d.severity === 'error'), diagnostics, order, nodes, dependents, readers, vars, ui, components, events, limits,
    stats: {nodes: nodes.size, components: components.size, graphDepth: graphDepth + (nodes.size ? 1 : 0), uiDepth, stateBytes},
  };
}

/** Expands module references (pinned versions, already fetched) and compiles the result. Errors
 *  inside a module are reported on the module node, with the module's internal path in the message. */
export function compileWithModules(spec: SpecV3, modules: ModuleSet = new Map(), probe = false): CompiledApp {
  const x = expandModules(spec, modules, probe);
  if (x.spec === spec) return compileApp(spec);
  const app = compileApp(x.spec);
  // Unused-node suggestions inside a module are about the module's design, not this app.
  const diagnostics = [...x.issues, ...app.diagnostics.filter(d => !(d.severity === 'warning' && d.node && x.owner.has(d.node))).map(d => remapDiagnostic(d, x))];
  return {...app, spec, diagnostics, ok: !diagnostics.some(d => d.severity === 'error'), modules: x.uses, owner: x.owner};
}

/** Semantic check of a module definition (already structurally parsed): compiles it inside a probe
 *  app whose inputs carry their declared types. Returns error diagnostics, phrased for the module. */
export function checkModule(def: ModuleDefinition, modules: ModuleSet = new Map()): Diagnostic[] {
  if (def.kind === 'layout') {
    const app = compileApp(parseSpecV3({type: 'foundry', version: 3, title: def.title, description: 'Module check', author: 'FOUNDRY', theme: 'mint', ui: def.ui}));
    // Layout modules are inserted without bindings, so only structure errors matter.
    return app.diagnostics.filter(d => d.severity === 'error' && !/Unknown (node|variable)|bind|needs a/.test(d.message));
  }
  const all = new Map(modules); all.set('probe@1', def);
  const spec = parseSpecV3({type: 'foundry', version: 3, title: def.title, description: 'Module check', author: 'FOUNDRY', theme: 'mint',
    graph: [{id: 'm', type: 'module', inputs: {}, config: {module: 'probe', version: 1}}],
    ui: {type: 'grid', id: 'root', children: def.kind === 'fragment' ? [{type: 'module_view', id: 'view', node: 'm'}] : []}});
  return compileWithModules(spec, all, true).diagnostics.filter(d => d.severity === 'error')
    .map(d => ({...d, path: 'module', message: d.message.replace(/^In module "[^"]*" \(probe@1\) at /, '')}));
}

/** Validates (structure) and compiles (semantics). Throws SpecError for structural problems. */
export function compileSpecV3(raw: unknown): CompiledApp {
  return compileApp(parseSpecV3(raw));
}

export function assertApp(app: CompiledApp): CompiledApp {
  const errors = app.diagnostics.filter(d => d.severity === 'error');
  if (errors.length) throw new AppCompileError(errors);
  return app;
}

export const categoryLabel = CATEGORY_LABEL;
export type {PortDef, ParamDesc, PortKind};
export {varPortKind};
