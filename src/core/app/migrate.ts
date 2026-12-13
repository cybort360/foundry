// Deterministic upgrade of v1 (v0.2) and v2 specifications to v3. The upgraded app computes the
// same numbers on the v3 runtime (tests/core/app-migrate.test.ts compares them with the v2 engine
// for every template and scenario). Stored publications are never rewritten: upgrade happens on read.
import {isV2, upgradeV1, type AnySpec, type SpecV2} from '../spec/index.ts';
import type {SpecV3Input} from './spec.ts';

const TYPE_FOR_UNIT = {'%': 'percentage', USD: 'money', '': 'quantity'} as const;
const DEFAULT_COLUMNS = ['name', 'price', 'change', 'volume', 'liquidity'];
const LABELS: Record<string, string> = {id: 'Identifier', name: 'Market', price: 'Price', change: '24h price change', range: '24h high-low range proxy', volume: '24h volume', liquidity: 'Pool liquidity', marketCap: 'Market capitalization'};

export function upgradeV2toV3(s: SpecV2): SpecV3Input {
  const sources: NonNullable<SpecV3Input['sources']> = [], graph: NonNullable<SpecV3Input['graph']> = [];
  const derived = new Map<string, string>(); // derive field → label (for metric captions)
  for (const n of s.nodes) {
    switch (n.op) {
      case 'source': sources.push({id: n.id, type: n.source === 'pools' ? 'data.pools' : 'data.collection', config: {source: 'curated'}}); break;
      case 'filter': graph.push({id: n.id, type: 'filter', inputs: {rows: n.input}, config: {where: n.where}}); break;
      case 'derive': derived.set(n.field, n.label); graph.push({id: n.id, type: 'map', inputs: {rows: n.input}, config: {as: n.field, label: n.label, expr: n.expr, type: TYPE_FOR_UNIT[n.unit], unit: ''}}); break;
      case 'sort': graph.push({id: n.id, type: 'sort', inputs: {rows: n.input}, config: {by: n.by, dir: n.dir}}); break;
      case 'limit': graph.push({id: n.id, type: 'limit', inputs: {rows: n.input}, config: {count: n.count}}); break;
      case 'union': graph.push({id: n.id, type: 'merge', inputs: {tables: n.inputs}, config: {}}); break;
      case 'aggregate': graph.push({id: n.id, type: 'aggregate', inputs: {rows: n.input}, config: {fn: n.fn, field: n.field}}); break;
      case 'scalar': graph.push({id: n.id, type: 'formula', config: {expr: n.expr, unit: n.unit}}); break;
    }
  }
  const nodeById = new Map(s.nodes.map(n => [n.id, n]));
  const label = (f: string) => derived.get(f) ?? LABELS[f] ?? f;
  const children: Record<string, unknown>[] = s.views.map(v => {
    const base = {id: v.id, title: v.title, ...(v.when ? {visibleWhen: v.when} : {}), ...(v.width ? {span: v.width} : {})};
    switch (v.kind) {
      case 'metric': {
        const n = nodeById.get(v.node);
        const caption = v.caption ?? (n?.op === 'aggregate' ? (n.fn === 'count' && n.field === 'id' ? 'markets counted' : `${n.fn} · ${label(n.field)}`) : '');
        return {...base, type: 'metric', value: v.node, ...(caption ? {caption} : {})};
      }
      case 'chart': return {...base, type: 'bar', rows: v.node, value: v.field, label: 'name', limit: v.limit};
      case 'scatter': return {...base, type: 'scatter', rows: v.node, x: v.x, y: v.y, label: 'name'};
      case 'table': return {...base, type: 'table', rows: v.node, columns: v.columns ?? DEFAULT_COLUMNS, limit: v.limit};
      case 'text': return {...base, type: 'text', text: v.body ?? v.title};
    }
  });
  // v0.2 footer: "N of M markets match" for the primary table.
  if (s.primary && nodeById.has(s.primary)) {
    let root = s.primary;
    for (let n = nodeById.get(root); n && 'input' in n; n = nodeById.get(root)) root = n.input;
    const ids = new Set(s.nodes.map(n => n.id));
    const unique = (base: string) => { let id = base, i = 2; while (ids.has(id)) id = `${base}${i++}`; ids.add(id); return id; };
    const matched = unique('primaryMatched'), total = unique('primaryTotal');
    graph.push({id: matched, type: 'aggregate', inputs: {rows: s.primary}, config: {fn: 'count', field: 'id'}}, {id: total, type: 'aggregate', inputs: {rows: root}, config: {fn: 'count', field: 'id'}});
    children.push({id: unique('footer'), type: 'text', span: 'full', text: `{{@${matched}}} of {{@${total}}} markets match`});
  }
  return {
    type: 'foundry', version: 3, title: s.title, description: s.description, author: s.author, theme: s.theme,
    inputs: s.inputs.map(i => i.kind === 'number' ? {id: i.id, label: i.label, kind: 'number', initial: i.default, ...(i.min !== undefined ? {min: i.min} : {}), ...(i.max !== undefined ? {max: i.max} : {}), ...(i.step !== undefined ? {step: i.step} : {})}
      : i.kind === 'select' ? {id: i.id, label: i.label, kind: 'choice', initial: i.default, options: i.options} : {id: i.id, label: i.label, kind: 'boolean', initial: i.default}),
    sources, graph,
    ui: {type: 'grid', id: 'root', columns: 2, children: [
      ...s.inputs.map(i => ({id: `control_${i.id}`, type: i.kind === 'number' ? 'number_input' : i.kind === 'select' ? 'select' : 'toggle', var: i.id, span: 'full'})),
      ...children,
    ]},
  };
}

/** Any stored specification as v3 (v3 specs are returned unchanged). */
export function upgradeToV3(s: AnySpec | SpecV3Input): SpecV3Input {
  if ((s as {version?: unknown}).version === 3) return s as SpecV3Input;
  const any = s as AnySpec;
  return upgradeV2toV3(isV2(any) ? any : upgradeV1(any));
}
