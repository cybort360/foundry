// Executes a compiled plan. Pure and deterministic: no DOM, no network, no clock, no randomness.
// The output is a plain result model consumed by renderers (HTML today, anything tomorrow).
import type {Cell, MarketRow, Snapshot, SourceId, Unit} from '../types.ts';
import {calc, type Operation} from '../engine.ts';
import {evaluate, type Scope} from '../expr/index.ts';
import type {CompiledPlan, Schema} from '../graph/compile.ts';
import type {InputDef} from '../spec/v2.ts';

export type Row = MarketRow;

export type ViewResult =
  | {id: string; kind: 'metric'; title: string; wide: boolean; value: number | null | Cell; unit: Unit; caption: string}
  | {id: string; kind: 'chart'; title: string; wide: boolean; field: string; unit: Unit; label: string; scaleMax: number; rows: {id: string; name: string; value: number | null}[]}
  | {id: string; kind: 'scatter'; title: string; wide: boolean; x: AxisInfo; y: AxisInfo; points: {id: string; name: string; x: number; y: number}[]; omitted: number}
  | {id: string; kind: 'table'; title: string; wide: boolean; columns: {field: string; label: string; unit: Unit}[]; rows: Row[]; total: number}
  | {id: string; kind: 'text'; title: string; wide: boolean; body: string};

export interface AxisInfo { field: string; label: string; unit: Unit }

export interface SourceProvenance { node: string; source: SourceId; mode: Snapshot['mode']; provider: string; asOf: string | null; scenario?: string; rows: number; rejectedRows?: number }

export interface RunResult {
  views: ViewResult[];
  inputs: Record<string, Cell>;
  /** Scalar outputs and table sizes for every node (powers the provenance inspector). */
  nodes: Record<string, {kind: 'table'; rows: number} | {kind: 'scalar'; value: Cell}>;
  sources: SourceProvenance[];
  primary: {node: string; matched: number; total: number} | null;
  provider: string;
}

export class RuntimeError extends Error { constructor(m: string) { super(m); this.name = 'RuntimeError'; } }

export type SnapshotInput = Snapshot | Partial<Record<SourceId, Snapshot>>;
const isSnapshot = (s: SnapshotInput): s is Snapshot => Array.isArray((s as Snapshot).rows);

/** Coerces user-provided input values to their declared type and range; falls back to defaults. */
export function resolveInputs(defs: InputDef[], given: Record<string, unknown> = {}): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  for (const d of defs) {
    const v = Object.hasOwn(given, d.id) ? given[d.id] : undefined;
    if (d.kind === 'number') {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
      out[d.id] = Number.isFinite(n) && (d.min === undefined || n >= d.min) && (d.max === undefined || n <= d.max) ? n : d.default;
    } else if (d.kind === 'toggle') out[d.id] = typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : d.default;
    else out[d.id] = typeof v === 'string' && d.options.some(o => o.value === v) ? v : d.default;
  }
  return out;
}

function compare(a: Cell | undefined, b: Cell | undefined): number {
  const an = a === null || a === undefined, bn = b === null || b === undefined;
  if (an || bn) return an && bn ? 0 : an ? 1 : -1; // unavailable values always sort last
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

const DEFAULT_COLUMNS = [['name', 'Market', ''], ['price', 'Price', 'USD'], ['change', '24h change', '%'], ['volume', 'Volume', 'USD'], ['liquidity', 'Liquidity', 'USD']] as const;

export function execute(plan: CompiledPlan, snapshots: SnapshotInput, given: Record<string, unknown> = {}): RunResult {
  if (!plan.ok) throw new RuntimeError(plan.diagnostics.find(d => d.severity === 'error')?.message ?? 'Invalid plan');
  const inputs = resolveInputs(plan.inputs, given);
  const tables = new Map<string, Row[]>();
  const refs: Record<string, Cell> = {};
  const nodes: RunResult['nodes'] = {};
  const sources: SourceProvenance[] = [];
  const snapshotFor = (source: SourceId): Snapshot => {
    const s = isSnapshot(snapshots) ? snapshots : snapshots[source];
    if (!s) throw new RuntimeError(`Data source "${source}" is not loaded`);
    return s;
  };

  for (const id of plan.order) {
    const node = plan.nodes.get(id)!;
    const n = node.def;
    const rowsOf = (dep: string) => tables.get(dep) ?? [];
    const scope = (row?: Row): Scope => ({row, inputs, refs});
    switch (n.op) {
      case 'source': {
        const s = snapshotFor(n.source);
        tables.set(id, s.rows);
        sources.push({node: id, source: n.source, mode: s.mode, provider: s.provider, asOf: s.asOf, ...(s.scenario ? {scenario: s.scenario} : {}), rows: s.rows.length, ...(s.rejectedRows ? {rejectedRows: s.rejectedRows} : {})});
        break;
      }
      case 'filter': tables.set(id, rowsOf(n.input).filter(r => evaluate(node.expr!, scope(r)) === true)); break;
      case 'derive': tables.set(id, rowsOf(n.input).map(r => ({...r, [n.field]: evaluate(node.expr!, scope(r))}))); break;
      case 'sort': {
        const dir = n.dir === 'desc' ? -1 : 1;
        tables.set(id, rowsOf(n.input).map((r, i) => [r, i] as const)
          .sort(([a, i], [b, j]) => {
            const an = a[n.by] === null || a[n.by] === undefined, bn = b[n.by] === null || b[n.by] === undefined;
            const c = an || bn ? compare(a[n.by], b[n.by]) : compare(a[n.by], b[n.by]) * dir;
            return c || i - j; // stable
          }).map(([r]) => r));
        break;
      }
      case 'limit': tables.set(id, rowsOf(n.input).slice(0, n.count)); break;
      case 'union': tables.set(id, n.inputs.flatMap(rowsOf)); break;
      case 'aggregate': refs[id] = calc(rowsOf(n.input), n.field, n.fn as Operation); break;
      case 'scalar': refs[id] = evaluate(node.expr!, scope()); break;
    }
    nodes[id] = node.kind === 'table' ? {kind: 'table', rows: tables.get(id)!.length} : {kind: 'scalar', value: refs[id] ?? null};
  }

  const field = (schema: Schema | undefined, f: string) => schema?.get(f) ?? {label: f, unit: '' as Unit};
  const views: ViewResult[] = [];
  for (const {def: v, when} of plan.views) {
    if (when && evaluate(when, {inputs, refs}) !== true) continue;
    const wide = v.width ? v.width === 'full' : v.kind === 'table' || v.kind === 'chart' || v.kind === 'scatter';
    const base = {id: v.id, title: v.title, wide};
    if (v.kind === 'text') { views.push({...base, kind: 'text', body: v.body ?? v.title}); continue; }
    const node = plan.nodes.get(v.node)!;
    if (v.kind === 'metric') {
      const agg = node.def.op === 'aggregate' ? node.def : null;
      views.push({...base, kind: 'metric', value: refs[v.node] ?? null, unit: v.unit ?? node.unit ?? '', caption: v.caption ?? (agg ? (agg.fn === 'count' && agg.field === 'id' ? 'markets counted' : `${agg.fn} · ${field(plan.nodes.get(agg.input)?.schema, agg.field).label}`) : node.label ?? '')});
      continue;
    }
    const rows = tables.get(v.node) ?? [];
    const schema = node.schema;
    if (v.kind === 'chart') {
      const values = rows.map(r => typeof r[v.field] === 'number' ? r[v.field] as number : null);
      const info = field(schema, v.field);
      // Scale over every row (v0.2 behaviour) so bars stay comparable across limits.
      views.push({...base, kind: 'chart', field: v.field, unit: info.unit, label: info.label, scaleMax: Math.max(1, ...values.map(x => Math.abs(x ?? 0))),
        rows: rows.slice(0, v.limit).map((r, i) => ({id: String(r.id), name: String(r.name ?? r.id), value: values[i] ?? null}))});
    } else if (v.kind === 'scatter') {
      const points = rows.flatMap(r => typeof r[v.x] === 'number' && typeof r[v.y] === 'number' ? [{id: String(r.id), name: String(r.name ?? r.id), x: r[v.x] as number, y: r[v.y] as number}] : []);
      views.push({...base, kind: 'scatter', x: {field: v.x, ...field(schema, v.x)}, y: {field: v.y, ...field(schema, v.y)}, points: points.slice(0, 200), omitted: rows.length - Math.min(points.length, 200)});
    } else {
      const columns = v.columns ? v.columns.map(c => ({field: c, label: field(schema, c).label, unit: field(schema, c).unit})) : DEFAULT_COLUMNS.map(([f, label, unit]) => ({field: f, label, unit: unit as Unit}));
      views.push({...base, kind: 'table', columns, rows: rows.slice(0, v.limit), total: rows.length});
    }
  }

  const total = sources.reduce((a, s) => a + s.rows, 0);
  const primary = plan.primary ? {node: plan.primary, matched: tables.get(plan.primary)?.length ?? 0, total} : null;
  const provider = [...new Set(sources.map(s => s.provider))].join(' + ');
  return {views, inputs, nodes, sources, primary, provider};
}
