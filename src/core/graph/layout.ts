// Deterministic layered layout for the dependency-graph diagram (no layout library needed for
// graphs capped at 32 nodes and 12 views). Columns = longest path from a source; views last.
import type {CompiledPlan} from './compile.ts';

export interface LayoutNode { id: string; label: string; sublabel: string; kind: 'source' | 'table' | 'scalar' | 'view'; col: number; row: number; error: boolean }
export interface LayoutEdge { from: string; to: string; kind: 'data' | 'ref' | 'view' }
export interface Layout { nodes: LayoutNode[]; edges: LayoutEdge[]; cols: number; rows: number }

const OP_LABEL: Record<string, string> = {source: 'Source', filter: 'Filter', derive: 'Formula field', sort: 'Sort', limit: 'Limit', union: 'Combine', aggregate: 'Aggregate', scalar: 'Formula'};

export function layoutPlan(plan: CompiledPlan): Layout {
  const errorNodes = new Set(plan.diagnostics.filter(d => d.severity === 'error' && d.node).map(d => d.node!));
  const depth = new Map<string, number>();
  for (const id of plan.order) {
    const n = plan.nodes.get(id)!;
    depth.set(id, n.deps.length ? Math.max(...n.deps.map(d => depth.get(d) ?? 0)) + 1 : 0);
  }
  // Nodes outside the order (cycles) go in column 0 so they remain visible.
  for (const n of plan.spec.nodes) if (!depth.has(n.id)) depth.set(n.id, 0);
  const viewCol = Math.max(0, ...depth.values()) + 1;
  const perCol = new Map<number, number>();
  const place = (col: number) => { const row = perCol.get(col) ?? 0; perCol.set(col, row + 1); return row; };

  const nodes: LayoutNode[] = plan.spec.nodes.map(n => {
    const c = plan.nodes.get(n.id);
    const sub = n.op === 'source' ? n.source : n.op === 'aggregate' ? `${n.fn}(${n.field})` : n.op === 'derive' ? n.field : n.op === 'sort' ? `${n.by} ${n.dir}` : n.op === 'limit' ? `top ${n.count}` : n.op === 'filter' ? n.where : n.op === 'scalar' ? n.expr : '';
    const col = depth.get(n.id)!;
    return {id: n.id, label: `${OP_LABEL[n.op] ?? n.op} · ${n.id}`, sublabel: sub.length > 28 ? sub.slice(0, 27) + '…' : sub, kind: n.op === 'source' ? 'source' : c?.kind === 'scalar' ? 'scalar' : 'table', col, row: place(col), error: errorNodes.has(n.id)};
  });
  const views: LayoutNode[] = plan.spec.views.map(v => ({id: `view:${v.id}`, label: v.title.length > 24 ? v.title.slice(0, 23) + '…' : v.title, sublabel: v.kind + (v.when ? ' · conditional' : ''), kind: 'view', col: viewCol, row: place(viewCol), error: false}));
  return {nodes: [...nodes, ...views], edges: plan.edges, cols: viewCol + 1, rows: Math.max(1, ...perCol.values())};
}
