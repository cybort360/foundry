// Reusable modules: validated transformations, Market Objects, application fragments and layouts
// that creators save once and reference by pinned version.
//
// A graph module is used through a node {type: "module", config: {module, version}, inputs: {...}}.
// Before compilation the reference is *expanded* into ordinary nodes: every internal id is prefixed
// with the module node's id, each declared input port becomes a typed `module_port` node, and the
// app's references to the module node are rewritten to the module's declared outputs. Execution
// therefore needs no new machinery and every limit (nodes, depth, rows, time) still applies to
// the expanded graph. Modules cannot read application variables, cannot reference themselves
// (directly or through other modules), nest at most MODULE_LIMITS.maxDepth levels deep, and a
// published app pins exact versions so it can never change underneath its viewers.
//
// Layout modules hold presentation only (no data bindings); the studio inserts them as copies.
import * as z from 'zod/mini';
import {choice, list, text, parseWith, SpecError} from '../spec/common.ts';
import {canonicalJson} from '../spec/index.ts';
import {IDENT_RE, nodeSpec, objectSpec, type NodeSpec, type SpecV3} from './spec.ts';
import {NODE_TYPES} from './nodes.ts';
import type {Diagnostic} from './compile.ts';

export const MODULE_KINDS = ['transform', 'object', 'fragment', 'layout'] as const;
export type ModuleKind = (typeof MODULE_KINDS)[number];
export const MODULE_LIMITS = {maxDepth: 3, maxModules: 12, maxPorts: 6, maxOutputs: 8} as const;
export const MODULE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const PORT_KINDS = ['table', 'series', 'ohlcv', 'number', 'boolean', 'text'] as const;
const FIELD_TYPES = ['money', 'percentage', 'ratio', 'quantity', 'text', 'boolean', 'timestamp'] as const;

const ident = (name: string) => z.string({error: `Invalid ${name}`}).check(z.regex(IDENT_RE, {error: `Invalid ${name}: use letters, digits and _ (max 32)`}));
const portSpec = z.object({
  name: ident('port name'), label: text('port label', 60), kind: choice(PORT_KINDS, 'port kind'),
  /** Table ports: the fields the module needs (any extra fields pass through). */
  fields: z.optional(z.array(z.object({name: ident('field name'), label: text('field label', 60), type: choice(FIELD_TYPES, 'field type'), unit: z._default(z.string().check(z.maxLength(12)), '')})).check(z.maxLength(40))),
  unit: z._default(z.string().check(z.maxLength(12)), ''),
});
const outputSpec = z.object({
  name: ident('output name'), label: text('output label', 60),
  from: z.string().check(z.regex(/^[A-Za-z][A-Za-z0-9_]{0,31}(\.[A-Za-z][A-Za-z0-9_]{0,31})?$/, {error: 'An output must name a node or node.port'})),
});

export const moduleDefinition = z.object({
  format: z.literal('foundry-module', {error: 'Not a FOUNDRY module'}),
  formatVersion: z.literal(1, {error: 'Unsupported module format version'}),
  kind: choice(MODULE_KINDS, 'module kind'),
  title: text('module title', 60),
  description: z._default(z.string().check(z.maxLength(300)), ''),
  ports: z._default(list(portSpec, 'ports', MODULE_LIMITS.maxPorts), []),
  sources: z._default(list(nodeSpec, 'sources', 8), []),
  objects: z._default(list(objectSpec, 'objects', 4), []),
  graph: z._default(list(nodeSpec, 'nodes', 40), []),
  outputs: z._default(list(outputSpec, 'outputs', MODULE_LIMITS.maxOutputs), []),
  /** Fragments: components bound to the module's own nodes. Layouts: presentation only. */
  ui: z.optional(z.record(z.string(), z.unknown())),
}, {error: 'Module definition required'});
export type ModuleDefinition = z.output<typeof moduleDefinition>;
export type ModuleDefinitionInput = z.input<typeof moduleDefinition>;
export type ModulePort = ModuleDefinition['ports'][number];

export const parseModule = (raw: unknown): ModuleDefinition => {
  const def = parseWith(moduleDefinition, raw);
  const issues: {path: string; message: string}[] = [];
  const bad = (path: string, message: string) => issues.push({path, message});
  if (def.kind === 'layout') {
    if (def.graph.length || def.sources.length || def.objects.length || def.ports.length || def.outputs.length) bad('kind', 'Layout modules hold components only');
    if (!def.ui) bad('ui', 'A layout module needs components');
  } else {
    if (!def.outputs.length) bad('outputs', 'Declare at least one output');
    if (def.kind !== 'fragment' && def.ui) bad('ui', 'Only fragments and layouts contain components');
    if (def.kind === 'fragment' && !def.ui) bad('ui', 'A fragment needs components');
  }
  const ids = new Set<string>();
  for (const [section, list] of [['sources', def.sources], ['objects', def.objects], ['graph', def.graph]] as const) list.forEach((n, i) => {
    if (n.id === 'in') bad(`${section}.${i}.id`, '"in" is reserved for module inputs');
    if (ids.has(n.id)) bad(`${section}.${i}.id`, `Duplicate id "${n.id}"`);
    ids.add(n.id);
  });
  const names = new Set<string>();
  def.ports.forEach((p, i) => { if (names.has(p.name)) bad(`ports.${i}.name`, `Duplicate port "${p.name}"`); names.add(p.name); if (p.kind === 'table' && !p.fields?.length) bad(`ports.${i}.fields`, 'Table inputs must declare the fields the module uses'); });
  def.outputs.forEach((o, i) => { if (!ids.has(o.from.split('.')[0]!)) bad(`outputs.${i}.from`, `Unknown node "${o.from.split('.')[0]}"`); });
  if (issues.length) throw new SpecError(issues);
  return def;
};

export const moduleHash = (def: ModuleDefinition) => canonicalJson(def);
export interface ModuleRef { id: string; version: number }
export const refKey = (r: ModuleRef) => `${r.id}@${r.version}`;
export type ModuleSet = ReadonlyMap<string, ModuleDefinition>;

export class ModuleError extends Error {}

/** Module references in a list of nodes (an app's graph or a module's). */
export function moduleRefs(nodes: readonly {type: string; config?: Record<string, unknown>}[]): ModuleRef[] {
  return nodes.filter(n => n.type === 'module').flatMap(n => {
    const id = n.config?.module, version = n.config?.version;
    return typeof id === 'string' && MODULE_ID_RE.test(id) && Number.isInteger(version) && (version as number) >= 1 ? [{id, version: version as number}] : [];
  });
}

/** Fetches every module an app (or module) references, transitively, rejecting cycles, excessive
 *  nesting and too many modules. `self` is the id of the module being validated, if any. */
export async function resolveModules(nodes: readonly NodeSpec[], fetch: (ref: ModuleRef) => Promise<unknown>, self?: string): Promise<Map<string, ModuleDefinition>> {
  const set = new Map<string, ModuleDefinition>();
  async function visit(refs: ModuleRef[], stack: string[]) {
    for (const r of refs) {
      if (stack.includes(r.id)) throw new ModuleError(`Module cycle: ${[...stack, r.id].join(' → ')}. A module cannot use itself, directly or through other modules.`);
      if (stack.length - (self ? 1 : 0) >= MODULE_LIMITS.maxDepth) throw new ModuleError(`Modules are nested more than ${MODULE_LIMITS.maxDepth} levels deep`);
      const key = refKey(r);
      let def = set.get(key);
      if (!def) {
        if (set.size >= MODULE_LIMITS.maxModules) throw new ModuleError(`An application can use at most ${MODULE_LIMITS.maxModules} module versions`);
        const raw = await fetch(r);
        if (raw === undefined || raw === null) throw new ModuleError(`Module ${key} does not exist`);
        try { def = parseModule(raw); } catch (e) { throw new ModuleError(`Module ${key} is invalid: ${e instanceof Error ? e.message : String(e)}`); }
        set.set(key, def);
      }
      await visit(moduleRefs(def.graph), [...stack, r.id]);
    }
  }
  await visit(moduleRefs(nodes), self ? [self] : []);
  return set;
}

// ── Expansion ──────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
export interface ModuleUse {
  /** The module node's id in the application. */
  id: string; ref: ModuleRef; def: ModuleDefinition; path: string;
  /** Output name → rewritten binding in the expanded graph. */
  outputs: Map<string, string>;
  /** Port name → id of its module_port node. */
  ports: Map<string, string>;
  /** Every expanded node id (ports, sources, objects, nodes). */
  nodes: string[];
}
export type Remap = {from: string; to: string; note: string; whole?: boolean};
export interface Expansion {
  spec: SpecV3;
  uses: Map<string, ModuleUse>;
  issues: Diagnostic[];
  /** Expanded-spec path prefix → original path, and a message prefix (for module internals). */
  remap: Remap[];
  /** Expanded node id → the application node it belongs to. */
  owner: Map<string, string>;
}

const BINDING_RE = /^(\$?)([A-Za-z][A-Za-z0-9_]*)(?:\.([A-Za-z][A-Za-z0-9_]*))?$/;
const mapBinding = (b: unknown, f: (head: string, port: string | undefined, isVar: boolean) => string): unknown => {
  if (typeof b !== 'string') return Array.isArray(b) ? b.map(x => mapBinding(x, f)) : b;
  const m = BINDING_RE.exec(b);
  return m ? f(m[2]!, m[3], m[1] === '$') : b;
};
const mapRefs = (expr: string, f: (name: string) => string) => expr.replace(/@([A-Za-z][A-Za-z0-9_]*)/g, (_, n: string) => `@${f(n)}`);
const exprParams = (type: string) => (NODE_TYPES.get(type)?.params ?? []).filter(p => p.kind === 'expr').map(p => p.name);
const bindableParams = (type: string) => (NODE_TYPES.get(type)?.params ?? []).filter(p => p.kind === 'bindable').map(p => p.name);

/** Rewrites one application or module graph, expanding module nodes recursively. */
function expandList(nodes: readonly NodeSpec[], basePath: string, prefix: string, modules: ModuleSet, out: {probe?: boolean; sources: NodeSpec[]; objects: SpecV3['objects']; graph: NodeSpec[]; issues: Diagnostic[]; uses: Map<string, ModuleUse>; remap: Expansion['remap']; owner: Map<string, string>; ui: Map<string, Obj>}, depth: number, ownerId: string | null): void {
  for (const [i, n] of nodes.entries()) {
    if (n.type !== 'module') continue;
    // Nested modules report on the outermost module node the creator placed.
    const path = depth === 1 ? `${basePath}.${i}` : basePath, appId = prefix + n.id, owner = ownerId ?? appId;
    const ref = moduleRefs([n])[0];
    if (!ref) { out.issues.push({severity: 'error', path: `${path}.config`, message: 'A module node needs config.module (id) and config.version (number)', node: owner}); continue; }
    const def = modules.get(refKey(ref));
    if (!def) { out.issues.push({severity: 'error', path: `${path}.config`, message: `Module ${refKey(ref)} is not available`, node: owner}); continue; }
    if (def.kind === 'layout') { out.issues.push({severity: 'error', path: `${path}.config`, message: `"${def.title}" is a layout module; insert it from the component library instead`, node: owner}); continue; }
    if (depth > MODULE_LIMITS.maxDepth) { out.issues.push({severity: 'error', path, message: `Modules are nested more than ${MODULE_LIMITS.maxDepth} levels deep`, node: owner}); continue; }
    const p = `${appId}__`, internal = new Set([...def.sources, ...def.objects, ...def.graph].map(x => x.id));
    const tooLong = [...internal, ...def.ports.map(x => `in_${x.name}`)].find(x => (p + x).length > 32);
    if (tooLong) { out.issues.push({severity: 'error', path: `${path}.id`, message: `Module ids become too long ("${p}${tooLong}"); use a shorter node id`, node: owner}); continue; }
    const use: ModuleUse = {id: appId, ref, def, path, outputs: new Map(), ports: new Map(), nodes: []};
    out.uses.set(appId, use);
    const note = `In module "${def.title}" (${refKey(ref)}) at `;
    for (const k of Object.keys(n.inputs)) if (!def.ports.some(x => x.name === k)) out.issues.push({severity: 'error', path: `${path}.inputs.${k}`, message: `Module "${def.title}" has no input "${k}" (inputs: ${def.ports.map(x => x.name).join(', ') || 'none'})`, node: owner});
    // Input ports.
    for (const port of def.ports) {
      const id = `${p}in_${port.name}`, given = n.inputs[port.name];
      if (given === undefined && !(out.probe && depth === 1)) out.issues.push({severity: 'error', path: `${path}.inputs.${port.name}`, message: `Connect module input "${port.label}"`, node: owner});
      out.remap.push({from: `graph.${out.graph.length}`, to: `${path}.inputs.${port.name}`, note: '', whole: true});
      out.graph.push({id, type: 'module_port', inputs: given === undefined ? {} : {value: given as never}, config: {kind: port.kind, ...(port.fields ? {fields: port.fields} : {}), unit: port.unit, label: port.label}});
      use.ports.set(port.name, id); use.nodes.push(id); out.owner.set(id, owner);
    }
    const inner = (head: string, port: string | undefined, isVar: boolean): string => {
      if (isVar) { out.issues.push({severity: 'error', path, message: `Module "${def.title}" cannot read application variables ($${head}); expose an input instead`, node: owner}); return `$${head}`; }
      if (head === 'in' && port) return use.ports.get(port) ?? `${p}in_${port}`;
      const nestedUse = out.uses.get(`${p}${head}`);
      if (nestedUse) return (port ? nestedUse.outputs.get(port) : nestedUse.outputs.get(nestedUse.def.outputs[0]!.name)) ?? `${p}${head}${port ? `.${port}` : ''}`;
      return internal.has(head) ? `${p}${head}${port ? `.${port}` : ''}` : `${head}${port ? `.${port}` : ''}`;
    };
    const rewrite = (x: NodeSpec, section: string, k: number): NodeSpec => {
      const config: Obj = {...x.config};
      for (const e of exprParams(x.type)) if (typeof config[e] === 'string') {
        if (/\$[A-Za-z]/.test(config[e] as string)) out.issues.push({severity: 'error', path, message: `${note}${section}.${k}.config.${e}: modules cannot read application variables; expose an input instead`, node: owner});
        config[e] = mapRefs(config[e] as string, r => internal.has(r) ? `${p}${r}` : r);
      }
      for (const b of bindableParams(x.type)) if (typeof config[b] === 'string' && (config[b] as string).startsWith('$')) out.issues.push({severity: 'error', path, message: `${note}${section}.${k}.config.${b}: modules cannot read application variables`, node: owner});
      return {...x, id: `${p}${x.id}`, inputs: Object.fromEntries(Object.entries(x.inputs).map(([k2, v]) => [k2, mapBinding(v, inner)])) as NodeSpec['inputs'], config};
    };
    def.sources.forEach((s, k) => { out.remap.push({from: `sources.${out.sources.length}`, to: path, note: `${note}sources.${k}`}); const r = rewrite(s, 'sources', k); out.sources.push(r); use.nodes.push(r.id); out.owner.set(r.id, owner); });
    def.objects.forEach((o, k) => { out.remap.push({from: `objects.${out.objects.length}`, to: path, note: `${note}objects.${k}`}); out.objects.push({...o, id: `${p}${o.id}`}); use.nodes.push(`${p}${o.id}`); out.owner.set(`${p}${o.id}`, owner); });
    // Nested modules first (their outputs are referenced by this module's nodes).
    // Their inputs are bound inside this module ("in.x", sibling nodes), so rewrite those first.
    if (def.graph.some(x => x.type === 'module')) {
      const nested = def.graph.map(x => x.type === 'module' ? {...x, inputs: Object.fromEntries(Object.entries(x.inputs).map(([k2, v]) => [k2, mapBinding(v, inner)])) as NodeSpec['inputs']} : x);
      expandList(nested, path, p, modules, out, depth + 1, owner);
    }
    def.graph.forEach((g, k) => {
      if (g.type === 'module') return;
      out.remap.push({from: `graph.${out.graph.length}`, to: path, note: `${note}graph.${k}`});
      const r = rewrite(g, 'graph', k);
      out.graph.push(r); use.nodes.push(r.id); out.owner.set(r.id, owner);
    });
    for (const o of def.outputs) use.outputs.set(o.name, mapBinding(o.from, inner) as string);
    if (def.ui) out.ui.set(appId, prefixUi(def.ui, `${n.id}__`, inner));
  }
}

/** Prefixes component ids and rewrites bindings and @refs of a module's component subtree. */
function prefixUi(ui: Obj, prefix: string, inner: (head: string, port: string | undefined, isVar: boolean) => string): Obj {
  const walk = (c: Obj): Obj => {
    const out: Obj = {};
    for (const [k, v] of Object.entries(c)) {
      if (k === 'id') out[k] = `${prefix}${String(v)}`.slice(0, 32);
      else if (k === 'children') out[k] = (v as Obj[]).map(walk);
      else if (k === 'tabs') out[k] = (v as {label: string; children?: Obj[]}[]).map(t => ({...t, children: (t.children ?? []).map(walk)}));
      else if (k === 'type' || k === 'style' || k === 'title' || k === 'caption' || k === 'label' || k === 'span') out[k] = v;
      else if (k === 'visibleWhen' || k === 'text') out[k] = typeof v === 'string' ? mapRefs(v, r => inner(r, undefined, false)) : v;
      else out[k] = mapBinding(v, inner);
    }
    return out;
  };
  return walk(ui);
}

/** Expands every module node of an application. Never throws: problems become diagnostics. */
/** `probe` (module validation only) leaves the outermost module's inputs unbound: they are then
 *  checked as their declared types. */
export function expandModules(spec: SpecV3, modules: ModuleSet = new Map(), probe = false): Expansion {
  const out = {probe, sources: [] as NodeSpec[], objects: [] as SpecV3['objects'], graph: [] as NodeSpec[], issues: [] as Diagnostic[], uses: new Map<string, ModuleUse>(), remap: [] as Expansion['remap'], owner: new Map<string, string>(), ui: new Map<string, Obj>()};
  if (!spec.graph.some(n => n.type === 'module') && !hasModuleView(spec.ui)) return {spec, uses: out.uses, issues: [], remap: [], owner: out.owner};
  // Original nodes keep their indices; expanded nodes are appended after them.
  const graph = spec.graph.filter(n => n.type !== 'module');
  const indexMap = new Map<number, number>();
  spec.graph.forEach((n, i) => { if (n.type !== 'module') indexMap.set(i, indexMap.size); });
  expandList(spec.graph, 'graph', '', modules, out, 1, null);
  const remap: Expansion['remap'] = [...indexMap].filter(([a, b]) => a !== b).map(([a, b]) => ({from: `graph.${b}`, to: `graph.${a}`, note: ''}));
  const shift = (r: Expansion['remap'][number]) => {
    const [sec, idx] = r.from.split('.');
    const base = sec === 'graph' ? graph.length : sec === 'sources' ? spec.sources.length : spec.objects.length;
    return {...r, from: `${sec}.${base + Number(idx)}`};
  };
  remap.push(...out.remap.map(shift));
  // References from the application to a module node go to its outputs.
  const outputOf = (head: string, port: string | undefined): string | null => {
    const use = out.uses.get(head);
    if (!use) return null;
    if (!port) return use.outputs.get(use.def.outputs[0]!.name) ?? null;
    return use.outputs.get(port) ?? null;
  };
  const appBinding = (head: string, port: string | undefined, isVar: boolean): string => {
    if (isVar) return `$${head}`;
    const o = outputOf(head, port);
    if (o) return o;
    if (out.uses.has(head)) return `${head}.${port}`; // unknown output: the compiler reports it
    return `${head}${port ? `.${port}` : ''}`;
  };
  const refTarget = (name: string) => { const o = outputOf(name, undefined); return o ? o.split('.')[0]! : name; };
  const fixNode = (n: NodeSpec): NodeSpec => {
    const config: Obj = {...n.config};
    for (const e of exprParams(n.type)) if (typeof config[e] === 'string') config[e] = mapRefs(config[e] as string, refTarget);
    return {...n, inputs: Object.fromEntries(Object.entries(n.inputs).map(([k, v]) => [k, mapBinding(v, appBinding)])) as NodeSpec['inputs'], config};
  };
  const fixUi = (c: unknown, path: string): unknown => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return c;
    const o = c as Obj;
    if (o.type === 'module_view') {
      const node = String(o.node ?? ''), ui = out.ui.get(node);
      if (!ui) { out.issues.push({severity: 'error', path: `${path}.node`, message: out.uses.has(node) ? `Module "${out.uses.get(node)!.def.title}" has no components to show` : `Unknown module node "${node}"`}); return {type: 'container', id: o.id, children: []}; }
      remap.push({from: `${path}.children.0`, to: path, note: `In module "${out.uses.get(node)!.def.title}" at ui`});
      return {type: 'container', id: o.id, ...(o.title ? {title: o.title} : {}), ...(o.style ? {style: o.style} : {}), ...(o.span ? {span: o.span} : {}), ...(o.visibleWhen ? {visibleWhen: o.visibleWhen} : {}), children: [fixUi(ui, `${path}.children.0`)]};
    }
    const r: Obj = {};
    for (const [k, v] of Object.entries(o)) {
      if (k === 'children') r[k] = (v as unknown[]).map((x, i) => fixUi(x, `${path}.children.${i}`));
      else if (k === 'tabs') r[k] = (v as {children?: unknown[]}[]).map((t, ti) => ({...t, children: (t.children ?? []).map((x, i) => fixUi(x, `${path}.tabs.${ti}.children.${i}`))}));
      else if (['type', 'id', 'style', 'title', 'caption', 'label', 'span', 'var', 'event'].includes(k)) r[k] = v;
      else if (k === 'visibleWhen' || k === 'text') r[k] = typeof v === 'string' ? mapRefs(v, refTarget) : v;
      else r[k] = mapBinding(v, appBinding);
    }
    return r;
  };
  const expanded: SpecV3 = {
    ...spec,
    sources: [...spec.sources.map(fixNode), ...out.sources],
    objects: [...spec.objects, ...out.objects],
    graph: [...graph.map(fixNode), ...out.graph.map(fixNode)],
    conditions: spec.conditions.map(c => ({...c, when: mapRefs(c.when, refTarget)})),
    events: spec.events.map(e => ({...e, actions: e.actions.map(a => 'set' in a ? {...a, to: mapRefs(a.to, refTarget)} : a)})),
    ui: fixUi(spec.ui, 'ui') as Obj,
  };
  return {spec: expanded, uses: out.uses, issues: out.issues, remap, owner: out.owner};
}

function hasModuleView(ui: unknown): boolean {
  if (!ui || typeof ui !== 'object') return false;
  const o = ui as Obj;
  return o.type === 'module_view' || ((o.children as unknown[] | undefined) ?? []).some(hasModuleView) || ((o.tabs as {children?: unknown[]}[] | undefined) ?? []).some(t => (t.children ?? []).some(hasModuleView));
}

/** Maps a diagnostic on the expanded spec back to the path the creator wrote. */
export function remapDiagnostic(d: Diagnostic, x: Pick<Expansion, 'remap' | 'owner'>): Diagnostic {
  let best: Expansion['remap'][number] | null = null;
  for (const r of x.remap) if ((d.path === r.from || d.path.startsWith(`${r.from}.`)) && (!best || r.from.length > best.from.length)) best = r;
  const node = d.node ? x.owner.get(d.node) ?? d.node : undefined;
  if (!best) return node ? {...d, node} : d;
  const rest = d.path.slice(best.from.length);
  return {...d, path: best.note || best.whole ? best.to : best.to + rest, message: best.note ? `${best.note}${rest}: ${d.message}` : d.message, ...(node ? {node} : {})};
}
