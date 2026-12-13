// Version comparison, capability summaries and credential scanning for published applications.
// Pure functions over v3 specifications, shared by the server and the browser.
import {diffSpecs, type SpecChange} from '../spec/diff.ts';
import type {SpecV3} from './spec.ts';

type Obj = Record<string, unknown>;
type NodeLike = {id: string; type: string; inputs?: Record<string, unknown>; config?: Obj};

/** Config keys whose values are formulas: changes to them are reported as calculation changes. */
const FORMULA_KEYS = new Set(['expr', 'where', 'when', 'to', 'weights', 'fn', 'op', 'field', 'by', 'method', 'interval', 'window']);

export interface Connection { from: string; to: string; port: string }
export interface VersionComparison {
  nodes: {added: string[]; removed: string[]; changed: string[]};
  connections: {added: Connection[]; removed: Connection[]};
  calculations: {node: string; key: string; before: unknown; after: unknown}[];
  sources: {added: string[]; removed: string[]; changed: string[]};
  components: {added: string[]; removed: string[]; changed: string[]};
  inputs: {added: string[]; removed: string[]; changed: string[]};
  /** Everything else (title, description, theme, layout, permissions, …). */
  settings: SpecChange[];
  total: number;
}

/** Edges of the dependency graph: every node input bound to another node (variables excluded). */
export function connections(spec: SpecV3): Connection[] {
  const out: Connection[] = [];
  for (const n of [...spec.sources, ...spec.graph] as NodeLike[]) {
    for (const [port, b] of Object.entries(n.inputs ?? {})) {
      for (const one of Array.isArray(b) ? b : [b]) {
        if (typeof one === 'string' && !one.startsWith('$')) out.push({from: one.split('.')[0]!, to: n.id, port});
      }
    }
  }
  return out;
}

function walk(c: unknown, f: (c: Obj) => void) {
  if (!c || typeof c !== 'object') return;
  f(c as Obj);
  for (const kid of ((c as Obj).children ?? []) as unknown[]) walk(kid, f);
  for (const tab of ((c as Obj).tabs ?? []) as {children?: unknown[]}[]) for (const kid of tab.children ?? []) walk(kid, f);
}
const componentMap = (spec: SpecV3) => { const m = new Map<string, Obj>(); walk(spec.ui, c => { if (typeof c.id === 'string') m.set(c.id, c); }); return m; };
const shallow = (c: Obj) => JSON.stringify(Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'children' && k !== 'tabs')));

function setDiff<T>(before: Map<string, T>, after: Map<string, T>, same: (a: T, b: T) => boolean) {
  return {
    added: [...after.keys()].filter(k => !before.has(k)),
    removed: [...before.keys()].filter(k => !after.has(k)),
    changed: [...after.keys()].filter(k => before.has(k) && !same(before.get(k)!, after.get(k)!)),
  };
}

/** What changed between two versions, grouped the way creators think about an application. */
export function compareVersions(before: SpecV3, after: SpecV3): VersionComparison {
  const nodes = (s: SpecV3) => new Map((s.graph as NodeLike[]).map(n => [n.id, n]));
  const srcs = (s: SpecV3) => new Map((s.sources as NodeLike[]).map(n => [n.id, n]));
  const json = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const nb = nodes(before), na = nodes(after);
  const calculations: VersionComparison['calculations'] = [];
  for (const [id, n] of na) {
    const o = nb.get(id);
    if (!o) continue;
    for (const key of new Set([...Object.keys(o.config ?? {}), ...Object.keys(n.config ?? {})])) {
      if (FORMULA_KEYS.has(key) && !json(o.config?.[key], n.config?.[key])) calculations.push({node: id, key, before: o.config?.[key] ?? null, after: n.config?.[key] ?? null});
    }
  }
  const edge = (c: Connection) => `${c.from}→${c.to}.${c.port}`;
  const eb = new Map(connections(before).map(c => [edge(c), c])), ea = new Map(connections(after).map(c => [edge(c), c]));
  const inputs = (s: SpecV3) => new Map(s.inputs.map(i => [i.id, i]));
  const settings = diffSpecs(strip(before), strip(after));
  const out: VersionComparison = {
    nodes: setDiff(nb, na, (a, b) => a.type === b.type && json(a.config, b.config)),
    connections: {added: [...ea.values()].filter(c => !eb.has(edge(c))), removed: [...eb.values()].filter(c => !ea.has(edge(c)))},
    calculations,
    sources: setDiff(srcs(before), srcs(after), json),
    components: setDiff(componentMap(before), componentMap(after), (a, b) => shallow(a) === shallow(b)),
    inputs: setDiff(inputs(before), inputs(after), json),
    settings,
    total: 0,
  };
  out.total = out.nodes.added.length + out.nodes.removed.length + out.nodes.changed.length + out.connections.added.length + out.connections.removed.length
    + out.sources.added.length + out.sources.removed.length + out.sources.changed.length + out.components.added.length + out.components.removed.length
    + out.components.changed.length + out.inputs.added.length + out.inputs.removed.length + out.inputs.changed.length + settings.length;
  return out;
}
const strip = (s: SpecV3): Obj => { const {graph: _g, sources: _s, ui: _u, inputs: _i, canvas: _c, ...rest} = s as unknown as Obj; return rest; };

export interface Capabilities {
  sources: {id: string; type: string}[];
  dataTypes: string[];
  nodes: number;
  nodeTypes: string[];
  components: number;
  componentTypes: string[];
  inputs: number;
  interactive: boolean;
  charts: boolean;
  walletAddress: boolean;
  modules: number;
}

/** A summary of what an application does, stored with each published version. */
export function capabilities(spec: SpecV3): Capabilities {
  const comps = [...componentMap(spec).values()];
  const types = [...new Set(comps.map(c => String(c.type)))].sort();
  const nodeTypes = [...new Set((spec.graph as NodeLike[]).map(n => n.type))].sort();
  return {
    sources: (spec.sources as NodeLike[]).map(s => ({id: s.id, type: s.type})),
    dataTypes: [...new Set((spec.sources as NodeLike[]).map(s => s.type))].sort(),
    nodes: spec.graph.length, nodeTypes,
    components: comps.length, componentTypes: types,
    inputs: spec.inputs.length,
    interactive: spec.inputs.length > 0 || types.some(t => ['slider', 'select', 'toggle', 'number_input', 'button'].includes(t)),
    charts: types.some(t => ['line', 'area', 'bar', 'candlestick', 'scatter'].includes(t)),
    walletAddress: spec.permissions.wallet === 'address',
    modules: nodeTypes.filter(t => t === 'module').length,
  };
}

const SECRET_PATTERNS: [string, RegExp][] = [
  ['CoinGecko API key', /\bCG-[A-Za-z0-9]{16,}\b/],
  ['API key or token', /\b(?:sk|pk|rk)[-_](?:live|test)?[-_]?[A-Za-z0-9]{16,}\b/],
  ['Bearer token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/i],
  ['Private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Credential in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ['Solana secret key (byte array)', /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/],
  ['Labelled secret', /\b(?:api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token)\b\s*[:=]\s*\S{8,}/i],
];

/** Finds strings that look like credentials anywhere in a specification. Returns JSON paths. */
export function findSecrets(value: unknown, path = ''): {path: string; kind: string}[] {
  if (typeof value === 'string') {
    for (const [kind, re] of SECRET_PATTERNS) if (re.test(value)) return [{path: path || '(root)', kind}];
    return [];
  }
  if (Array.isArray(value)) {
    if (value.length === 64 && value.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) return [{path, kind: 'Solana secret key (byte array)'}];
    return value.flatMap((v, i) => findSecrets(v, `${path}[${i}]`));
  }
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => findSecrets(v, path ? `${path}.${k}` : k));
  return [];
}
