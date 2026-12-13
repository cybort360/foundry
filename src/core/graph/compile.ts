import type {Cell, Unit} from '../types.ts';
import {metrics, METRIC_IDS} from '../metrics.ts';
import {check, type Expr, parse, ExprError, type ValueType} from '../expr/index.ts';
import type {InputDef, NodeDef, SpecV2, ViewDef} from '../spec/v2.ts';

export interface FieldInfo { type: ValueType; label: string; unit: Unit; derived: boolean }
export type Schema = ReadonlyMap<string, FieldInfo>;

export interface CompiledNode {
  def: NodeDef;
  kind: 'table' | 'scalar';
  /** Upstream node ids (data inputs and `@refs`). */
  deps: string[];
  /** Row schema for table nodes. */
  schema?: Schema;
  /** Parsed expression for filter / derive / scalar nodes. */
  expr?: Expr;
  /** Scalar metadata for display. */
  unit?: Unit;
  label?: string;
}

export interface CompiledView { def: ViewDef; when?: Expr }

export interface GraphDiagnostic {
  severity: 'error' | 'warning';
  /** Location in the spec, e.g. `nodes.2.where` or `views.0.node`. */
  path: string;
  message: string;
  node?: string;
  /** Character offset inside an expression, when applicable. */
  pos?: number;
}

export interface Edge { from: string; to: string; kind: 'data' | 'ref' | 'view' }

export interface CompiledPlan {
  spec: SpecV2;
  /** Topological execution order (dependencies first). */
  order: string[];
  nodes: Map<string, CompiledNode>;
  views: CompiledView[];
  inputs: InputDef[];
  defaults: Record<string, Cell>;
  primary: string | null;
  edges: Edge[];
  diagnostics: GraphDiagnostic[];
  ok: boolean;
}

export const BASE_SCHEMA: Schema = new Map<string, FieldInfo>([
  ['id', {type: 'string', label: 'Identifier', unit: '', derived: false}],
  ['name', {type: 'string', label: 'Market', unit: '', derived: false}],
  ...METRIC_IDS.map(m => [m, {type: 'number' as const, label: metrics[m].label, unit: metrics[m].unit, derived: false}] as const),
]);

const inputType = (i: InputDef): ValueType => i.kind === 'number' ? 'number' : i.kind === 'toggle' ? 'boolean' : 'string';
const dataInputs = (n: NodeDef): string[] => n.op === 'source' || n.op === 'scalar' ? [] : n.op === 'union' ? n.inputs : [n.input];
const exprOf = (n: NodeDef): [string, string] | null => n.op === 'filter' ? ['where', n.where] : n.op === 'derive' || n.op === 'scalar' ? ['expr', n.expr] : null;

function refsIn(e: Expr, out = new Set<string>()): Set<string> {
  if (e.k === 'ref') out.add(e.name);
  else if (e.k === 'unary') refsIn(e.arg, out);
  else if (e.k === 'binary') { refsIn(e.left, out); refsIn(e.right, out); }
  else if (e.k === 'call') e.args.forEach(a => refsIn(a, out));
  return out;
}

/** Compiles a structurally valid v2 spec into an executable, fully type-checked plan. */
export function compile(spec: SpecV2): CompiledPlan {
  const diagnostics: GraphDiagnostic[] = [];
  const error = (path: string, message: string, extra: Partial<GraphDiagnostic> = {}) => diagnostics.push({severity: 'error', path, message, ...extra});

  // Inputs: unique ids, coherent bounds and defaults.
  const inputTypes = new Map<string, ValueType>();
  const defaults: Record<string, Cell> = {};
  spec.inputs.forEach((input, i) => {
    if (inputTypes.has(input.id)) error(`inputs.${i}.id`, `Duplicate input "${input.id}"`);
    inputTypes.set(input.id, inputType(input));
    defaults[input.id] = input.default;
    if (input.kind === 'number') {
      if (input.min !== undefined && input.max !== undefined && input.min > input.max) error(`inputs.${i}.min`, 'Minimum exceeds maximum');
      if ((input.min !== undefined && input.default < input.min) || (input.max !== undefined && input.default > input.max)) error(`inputs.${i}.default`, 'Default is outside the allowed range');
    }
    if (input.kind === 'select' && !input.options.some(o => o.value === input.default)) error(`inputs.${i}.default`, 'Default must be one of the options');
  });

  // Index nodes and parse expressions so `@refs` become graph edges.
  const index = new Map<string, number>();
  const parsed = new Map<string, Expr>();
  spec.nodes.forEach((n, i) => {
    if (index.has(n.id)) error(`nodes.${i}.id`, `Duplicate node id "${n.id}"`, {node: n.id});
    else index.set(n.id, i);
    const source = exprOf(n);
    if (!source) return;
    try { parsed.set(n.id, parse(source[1])); }
    catch (e) { if (e instanceof ExprError) error(`nodes.${i}.${source[0]}`, e.message, {node: n.id, pos: e.pos}); else throw e; }
  });

  const edges: Edge[] = [];
  const deps = new Map<string, string[]>();
  for (const [id, i] of index) {
    const n = spec.nodes[i]!;
    const list: string[] = [];
    for (const d of dataInputs(n)) {
      if (!index.has(d)) error(`nodes.${i}.${n.op === 'union' ? 'inputs' : 'input'}`, `Unknown input node "${d}"`, {node: id});
      else { list.push(d); edges.push({from: d, to: id, kind: 'data'}); }
    }
    const e = parsed.get(id);
    if (e) for (const r of refsIn(e)) {
      if (!index.has(r)) continue; // reported by the type checker as an unknown ref
      if (!list.includes(r)) list.push(r);
      edges.push({from: r, to: id, kind: 'ref'});
    }
    deps.set(id, list);
  }

  // Kahn's algorithm, visiting nodes in declaration order for a deterministic result.
  const indegree = new Map([...deps].map(([id, d]) => [id, d.length]));
  const order: string[] = [];
  const ready = [...index.keys()].filter(id => indegree.get(id) === 0);
  while (ready.length) {
    const id = ready.shift()!;
    order.push(id);
    for (const [other, d] of deps) if (d.includes(id)) {
      const left = indegree.get(other)! - 1;
      indegree.set(other, left);
      if (left === 0) ready.push(other);
    }
  }
  if (order.length < index.size) {
    const stuck = [...index.keys()].filter(id => !order.includes(id));
    for (const id of stuck) error(`nodes.${index.get(id)}`, `Node "${id}" is part of a dependency cycle (${stuck.join(' → ')})`, {node: id});
  }

  // Infer schemas and check expressions in dependency order.
  const nodes = new Map<string, CompiledNode>();
  const scalarTypes = new Map<string, ValueType>();
  const tableSchema = (path: string, nodeId: string, dep: string): Schema | null => {
    const d = nodes.get(dep);
    if (!d) return null;
    if (d.kind !== 'table') { error(path, `"${dep}" is a single value, not a table of markets`, {node: nodeId}); return null; }
    return d.schema!;
  };
  const checkExpr = (path: string, nodeId: string, e: Expr, fields: Schema | undefined, expected?: ValueType[]) => {
    const r = check(e, {fields: fields ? new Map([...fields].map(([k, v]) => [k, v.type])) : undefined, inputs: inputTypes, refs: scalarTypes});
    for (const d of r.errors) error(path, d.message, {node: nodeId, pos: d.pos});
    if (!r.errors.length && expected && !expected.includes(r.type) && r.type !== 'null') error(path, `Must produce ${expected.join(' or ')}, got ${r.type}`, {node: nodeId});
    return r.type;
  };

  for (const id of order) {
    const i = index.get(id)!, n = spec.nodes[i]!, path = `nodes.${i}`;
    const base: CompiledNode = {def: n, kind: 'table', deps: deps.get(id) ?? []};
    const e = parsed.get(id);
    switch (n.op) {
      case 'source': nodes.set(id, {...base, schema: BASE_SCHEMA}); break;
      case 'filter': {
        const schema = tableSchema(`${path}.input`, id, n.input);
        if (schema && e) checkExpr(`${path}.where`, id, e, schema, ['boolean']);
        nodes.set(id, {...base, schema: schema ?? BASE_SCHEMA, ...(e ? {expr: e} : {})});
        break;
      }
      case 'derive': {
        const schema = tableSchema(`${path}.input`, id, n.input);
        let type: ValueType = 'number';
        if (schema?.has(n.field)) error(`${path}.field`, `Field "${n.field}" already exists`, {node: id});
        if (schema && e) type = checkExpr(`${path}.expr`, id, e, schema, ['number', 'boolean', 'string']);
        const next = new Map(schema ?? BASE_SCHEMA);
        next.set(n.field, {type: type === 'null' ? 'number' : type, label: n.label, unit: n.unit, derived: true});
        nodes.set(id, {...base, schema: next, ...(e ? {expr: e} : {})});
        break;
      }
      case 'sort': {
        const schema = tableSchema(`${path}.input`, id, n.input);
        if (schema && !schema.has(n.by)) error(`${path}.by`, `Unknown field "${n.by}"`, {node: id});
        nodes.set(id, {...base, schema: schema ?? BASE_SCHEMA});
        break;
      }
      case 'limit': nodes.set(id, {...base, schema: tableSchema(`${path}.input`, id, n.input) ?? BASE_SCHEMA}); break;
      case 'union': {
        const schemas = n.inputs.map((d, k) => tableSchema(`${path}.inputs.${k}`, id, d)).filter((s): s is Schema => !!s);
        const merged = new Map([...(schemas[0] ?? BASE_SCHEMA)].filter(([k, v]) => schemas.every(s => s.get(k)?.type === v.type)));
        nodes.set(id, {...base, schema: merged});
        break;
      }
      case 'aggregate': {
        const schema = tableSchema(`${path}.input`, id, n.input);
        const field = schema?.get(n.field);
        if (schema && !field) error(`${path}.field`, `Unknown field "${n.field}"`, {node: id});
        else if (field && n.fn !== 'count' && field.type !== 'number') error(`${path}.field`, `Cannot ${n.fn} text field "${n.field}"`, {node: id});
        scalarTypes.set(id, 'number');
        nodes.set(id, {...base, kind: 'scalar', unit: n.fn === 'count' ? '' : field?.unit ?? '', label: `${n.fn} · ${field?.label ?? n.field}`});
        break;
      }
      case 'scalar': {
        const type = e ? checkExpr(`${path}.expr`, id, e, undefined) : 'null';
        scalarTypes.set(id, type === 'null' ? 'number' : type);
        nodes.set(id, {...base, kind: 'scalar', unit: n.unit, label: 'Formula', ...(e ? {expr: e} : {})});
        break;
      }
    }
  }

  // Views: node kinds and fields must match what each view displays.
  const viewIds = new Set<string>();
  const views: CompiledView[] = spec.views.map((v, i) => {
    const path = `views.${i}`;
    if (viewIds.has(v.id)) error(`${path}.id`, `Duplicate view id "${v.id}"`);
    viewIds.add(v.id);
    let when: Expr | undefined;
    if (v.when) {
      try { when = parse(v.when); checkExpr(`${path}.when`, v.id, when, undefined, ['boolean']); }
      catch (e) { if (e instanceof ExprError) error(`${path}.when`, e.message, {pos: e.pos}); else throw e; }
    }
    if (v.kind === 'text') return {def: v, ...(when ? {when} : {})};
    const target = nodes.get(v.node);
    if (!target) { if (!index.has(v.node)) error(`${path}.node`, `Unknown node "${v.node}"`); return {def: v, ...(when ? {when} : {})}; }
    edges.push({from: v.node, to: `view:${v.id}`, kind: 'view'});
    if (v.kind === 'metric') {
      if (target.kind !== 'scalar') error(`${path}.node`, `Metric views need a single value; "${v.node}" is a table. Add an aggregate.`);
    } else if (target.kind !== 'table') error(`${path}.node`, `${v.kind} views need a table; "${v.node}" is a single value`);
    else {
      const schema = target.schema!;
      const numeric = (field: string, key: string) => {
        const f = schema.get(field);
        if (!f) error(`${path}.${key}`, `Unknown field "${field}"`);
        else if (f.type !== 'number') error(`${path}.${key}`, `"${field}" is not numeric`);
      };
      if (v.kind === 'chart') numeric(v.field, 'field');
      if (v.kind === 'scatter') { numeric(v.x, 'x'); numeric(v.y, 'y'); }
      if (v.kind === 'table') v.columns?.forEach((c, k) => { if (!schema.has(c)) error(`${path}.columns.${k}`, `Unknown field "${c}"`); });
    }
    return {def: v, ...(when ? {when} : {})};
  });

  // Footer table: explicit primary, else the first table shown by a view, else the last table node.
  let primary: string | null = spec.primary ?? null;
  if (primary && nodes.get(primary)?.kind !== 'table') { error('primary', `Primary node "${primary}" must be a table`); primary = null; }
  if (!primary) {
    const shown = spec.views.map(v => 'node' in v ? v.node : '').find(id => nodes.get(id)?.kind === 'table');
    primary = shown ?? [...order].reverse().find(id => nodes.get(id)?.kind === 'table') ?? null;
  }

  // Unused nodes are allowed but flagged so creators can tidy their graph.
  const used = new Set(edges.map(e => e.from));
  for (const [id, i] of index) if (!used.has(id) && id !== primary) diagnostics.push({severity: 'warning', path: `nodes.${i}`, message: `Node "${id}" is not used by any view`, node: id});

  return {spec, order, nodes, views, inputs: spec.inputs, defaults, primary, edges, diagnostics, ok: !diagnostics.some(d => d.severity === 'error')};
}

/** Throws a descriptive error when a plan has errors (used at publish time). */
export function assertPlan(plan: CompiledPlan): CompiledPlan {
  const errors = plan.diagnostics.filter(d => d.severity === 'error');
  if (errors.length) throw new GraphError(errors);
  return plan;
}

export class GraphError extends Error {
  readonly diagnostics: GraphDiagnostic[];
  constructor(diagnostics: GraphDiagnostic[]) {
    super(`${diagnostics[0]!.path}: ${diagnostics[0]!.message}`);
    this.name = 'GraphError';
    this.diagnostics = diagnostics;
  }
}
