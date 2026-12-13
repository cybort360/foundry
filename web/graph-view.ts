// SVG rendering of a compiled v3 dependency graph shown in the studio: one column per graph depth,
// sources on the left, edges from each dependency. Nodes are focusable and open their editor card.
import type {CompiledApp} from '../src/core/app/compile.ts';
import {esc} from '../src/core/format.ts';

const W = 176, H = 46, GX = 54, GY = 18, PAD = 10;

export function graphSvg(app: CompiledApp, errorNodes: ReadonlySet<string> = new Set(), readableLabels = false): string {
  const columns: string[][] = [];
  for (const id of app.order) (columns[app.nodes.get(id)!.depth] ??= []).push(id);
  const pos = new Map<string, {x: number; y: number}>();
  columns.forEach((col, c) => col.forEach((id, r) => pos.set(id, {x: PAD + c * (W + GX), y: PAD + r * (H + GY)})));
  const rows = Math.max(1, ...columns.map(c => c.length)), cols = Math.max(1, columns.length);
  const width = PAD * 2 + cols * W + (cols - 1) * GX, height = PAD * 2 + rows * H + (rows - 1) * GY;
  const edges = [...app.nodes.values()].flatMap(n => n.deps.map(d => {
    const a = pos.get(d), b = pos.get(n.id);
    if (!a || !b) return '';
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
    const viaRef = !Object.values(n.inputs).flat().some(x => x.kind === 'node' && x.node === d);
    return `<path class="edge${viaRef ? ' ref' : ''}" d="M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}"/>`;
  })).join('');
  const boxes = app.order.map(id => {
    const n = app.nodes.get(id)!, p = pos.get(id)!;
    const kind = n.isData ? 'source' : Object.values(n.outputs).some(t => t.kind === 'table') ? '' : 'scalar';
    const sub = Object.entries(n.outputs).map(([k, t]) => t.kind === 'table' ? `${t.fields.length} fields` : `${k}: ${t.kind}`).join(', ');
    const friendly = ({vol: 'Volatility', ma: 'Moving average', dd: 'Drawdown', volHigh: 'High volatility', volLimitValue: 'Volatility limit'} as Record<string, string>)[id] ?? id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
    const label = readableLabels ? friendly.charAt(0).toUpperCase() + friendly.slice(1) : id;
    return `<g class="gnode ${kind}${errorNodes.has(id) ? ' error' : ''}" data-graph-node="${esc(id)}" tabindex="0" role="button" aria-label="${esc(`${label}, ${n.type.label}: ${sub}`)}"><rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="8"/><text x="${p.x + 10}" y="${p.y + 19}" class="glabel">${esc(label.length > 20 ? `${label.slice(0, 19)}…` : label)}</text><text x="${p.x + 10}" y="${p.y + 36}" class="gsub">${esc(n.type.label.length > 24 ? `${n.type.label.slice(0, 23)}…` : n.type.label)}</text></g>`;
  }).join('');
  return `<svg class="graph" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Application dependency graph">${edges}${boxes}</svg>`;
}
