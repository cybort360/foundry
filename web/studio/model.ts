// Studio model: pure operations on a v3 specification. Every editor in the studio (logic canvas,
// design canvas, hierarchy, properties, keyboard shortcuts) changes the app only through these
// functions, so the result is always an ordinary specification the runtime compiles and runs.
// No DOM here: the same operations are unit-tested in Node.
import {parseSpecV3, type SpecV3} from '../../src/core/app/spec.ts';
import {asV3, validateStoredSpec} from '../../src/core/app/index.ts';
import type {CompiledApp} from '../../src/core/app/compile.ts';
import {NODE_TYPES} from '../../src/core/app/nodes.ts';
import {COMPONENT_TYPES} from '../../src/core/app/components.ts';
import type {ParamDesc} from '../../src/core/app/params.ts';
import {varPortKind, type PortKind, type TypeInfo} from '../../src/core/app/types.ts';
import type {FieldSpec} from '../../src/core/market/values.ts';

export type Obj = Record<string, unknown>;
export type Spec = SpecV3 & Obj;
export type NodeSection = 'sources' | 'graph' | 'objects';
export interface PortRef { node: string; port: string }

// ── Paths ───────────────────────────────────────────────────────────────────
export function getPath(obj: unknown, path: string): unknown { return path.split('.').reduce<unknown>((o, k) => (o as Obj | undefined)?.[k], obj); }
export function setPath(obj: unknown, path: string, value: unknown) {
  const parts = path.split('.');
  let o = obj as Obj;
  for (const [i, p] of parts.slice(0, -1).entries()) { if (o[p] === undefined || o[p] === null) o[p] = /^\d+$/.test(parts[i + 1]!) ? [] : {}; o = o[p] as Obj; }
  const last = parts.at(-1)!;
  if (value === undefined) { if (Array.isArray(o) && /^\d+$/.test(last)) o.splice(Number(last), 1); else delete o[last]; } else o[last] = value;
}

export const blankSpec = (author: string): Spec => parseSpecV3({
  type: 'foundry', version: 3, title: 'Untitled application', description: 'My market-powered application', author: author.slice(0, 40) || 'Independent creator', theme: 'mint',
  ui: {type: 'grid', id: 'root', columns: 2, children: []},
}) as Spec;

// ── Ids ─────────────────────────────────────────────────────────────────────
export const nodeList = (spec: Spec) => [...spec.sources.map(n => ({...n, section: 'sources' as const})), ...spec.objects.map(n => ({...n, type: 'object', inputs: {}, config: {} as Obj, section: 'objects' as const})), ...spec.graph.map(n => ({...n, section: 'graph' as const}))];
export function walkComponents(c: Obj | undefined, f: (c: Obj, parent: Obj | null, list: Obj[] | null, index: number, path: string) => void, path = 'ui', parent: Obj | null = null, list: Obj[] | null = null, index = 0) {
  if (!c) return;
  f(c, parent, list, index, path);
  ((c.children ?? []) as Obj[]).forEach((k, i) => walkComponents(k, f, `${path}.children.${i}`, c, c.children as Obj[], i));
  ((c.tabs ?? []) as {children?: Obj[]}[]).forEach((t, ti) => (t.children ?? []).forEach((k, i) => walkComponents(k, f, `${path}.tabs.${ti}.children.${i}`, c, t.children!, i)));
}
export function componentIds(spec: Spec): Set<string> { const s = new Set<string>(); walkComponents(spec.ui as Obj, c => s.add(String(c.id))); return s; }
export function allIds(spec: Spec): Set<string> {
  return new Set([...spec.sources, ...spec.graph, ...spec.conditions, ...spec.objects].map(n => n.id).concat([...spec.inputs, ...spec.state].map(v => v.id)));
}
export function uniqueId(prefix: string, used: Set<string>): string {
  const base = prefix.replace(/[^A-Za-z0-9_]/g, '').replace(/^[^A-Za-z]+/, '') || 'item';
  for (let i = 1; ; i++) if (!used.has(`${base}${i}`)) return `${base}${i}`;
}
export interface Found { c: Obj; parent: Obj | null; list: Obj[] | null; index: number; path: string }
export function findComponent(spec: Spec, id: string): Found | null {
  let found: Found | null = null;
  walkComponents(spec.ui as Obj, (c, parent, list, index, path) => { if (!found && c.id === id) found = {c, parent, list, index, path}; });
  return found;
}
export function locateNode(spec: Spec, id: string): {section: NodeSection | 'conditions'; index: number; path: string} | null {
  for (const section of ['sources', 'objects', 'graph', 'conditions'] as const) {
    const index = (spec[section] as {id: string}[]).findIndex(n => n.id === id);
    if (index >= 0) return {section, index, path: `${section}.${index}`};
  }
  return null;
}

// ── Types of outputs (from the last successful compile) ───────────────────────
export function outputType(app: CompiledApp | null, binding: unknown): TypeInfo | undefined {
  if (!app || typeof binding !== 'string' || binding.startsWith('$')) return undefined;
  const [id, port] = binding.split('.');
  const use = app.modules?.get(id!);
  if (use) { const target = use.outputs.get(port ?? use.def.outputs[0]?.name ?? ''); return target ? outputType(app, target) : undefined; }
  const n = app.nodes.get(id!);
  if (!n) return undefined;
  return port ? n.outputs[port] : Object.keys(n.outputs).length === 1 ? Object.values(n.outputs)[0] : n.outputs.rows ?? n.outputs.value;
}
export const fieldsOf = (app: CompiledApp | null, b: unknown): readonly FieldSpec[] => { const t = outputType(app, b); return t?.kind === 'table' ? t.fields : []; };
/** Binding string for one output of a node: the bare id when the node has a single output. */
export const bindingFor = (app: CompiledApp | null, node: string, port: string) => {
  const outs = app?.nodes.get(node)?.outputs;
  return !outs || Object.keys(outs).length <= 1 ? node : `${node}.${port}`;
};
const lastOutput = (app: CompiledApp | null, kinds: readonly PortKind[]): string | undefined => {
  if (!app) return undefined;
  // Module nodes expose their declared outputs, never their internal nodes.
  const owned = app.owner ?? new Map<string, string>();
  const latest = app.order.at(-1);
  const lastModule = latest && owned.has(latest) ? app.modules?.get(owned.get(latest)!) : undefined;
  if (lastModule) for (const o of lastModule.def.outputs) {
    const [nid, port] = lastModule.outputs.get(o.name)!.split('.');
    const outs = app.nodes.get(nid!)?.outputs ?? {}, t = port ? outs[port] : Object.values(outs)[0];
    if (t && kinds.includes(t.kind)) return `${lastModule.id}.${o.name}`;
  }
  for (const id of [...app.order].reverse()) {
    if (owned.has(id)) continue;
    const outs = Object.entries(app.nodes.get(id)!.outputs), m = outs.find(([, t]) => kinds.includes(t.kind));
    if (m) return outs.length === 1 ? id : `${id}.${m[0]}`;
  }
  return undefined;
};

function defaults(spec: Spec, app: CompiledApp | null, params: readonly ParamDesc[], inputs: Obj): Obj {
  const config: Obj = {};
  for (const d of params) {
    if (d.default !== undefined || !d.required) continue;
    const fields = d.of ? fieldsOf(app, inputs[d.of]) : [];
    const numeric = fields.filter(f => !['text', 'boolean', 'timestamp'].includes(f.type));
    if (d.kind === 'field' && d.of) config[d.name] = (d.numeric ? numeric : fields)[0]?.name;
    else if (d.kind === 'field' && d.name === 'var') config[d.name] = spec.inputs[0]?.id;
    else if (d.kind === 'field') config[d.name] = uniqueId(d.name === 'as' ? 'field' : d.name, new Set(fields.map(f => f.name)));
    else if (d.kind === 'fields') config[d.name] = fields.slice(0, 3).map(f => f.name);
    else if (d.kind === 'expr') config[d.name] = d.scope === 'row' && numeric[0] ? (d.name === 'where' ? `${numeric[0].name} >= 0` : numeric[0].name) : '1';
    else if (d.kind === 'text') config[d.name] = 'New';
    else if (d.kind === 'numbers') config[d.name] = [1];
  }
  return Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined));
}

// ── Graph nodes ─────────────────────────────────────────────────────────────
/** Adds a node, connecting required inputs to the most recent compatible output (or `connectFrom`). */
export function addNode(spec: Spec, app: CompiledApp | null, type: string, opts: {config?: Obj; at?: {x: number; y: number}; connectFrom?: string} = {}): string {
  const t = NODE_TYPES.get(type);
  if (!t || t.hidden) throw new Error(`Unknown node type "${type}"`);
  const inputs: Obj = {};
  for (const port of t.inputs) {
    if (port.optional) continue;
    const fromType = opts.connectFrom ? outputType(app, opts.connectFrom) : undefined;
    const b = opts.connectFrom && fromType && port.accepts.includes(fromType.kind) ? opts.connectFrom : port.accepts.includes('table') ? lastOutput(app, ['table']) : lastOutput(app, port.accepts);
    // A threshold starts as a constant the creator can replace with a control.
    if (port.name === 'threshold' && port.accepts.includes('number')) inputs[port.name] = {value: 0};
    if (port.name === 'start' && port.accepts.includes('number')) inputs[port.name] = {value: 100};
    else if (b) inputs[port.name] = port.multi ? [b] : b;
  }
  const id = uniqueId(type.replace(/^data\./, '').replace(/_(\w)/g, (_, c: string) => c.toUpperCase()), allIds(spec));
  const node = {id, type, inputs, config: {...defaults(spec, app, t.params, inputs), ...opts.config}};
  (t.category === 'data' ? spec.sources : spec.graph).push(node as never);
  if (opts.at) setPosition(spec, id, opts.at);
  return id;
}
export function addModuleNode(spec: Spec, ref: {id: string; version: number}, title: string): string {
  const id = uniqueId(title.toLowerCase().replace(/[^a-z]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase()).slice(0, 12) || 'module', allIds(spec));
  spec.graph.push({id, type: 'module', inputs: {}, config: {module: ref.id, version: ref.version}} as never);
  return id;
}

/** Upstream node ids of every node (port bindings and @references in configuration). */
export function upstream(spec: Spec): Map<string, Set<string>> {
  const ids = new Set([...spec.sources, ...spec.graph, ...spec.objects, ...spec.conditions].map(n => n.id));
  const out = new Map<string, Set<string>>();
  for (const n of [...spec.sources, ...spec.graph] as {id: string; inputs: Obj; config: Obj}[]) {
    const deps = new Set<string>();
    const visit = (v: unknown) => {
      if (typeof v === 'string') { const head = v.split('.')[0]!; if (!v.startsWith('$') && ids.has(head)) deps.add(head); for (const m of v.matchAll(/@([A-Za-z][A-Za-z0-9_]*)/g)) if (ids.has(m[1]!)) deps.add(m[1]!); }
      else if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === 'object') Object.values(v).forEach(visit);
    };
    visit(n.inputs); for (const v of Object.values(n.config ?? {})) if (typeof v === 'string' && v.includes('@')) visit(v);
    out.set(n.id, deps);
  }
  return out;
}
/** Would connecting `source` → `target` create a cycle (including a self-loop)? */
export function wouldCycle(spec: Spec, source: string, target: string): boolean {
  if (source === target) return true;
  const up = upstream(spec), seen = new Set<string>(), stack = [source];
  while (stack.length) {
    const n = stack.pop()!;
    if (n === target) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const d of up.get(n) ?? []) stack.push(d);
  }
  return false;
}

/** Accepted kinds of a node input port (module nodes: their declared ports, if known). */
export function portAccepts(spec: Spec, ref: PortRef): {accepts: readonly PortKind[]; multi?: number} | null {
  const loc = locateNode(spec, ref.node);
  if (!loc || loc.section === 'conditions' || loc.section === 'objects') return null;
  const n = spec[loc.section][loc.index] as {type: string};
  const p = NODE_TYPES.get(n.type)?.inputs.find(x => x.name === ref.port);
  return p ? {accepts: p.accepts, ...(p.multi ? {multi: p.multi} : {})} : null;
}

export type ConnectResult = {ok: true} | {ok: false; reason: string};
/** Connects an output (node binding or $variable) to an input port, after type and cycle checks.
 *  `kind` is the source's type when known (variables: from their declaration). */
export function connect(spec: Spec, app: CompiledApp | null, source: string, target: PortRef, check: {accepts?: readonly PortKind[]} = {}): ConnectResult {
  const loc = locateNode(spec, target.node);
  if (!loc || loc.section === 'conditions' || loc.section === 'objects') return {ok: false, reason: `Unknown node "${target.node}"`};
  const node = spec[loc.section][loc.index] as {type: string; inputs: Obj};
  const def = portAccepts(spec, target);
  const accepts = check.accepts ?? def?.accepts;
  let kind: PortKind | undefined;
  if (source.startsWith('$')) {
    const v = [...spec.inputs, ...spec.state].find(x => x.id === source.slice(1));
    if (!v) return {ok: false, reason: `Unknown variable ${source}`};
    kind = varPortKind(v.kind);
  } else {
    if (wouldCycle(spec, source.split('.')[0]!, target.node)) return {ok: false, reason: 'That connection would create a cycle'};
    kind = outputType(app, source)?.kind;
  }
  if (accepts && kind && !accepts.includes(kind)) return {ok: false, reason: `${target.port} accepts ${accepts.join(' / ')}, not ${kind}`};
  if (def?.multi) {
    const list = Array.isArray(node.inputs[target.port]) ? [...node.inputs[target.port] as string[]] : node.inputs[target.port] ? [node.inputs[target.port] as string] : [];
    if (list.includes(source)) return {ok: true};
    if (list.length >= def.multi) return {ok: false, reason: `${target.port} takes at most ${def.multi} connections`};
    node.inputs[target.port] = [...list, source];
  } else node.inputs[target.port] = source;
  return {ok: true};
}
export function disconnect(spec: Spec, target: PortRef, source?: string) {
  const loc = locateNode(spec, target.node);
  if (!loc || loc.section === 'conditions' || loc.section === 'objects') return;
  const node = spec[loc.section][loc.index] as {inputs: Obj};
  const cur = node.inputs[target.port];
  if (Array.isArray(cur) && source !== undefined) { const next = cur.filter(b => b !== source); if (next.length) node.inputs[target.port] = next; else delete node.inputs[target.port]; }
  else delete node.inputs[target.port];
}

/** Removes nodes or variables and clears every binding that pointed at them. */
export function removeItems(spec: Spec, ids: Iterable<string>) {
  const gone = new Set(ids);
  for (const k of ['sources', 'graph', 'objects', 'conditions', 'inputs', 'state'] as const) (spec as Obj)[k] = (spec[k] as {id: string}[]).filter(n => !gone.has(n.id));
  const refersTo = (b: unknown) => typeof b === 'string' && (gone.has(b.split('.')[0]!) || b.startsWith('$') && gone.has(b.slice(1)));
  for (const n of [...spec.sources, ...spec.graph] as {inputs: Obj}[]) for (const [k, b] of Object.entries(n.inputs)) {
    if (Array.isArray(b)) { const next = b.filter(x => !refersTo(x)); if (next.length) n.inputs[k] = next; else delete n.inputs[k]; }
    else if (refersTo(b)) delete n.inputs[k];
  }
  walkComponents(spec.ui as Obj, c => {
    const t = COMPONENT_TYPES.get(String(c.type));
    for (const s of t?.slots ?? []) { const b = c[s.name]; if (Array.isArray(b)) { const next = b.filter(x => !refersTo(x)); if (next.length) c[s.name] = next; else delete c[s.name]; } else if (refersTo(b)) delete c[s.name]; }
    if (typeof c.var === 'string' && gone.has(c.var)) delete c.var;
    if (c.type === 'module_view' && typeof c.node === 'string' && gone.has(c.node)) delete c.node;
  });
  if (spec.canvas) {
    for (const id of gone) delete spec.canvas.nodes[id];
    spec.canvas.groups = spec.canvas.groups.map(g => ({...g, nodes: g.nodes.filter(n => !gone.has(n))})).filter(g => g.nodes.length);
  }
}

/** Copies nodes; bindings between copied nodes point at the copies. Returns the new ids. */
export function duplicateNodes(spec: Spec, ids: string[]): string[] {
  const used = allIds(spec), map = new Map<string, string>();
  for (const id of ids) if (locateNode(spec, id)) { const n = uniqueId(id.replace(/\d+$/, ''), used); used.add(n); map.set(id, n); }
  const remap = (v: unknown): unknown => typeof v === 'string' ? (map.has(v.split('.')[0]!) && !v.startsWith('$') ? [map.get(v.split('.')[0]!)!, ...v.split('.').slice(1)].join('.') : v) : Array.isArray(v) ? v.map(remap) : v;
  for (const [from, to] of map) {
    const loc = locateNode(spec, from)!;
    const copy = structuredClone((spec[loc.section] as Obj[])[loc.index]!) as Obj;
    copy.id = to;
    if (copy.inputs) copy.inputs = Object.fromEntries(Object.entries(copy.inputs as Obj).map(([k, v]) => [k, remap(v)]));
    (spec[loc.section] as Obj[]).push(copy);
    const pos = spec.canvas?.nodes[from];
    if (pos) setPosition(spec, to, {x: pos.x + 40, y: pos.y + 40});
  }
  return [...map.values()];
}

// ── Canvas layout and groups (presentation only) ─────────────────────────────
export function setPosition(spec: Spec, id: string, p: {x: number; y: number}) {
  spec.canvas ??= {nodes: {}, groups: []};
  spec.canvas.nodes[id] = {x: Math.round(Math.max(-100000, Math.min(100000, p.x))), y: Math.round(Math.max(-100000, Math.min(100000, p.y)))};
}
/** Positions for every canvas item: saved ones, else columns by dependency depth. */
export function layout(spec: Spec, items: {id: string; depth: number}[]): Map<string, {x: number; y: number}> {
  const out = new Map<string, {x: number; y: number}>(), rows = new Map<number, number>();
  for (const it of items) {
    const saved = spec.canvas?.nodes[it.id];
    if (saved) { out.set(it.id, saved); continue; }
    const r = rows.get(it.depth) ?? 0;
    rows.set(it.depth, r + 1);
    out.set(it.id, {x: 40 + it.depth * 250, y: 40 + r * 170}); // 200 px nodes + 50 px for the edges
  }
  return out;
}
export function group(spec: Spec, ids: string[], label = 'Group'): string | null {
  const members = ids.filter(id => locateNode(spec, id) || [...spec.inputs, ...spec.state].some(v => v.id === id));
  if (members.length < 2) return null;
  spec.canvas ??= {nodes: {}, groups: []};
  if (spec.canvas.groups.length >= 16) return null;
  // A node belongs to at most one group.
  spec.canvas.groups = spec.canvas.groups.map(g => ({...g, nodes: g.nodes.filter(n => !members.includes(n))})).filter(g => g.nodes.length);
  const id = uniqueId('group', new Set(spec.canvas.groups.map(g => g.id)));
  spec.canvas.groups.push({id, label: label.slice(0, 40), nodes: members.slice(0, 80), tone: 'muted'});
  return id;
}
export function ungroup(spec: Spec, ids: string[]) {
  if (!spec.canvas) return;
  spec.canvas.groups = spec.canvas.groups.filter(g => !ids.includes(g.id) && !g.nodes.some(n => ids.includes(n)));
}

// ── Components ──────────────────────────────────────────────────────────────
const CONTROL_VAR: Record<string, Obj> = {
  slider: {kind: 'number', initial: 0, min: 0, max: 100, step: 1},
  number_input: {kind: 'number', initial: 0, min: 0, max: 1000000, step: 1},
  toggle: {kind: 'boolean', initial: false},
  text_input: {kind: 'text', initial: ''},
  dropdown: {kind: 'choice', initial: 'a', options: [{value: 'a', label: 'Option A'}, {value: 'b', label: 'Option B'}]},
};
/** Adds a component inside `parentId` (default: the root) at `index` (default: the end). Controls
 *  get a new input variable when none of the right kind is free. Data slots bind to the latest
 *  compatible output. Returns the new component id. */
export function addComponent(spec: Spec, app: CompiledApp | null, type: string, parentId?: string, index?: number): string {
  const t = COMPONENT_TYPES.get(type);
  if (!t) throw new Error(`Unknown component "${type}"`);
  const used = componentIds(spec);
  const c: Obj = {type, id: uniqueId(type.replace(/_(\w)/g, (_, x: string) => x.toUpperCase()), used)};
  for (const s of t.slots) { if (s.optional && type !== 'line' && type !== 'area') continue; const b = s.accepts.includes('table') ? lastOutput(app, ['table']) : lastOutput(app, s.accepts); if (b) c[s.name] = s.multi ? [b] : b; if (type === 'line' || type === 'area') break; }
  Object.assign(c, defaults(spec, app, t.params, c));
  if (t.params.some(d => d.name === 'title')) c.title = t.label;
  if (t.controls) {
    const bound = new Set<string>(); walkComponents(spec.ui as Obj, x => { if (typeof x.var === 'string') bound.add(x.var); });
    const free = spec.inputs.find(v => t.controls!.includes(v.kind) && !bound.has(v.id));
    if (free) c.var = free.id;
    else if (CONTROL_VAR[type]) {
      const id = uniqueId(type === 'slider' ? 'threshold' : type === 'toggle' ? 'enabled' : type === 'dropdown' ? 'choice' : 'value', allIds(spec));
      spec.inputs.push({id, label: type === 'slider' ? 'Threshold' : t.label, ...CONTROL_VAR[type]} as never);
      c.var = id;
    }
  }
  if (type === 'button') { c.label = 'Reset'; if (!spec.events.length) spec.events.push({id: 'reset', actions: [{reset: 'all'}]} as never); c.event = spec.events[0]!.id; }
  if (t.container === 'tabs') c.tabs = [{label: 'First', children: []}, {label: 'Second', children: []}];
  else if (t.container) c.children = [];
  insertComponent(spec, c, parentId, index);
  return String(c.id);
}
/** Inserts a layout-module copy (its ids made unique). */
export function insertFragment(spec: Spec, ui: Obj, parentId?: string, index?: number): string {
  const used = componentIds(spec), copy = structuredClone(ui);
  walkComponents(copy, c => { const id = uniqueId(String(c.id).replace(/\d+$/, ''), used); used.add(id); c.id = id; });
  insertComponent(spec, copy, parentId, index);
  return String(copy.id);
}
function containerList(target: Obj): Obj[] | null {
  const t = COMPONENT_TYPES.get(String(target.type));
  if (t?.container === 'tabs') { const tabs = (target.tabs ??= [{label: 'Tab', children: []}]) as {children?: Obj[]}[]; return (tabs[0]!.children ??= []); }
  if (t?.container) return (target.children ??= []) as Obj[];
  return null;
}
function insertComponent(spec: Spec, c: Obj, parentId?: string, index?: number) {
  const parent = parentId ? findComponent(spec, parentId)?.c : spec.ui as Obj;
  const list = parent ? containerList(parent) : null;
  const target = list ?? containerList(spec.ui as Obj)!;
  target.splice(index === undefined ? target.length : Math.max(0, Math.min(index, target.length)), 0, c);
}
export const isContainer = (c: Obj) => !!COMPONENT_TYPES.get(String(c.type))?.container;
/** Moves a component into another container (never into itself or a descendant). */
export function moveComponent(spec: Spec, id: string, parentId: string, index: number): boolean {
  const f = findComponent(spec, id), dest = findComponent(spec, parentId);
  if (!f || !f.list || !dest || !isContainer(dest.c)) return false;
  let inside = false; walkComponents(f.c, c => { if (c.id === parentId) inside = true; });
  if (inside) return false;
  const destList = containerList(dest.c)!;
  f.list.splice(f.index, 1);
  const adjusted = destList === f.list && index > f.index ? index - 1 : index;
  destList.splice(Math.max(0, Math.min(adjusted, destList.length)), 0, f.c);
  return true;
}
export function removeComponent(spec: Spec, id: string): boolean {
  const f = findComponent(spec, id);
  if (!f?.list) return false;
  f.list.splice(f.index, 1);
  return true;
}
export function duplicateComponent(spec: Spec, id: string): string | null {
  const f = findComponent(spec, id);
  if (!f?.list) return null;
  const used = componentIds(spec), copy = structuredClone(f.c);
  walkComponents(copy, c => { const n = uniqueId(String(c.id).replace(/\d+$/, ''), used); used.add(n); c.id = n; });
  f.list.splice(f.index + 1, 0, copy);
  return String(copy.id);
}
/** Hierarchy moves for keyboard and buttons. */
export function nudgeComponent(spec: Spec, id: string, dir: 'up' | 'down' | 'in' | 'out'): boolean {
  const f = findComponent(spec, id);
  if (!f?.list || !f.parent) return false;
  if (dir === 'up' || dir === 'down') {
    const j = f.index + (dir === 'up' ? -1 : 1);
    if (j < 0 || j >= f.list.length) return false;
    [f.list[f.index], f.list[j]] = [f.list[j]!, f.list[f.index]!];
    return true;
  }
  if (dir === 'in') {
    const prev = f.list[f.index - 1];
    if (!prev || !isContainer(prev)) return false;
    return moveComponent(spec, id, String(prev.id), containerList(prev)!.length);
  }
  const gp = findComponent(spec, String(f.parent.id));
  if (!gp?.parent) return false;
  return moveComponent(spec, id, String(gp.parent.id), gp.index + 1);
}

/** Binds a control's variable to a node input ("connect the slider to the filter threshold"). The
 *  variable's range is widened to cover the input's current constant value, which it replaces. */
/** A readable slider range covering observed values (e.g. 0 – 1,000,000 step 10,000). */
export function fitRange(values: readonly number[]): {min: number; max: number; step: number} | null {
  const xs = values.filter(Number.isFinite);
  if (!xs.length) return null;
  const hi = Math.max(...xs), lo = Math.min(0, ...xs);
  if (hi <= lo) return null;
  const mag = 10 ** Math.floor(Math.log10(hi - lo));
  const clean = (x: number) => Number(x.toPrecision(12));
  const max = clean(Math.ceil(hi / mag) * mag), min = lo < 0 ? clean(Math.floor(lo / mag) * mag) : 0;
  return {min, max, step: mag / 10 >= 1 ? mag / 10 : Number((mag / 10).toPrecision(1))};
}
/** Field compared by a node input, so a connected control can take its range from the data. */
export function comparedField(spec: Spec, target: PortRef): {rows: unknown; field: string} | null {
  const loc = locateNode(spec, target.node);
  if (!loc || loc.section !== 'graph') return null;
  const n = spec.graph[loc.index] as {type: string; inputs: Obj; config: Obj};
  return n.type === 'filter_compare' && target.port === 'threshold' && typeof n.config.field === 'string' ? {rows: n.inputs.rows, field: n.config.field} : null;
}

export function connectControl(spec: Spec, app: CompiledApp | null, componentId: string, target: PortRef, sample: readonly number[] = []): ConnectResult {
  const f = findComponent(spec, componentId);
  if (!f || typeof f.c.var !== 'string') return {ok: false, reason: 'Choose the control’s variable first'};
  const v = spec.inputs.find(x => x.id === f.c.var);
  const loc = locateNode(spec, target.node);
  const current = loc && loc.section !== 'conditions' && loc.section !== 'objects' ? (spec[loc.section][loc.index] as {inputs: Obj}).inputs[target.port] : undefined;
  const constant = current && typeof current === 'object' && !Array.isArray(current) ? (current as {value?: unknown}).value : undefined;
  const r = connect(spec, app, `$${f.c.var}`, target);
  const range = r.ok && v?.kind === 'number' ? fitRange(sample) : null;
  if (range && v) { Object.assign(v, range); if (typeof v.initial !== 'number' || v.initial < range.min || v.initial > range.max) v.initial = range.min; }
  if (r.ok && v && v.kind === 'number' && typeof constant === 'number' && constant !== 0) {
    v.initial = constant;
    if (v.max !== undefined && constant > v.max) v.max = constant * 2 || 100;
    if (v.min !== undefined && constant < v.min) v.min = constant;
  }
  return r;
}

/** Number-accepting input ports a control can drive, with their current binding. */
export function controllablePorts(spec: Spec, kinds: readonly PortKind[]): {node: string; port: string; label: string; bound: unknown}[] {
  const out: {node: string; port: string; label: string; bound: unknown}[] = [];
  for (const n of [...spec.sources, ...spec.graph] as {id: string; type: string; inputs: Obj}[]) {
    const t = NODE_TYPES.get(n.type);
    for (const p of t?.inputs ?? []) if (!p.multi && p.accepts.some(k => kinds.includes(k)) && !p.accepts.includes('table')) out.push({node: n.id, port: p.name, label: `${n.id} · ${p.label}`, bound: n.inputs[p.name]});
  }
  return out;
}

// ── Renaming ────────────────────────────────────────────────────────────────
export function renameEverywhere(spec: Spec, from: string, to: string, isVar: boolean) {
  const re = isVar ? new RegExp(`\\$${from}\\b`, 'g') : new RegExp(`(^|[^A-Za-z0-9_$])(@?)${from}(?=$|[.\\s)])`, 'g');
  const walk = (x: unknown): unknown => typeof x === 'string' ? (isVar ? x.replace(re, `$${to}`) : x.replace(re, `$1$2${to}`)) : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'id' || k === 'type' ? v : isVar && (k === 'var' || k === 'set' || k === 'toggle') && v === from ? to : walk(v)])) : x;
  for (const k of ['sources', 'graph', 'conditions', 'ui', 'events'] as const) (spec as Obj)[k] = walk(spec[k]);
  if (spec.canvas) {
    if (spec.canvas.nodes[from]) { spec.canvas.nodes[to] = spec.canvas.nodes[from]!; delete spec.canvas.nodes[from]; }
    for (const g of spec.canvas.groups) g.nodes = g.nodes.map(n => n === from ? to : n);
  }
}

// ── Import / export ─────────────────────────────────────────────────────────
export const EXPORT_FORMAT = 'foundry-app';
/** The export envelope holds only the creator's configuration: module references (not copies of
 *  other creators' modules) and no provider data, which the runtime loads when the app runs. */
export function exportEnvelope(spec: Spec): {format: string; formatVersion: 1; exportedAt: string; spec: SpecV3} {
  return {format: EXPORT_FORMAT, formatVersion: 1, exportedAt: new Date().toISOString(), spec: parseSpecV3(spec)};
}
/** Accepts an export envelope or a bare v3 spec; throws SpecError/Error with a readable message. */
export function parseImport(raw: unknown): Spec {
  const o = raw as Obj | null;
  if (!o || typeof o !== 'object') throw new Error('Not a FOUNDRY application file');
  if (o.format !== undefined) {
    if (o.format !== EXPORT_FORMAT) throw new Error(o.format === 'foundry-module' ? 'This is a module file, not an application' : 'Not a FOUNDRY application file');
    if (o.formatVersion !== 1) throw new Error('Unsupported application file version');
    return parseSpecV3(o.spec) as Spec;
  }
  // A bare specification: v3, or an older v1/v2 one upgraded exactly as the player upgrades it.
  return asV3(validateStoredSpec(o)) as Spec;
}

// ── Modules from creator work ────────────────────────────────────────────────
/** Builds a module definition from selected nodes: each distinct outside connection (another node
 *  or a variable) becomes a typed input port; selected nodes used outside (or the last one) become
 *  outputs. Throws with a readable reason when the selection cannot stand alone. */
export function moduleFromSelection(spec: Spec, app: CompiledApp | null, ids: string[], title: string, description = ''): Obj {
  const chosen = new Set(ids.filter(id => locateNode(spec, id) && !spec.conditions.some(c => c.id === id)));
  if (!chosen.size) throw new Error('Select the calculations to save as a module');
  const ports = new Map<string, {name: string; label: string; kind: string; fields?: Obj[]; unit: string}>();
  const portName = (b: string) => {
    if (ports.has(b)) return ports.get(b)!.name;
    const used = new Set([...ports.values()].map(p => p.name));
    const name = uniqueId((b.startsWith('$') ? b.slice(1) : b.replace('.', '_')).replace(/\d+$/, '') || 'input', used).replace(/1$/, '') ;
    const finalName = used.has(name) || name === 'in' ? uniqueId(name, used) : name;
    let kind: string, fields: Obj[] | undefined, unit = '';
    if (b.startsWith('$')) { const v = [...spec.inputs, ...spec.state].find(x => x.id === b.slice(1)); kind = v ? varPortKind(v.kind) : 'number'; }
    else {
      const t = outputType(app, b);
      if (!t) throw new Error(`Fix "${b}" first: its type is unknown`);
      kind = t.kind;
      if (t.kind === 'table') fields = t.fields.slice(0, 40).map(f => ({name: f.name, label: f.label.slice(0, 60), type: f.type, unit: (f.unit ?? '').slice(0, 12)}));
      if (t.kind === 'number') unit = t.unit.slice(0, 12);
    }
    ports.set(b, {name: finalName, label: (b.startsWith('$') ? [...spec.inputs].find(x => x.id === b.slice(1))?.label ?? b : b).slice(0, 60), kind, ...(fields ? {fields} : {}), unit});
    return finalName;
  };
  const rewrite = (v: unknown): unknown => {
    if (typeof v === 'string') { const head = v.startsWith('$') ? null : v.split('.')[0]!; return head && chosen.has(head) ? v : `in.${portName(v)}`; }
    if (Array.isArray(v)) return v.map(rewrite);
    return v;
  };
  const sources: Obj[] = [], graph: Obj[] = [], objects: Obj[] = [];
  for (const id of chosen) {
    const loc = locateNode(spec, id)!;
    const n = structuredClone((spec[loc.section] as Obj[])[loc.index]!);
    const text = JSON.stringify(n.config ?? n.definition ?? {});
    for (const m of text.matchAll(/@([A-Za-z][A-Za-z0-9_]*)/g)) if (!chosen.has(m[1]!)) throw new Error(`"${id}" refers to @${m[1]}, which is not selected`);
    if (/\$[A-Za-z]/.test(text)) throw new Error(`"${id}" reads a variable inside a formula; connect it through an input port instead`);
    if (n.inputs) n.inputs = Object.fromEntries(Object.entries(n.inputs as Obj).map(([k, v]) => [k, rewrite(v)]));
    (loc.section === 'sources' ? sources : loc.section === 'objects' ? objects : graph).push(n);
  }
  if (ports.size > 6) throw new Error('A module can have at most 6 inputs; select fewer or more connected nodes');
  // Outputs: selected nodes read from outside the selection, else the last selected one.
  const usedOutside = new Set<string>();
  const scan = (v: unknown) => { if (typeof v === 'string' && !v.startsWith('$')) { const h = v.split('.')[0]!; if (chosen.has(h)) usedOutside.add(v); } else if (Array.isArray(v)) v.forEach(scan); };
  for (const n of [...spec.sources, ...spec.graph] as {id: string; inputs: Obj}[]) if (!chosen.has(n.id)) Object.values(n.inputs).forEach(scan);
  walkComponents(spec.ui as Obj, c => { for (const s of COMPONENT_TYPES.get(String(c.type))?.slots ?? []) scan(c[s.name]); });
  const last = [...chosen].at(-1)!;
  const outs = usedOutside.size ? [...usedOutside].slice(0, 8) : [last];
  const used = new Set<string>();
  const outputs = outs.map(b => { const name = uniqueId(b.replace('.', '_').replace(/\d+$/, ''), used).replace(/1$/, ''); used.add(name); return {name, label: b.slice(0, 60), from: b}; });
  return {format: 'foundry-module', formatVersion: 1, kind: !graph.length && !sources.length && objects.length ? 'object' : 'transform', title: title.slice(0, 60), description: description.slice(0, 300),
    ports: [...ports.values()], sources, objects, graph, outputs};
}

/** A layout module: a component subtree with every data binding removed (presentation only). */
export function layoutModuleFrom(spec: Spec, componentId: string, title: string): Obj {
  const f = findComponent(spec, componentId);
  if (!f) throw new Error('Select a component to save as a layout');
  const ui = structuredClone(f.c);
  walkComponents(ui, c => {
    for (const s of COMPONENT_TYPES.get(String(c.type))?.slots ?? []) delete c[s.name];
    for (const k of ['var', 'event', 'node', 'visibleWhen']) delete c[k];
    for (const [k, v] of Object.entries(c)) if (typeof v === 'string' && /\{[^}]*\}/.test(v) && k === 'text') c[k] = v.replace(/\{[^}]*\}/g, '…');
  });
  if (!COMPONENT_TYPES.get(String(ui.type))?.container) return {format: 'foundry-module', formatVersion: 1, kind: 'layout', title: title.slice(0, 60), ui: {type: 'grid', id: 'layout', columns: 1, children: [ui]}};
  return {format: 'foundry-module', formatVersion: 1, kind: 'layout', title: title.slice(0, 60), ui};
}
