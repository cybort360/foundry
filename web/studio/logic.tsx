// Logic mode: the application's dependency graph on a React Flow canvas. Nodes are the spec's
// sources, Market Objects, calculations, conditions and input variables; edges are its bindings.
// Handles are typed (table, series, number, …): a connection is accepted only when the output kind
// is one the input port declares and it would not create a cycle. Every edit goes through the
// studio model, so the canvas is a view of the specification, never a separate document.
import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent} from 'react';
import {createRoot} from 'react-dom/client';
import {ReactFlow, ReactFlowProvider, Background, Controls, ControlButton, MiniMap, Handle, Position, Panel, useReactFlow, NodeChangeset, type Node, type Edge, type NodeProps, type Connection} from '@xyflow/react';
import {Icon} from './icon.tsx';
import {NODE_TYPES, CATEGORY_LABEL} from '../../src/core/app/nodes.ts';
import {varPortKind, type PortKind} from '../../src/core/app/types.ts';
import * as M from './model.ts';
import type {StudioState} from './state.ts';

interface PortView { name: string; label: string; accepts: readonly PortKind[]; bound: string; multi?: number }
interface OutView { name: string; kind: string }
interface StepData extends Record<string, unknown> {
  summary: string; id: string; title: string; typeLabel: string; category: string; module: boolean;
  inputs: PortView[]; outputs: OutView[]; error: string | null; status: string; ran: boolean; match: boolean; dim: boolean;
}
interface VarData extends Record<string, unknown> { id: string; label: string; kind: PortKind; value: string; ran: boolean; match: boolean; dim: boolean }
interface GroupData extends Record<string, unknown> { id: string; label: string; tone: string }
type StepNode = Node<StepData, 'step'>; type VarNode = Node<VarData, 'variable'>; type GroupNode = Node<GroupData, 'group'>;
type AnyNode = StepNode | VarNode | GroupNode;

const NODE_W = 200; // matches .fnode width in studio.css
const VAR = (id: string) => `$${id}`;
const kindClass = (k: string) => `k-${k}`;

function StepView({data, selected}: NodeProps<StepNode>) {
  return <div className={`fnode cat-${data.category}${data.error ? ' has-error' : ''}${selected ? ' selected' : ''}${data.ran ? ' ran' : ''}${data.match ? ' match' : ''}${data.dim ? ' dim' : ''}`} data-flow-node={data.id} title={data.error ?? undefined}>
    <Handle type="target" position={Position.Top} id="@ref" className="ref-handle" isConnectable={false} />
    <div className="fnode-head"><span className="fnode-type">{data.module ? 'Module' : data.typeLabel}</span><span className={`dot s-${data.status}`} aria-label={data.status} /></div>
    <div className="fnode-title">{data.title}</div>
    {data.inputs.map(p => <div className="port in" key={p.name} data-port={p.name}>
      <Handle type="target" position={Position.Left} id={p.name} className={`h ${kindClass(p.accepts[0] ?? 'any')}`} title={`${p.label}: accepts ${p.accepts.join(' / ')}`} />
      <span>{p.label}</span>{p.bound ? <small>{p.bound}</small> : null}
    </div>)}
    {data.outputs.map(o => <div className="port out" key={o.name} data-out={o.name}>
      <small>{o.kind}</small><span>{o.name}</span>
      <Handle type="source" position={Position.Right} id={o.name} className={`h ${kindClass(o.kind)}`} title={`${o.name}: ${o.kind}`} />
    </div>)}
    {data.summary ? <div className="fnode-summary">{data.summary}</div> : null}
    {data.error ? <div className="fnode-error" role="alert">{data.error}</div> : null}
  </div>;
}
function VarView({data, selected}: NodeProps<VarNode>) {
  return <div className={`fnode var${selected ? ' selected' : ''}${data.ran ? ' ran' : ''}${data.match ? ' match' : ''}${data.dim ? ' dim' : ''}`} data-flow-node={VAR(data.id)}>
    <div className="fnode-head"><span className="fnode-type">Input variable</span></div>
    <div className="fnode-title">{data.label} <code>${data.id}</code></div>
    <div className="port out"><small>{data.kind}</small><span>{data.value}</span><Handle type="source" position={Position.Right} id="value" className={`h ${kindClass(data.kind)}`} /></div>
  </div>;
}
function GroupView({data, selected}: NodeProps<GroupNode>) {
  return <div className={`fgroup tone-${data.tone}${selected ? ' selected' : ''}`} data-flow-group={data.id}><span>{data.label}</span></div>;
}
const nodeTypes = {step: StepView, variable: VarView, group: GroupView};

/** Builds the canvas view of the spec. */
function buildGraph(st: StudioState, ran: ReadonlySet<string>, search: string, values: ReadonlyMap<string, string>): {nodes: AnyNode[]; edges: Edge[]} {
  const spec = st.spec, app = st.known, errNodes = st.errorNodes(), errs = st.errors();
  const q = search.trim().toLowerCase();
  const matches = (s: string) => !!q && s.toLowerCase().includes(q);
  const items: {id: string; depth: number}[] = [];
  for (const v of spec.inputs) items.push({id: v.id, depth: 0});
  const all = [...spec.sources.map(n => ({n, section: 'sources'})), ...spec.objects.map(n => ({n: {...n, type: 'object', inputs: {}, config: {}}, section: 'objects'})), ...spec.graph.map(n => ({n, section: 'graph'})), ...spec.conditions.map(n => ({n: {id: n.id, type: 'condition', inputs: {}, config: {when: n.when}}, section: 'conditions'}))];
  for (const {n} of all) items.push({id: n.id, depth: (app?.nodes.get(n.id)?.depth ?? (spec.sources.some(s => s.id === n.id) ? 0 : 1)) + 1});
  const pos = M.layout(spec, items);
  const nodes: AnyNode[] = [], edges: Edge[] = [];
  const sel = new Set(st.selection.ids);

  for (const v of spec.inputs) nodes.push({id: VAR(v.id), type: 'variable', position: pos.get(v.id)!, selected: st.selection.kind === 'var' && sel.has(v.id),
    data: {id: v.id, label: v.label, kind: varPortKind(v.kind), value: String(v.initial), ran: ran.has(VAR(v.id)), match: matches(`${v.id} ${v.label}`), dim: !!q && !matches(`${v.id} ${v.label}`)}});

  const outsOf = (id: string): OutView[] => {
    const use = app?.modules?.get(id);
    if (use) return use.def.outputs.map(o => { const tgt = use.outputs.get(o.name)!; const [nid, port] = tgt.split('.'); const outs = app!.nodes.get(nid!)?.outputs ?? {}; return {name: o.name, kind: (port ? outs[port] : Object.values(outs)[0])?.kind ?? 'any'}; });
    const n = app?.nodes.get(id);
    if (n) return Object.entries(n.outputs).map(([k, t]) => ({name: k, kind: t.kind}));
    return [{name: 'value', kind: 'any'}];
  };
  const outIndex = new Map<string, OutView[]>();
  for (const {n} of all) outIndex.set(n.id, outsOf(n.id));

  for (const {n, section} of all) {
    const t = NODE_TYPES.get(n.type), use = app?.modules?.get(n.id);
    const ports: PortView[] = section === 'conditions' || section === 'objects' ? [] : use ? use.def.ports.map(p => ({name: p.name, label: p.label, accepts: [p.kind as PortKind], bound: ''})) : (t?.inputs ?? []).map(p => ({name: p.name, label: p.label, accepts: p.accepts, bound: '', ...(p.multi ? {multi: p.multi} : {})}));
    for (const p of ports) {
      const b = (n.inputs as M.Obj)[p.name];
      const list = Array.isArray(b) ? b : b === undefined ? [] : [b];
      for (const x of list) {
        if (typeof x === 'string') {
          const isVar = x.startsWith('$'), head = isVar ? x.slice(1) : x.split('.')[0]!, outs = outIndex.get(head);
          const sourceHandle = isVar ? 'value' : x.includes('.') ? x.split('.')[1]! : outs?.[0]?.name ?? 'value';
          edges.push({id: `${x}->${n.id}.${p.name}`, source: isVar ? VAR(head) : head, sourceHandle, target: n.id, targetHandle: p.name, className: `e ${kindClass(isVar ? varPortKind(spec.inputs.find(v => v.id === head)?.kind ?? 'number') : outs?.find(o => o.name === sourceHandle)?.kind ?? 'any')}${ran.has(n.id) ? ' ran' : ''}`, data: {binding: x, target: {node: n.id, port: p.name}}, selected: st.selection.kind === 'edge' && sel.has(`${x}->${n.id}.${p.name}`)});
        } else if (x && typeof x === 'object' && 'value' in (x as M.Obj)) p.bound = `= ${String((x as M.Obj).value)}`;
      }
    }
    // @references inside formulas: dashed dependency edges.
    const text = JSON.stringify(section === 'conditions' ? n.config : (n as {config?: unknown}).config ?? {});
    for (const m of new Set([...text.matchAll(/@([A-Za-z][A-Za-z0-9_]*)/g)].map(x => x[1]!))) if (outIndex.has(m)) edges.push({id: `@${m}->${n.id}`, source: m, sourceHandle: outIndex.get(m)![0]!.name, target: n.id, targetHandle: '@ref', className: 'e ref', selectable: false, deletable: false});
    const nodeErr = errNodes.has(n.id) ? (errs.find(d => d.node === n.id)?.message ?? errs.find(d => d.path.startsWith(`${section}.${(spec[section as 'graph'] as {id: string}[]).findIndex(x => x.id === n.id)}.`))?.message ?? 'Has a problem') : null;
    const label = use?.def.title ?? (section === 'conditions' ? 'Condition' : section === 'objects' ? 'Market Object' : t?.label ?? n.type);
    nodes.push({id: n.id, type: 'step', position: pos.get(n.id)!, selected: st.selection.kind === 'node' && sel.has(n.id),
      data: {id: n.id, title: 'label' in n && typeof n.label === 'string' ? n.label : n.id, summary: values.get(n.id) ?? '', typeLabel: label, category: section === 'conditions' ? 'logic' : section === 'objects' ? 'data' : t?.category ?? 'transform', module: !!use || n.type === 'module',
        inputs: ports, outputs: outIndex.get(n.id)!, error: nodeErr, status: errNodes.has(n.id) ? 'error' : ran.has(n.id) ? 'ran' : 'idle', ran: ran.has(n.id), match: matches(`${n.id} ${label}`), dim: !!q && !matches(`${n.id} ${label}`)}});
  }
  // Groups: a frame around their members (drawn behind them).
  for (const g of spec.canvas?.groups ?? []) {
    const members = g.nodes.map(id => nodes.find(n => n.id === id || n.id === VAR(id))).filter((n): n is AnyNode => !!n);
    if (!members.length) continue;
    const xs = members.map(m => m.position.x), ys = members.map(m => m.position.y);
    const x = Math.min(...xs) - 20, y = Math.min(...ys) - 44;
    nodes.unshift({id: `group:${g.id}`, type: 'group', position: {x, y}, zIndex: -1, selectable: true, style: {width: Math.max(...xs) - x + NODE_W + 20, height: Math.max(...ys) - y + 150}, selected: st.selection.kind === 'group' && sel.has(g.id), data: {id: g.id, label: g.label, tone: g.tone}});
  }
  return {nodes, edges};
}

interface LogicProps { st: StudioState; notify(msg: string, bad?: boolean): void; ranRef: {current: Set<string>; values: Map<string, string>}; ranTick: () => number; subscribeRan: (f: () => void) => () => void }

// Fit-to-view leaves room for the search panel (top) and, when shown, the minimap (bottom right) so they never cover a node.
const FIT_PADDING = {top: '64px', left: '32px', bottom: '40px', right: '236px'} as const;
const FIT_PADDING_NO_MAP = {...FIT_PADDING, right: '32px'} as const;
/** A minimap helps only on large graphs; on a small one it would just take width from the nodes. */
const MINIMAP_MIN_NODES = 9;
const fitPadding = (steps: number) => steps >= MINIMAP_MIN_NODES ? FIT_PADDING : FIT_PADDING_NO_MAP;

function LogicCanvas({st, notify, ranRef, ranTick, subscribeRan}: LogicProps) {
  const rev = useSyncExternalStore(useCallback(f => st.on(c => { if (c !== 'saved') f(); }), [st]), () => `${st.revision}:${st.selection.kind}:${st.selection.ids.join(',')}`);
  const ranRev = useSyncExternalStore(subscribeRan, ranTick);
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const flow = useReactFlow<AnyNode, Edge>();
  const built = useMemo(() => buildGraph(st, ranRef.current, search, ranRef.values), [st, rev, ranRev, search, ranRef]);
  const [nodes, setNodes] = useState<AnyNode[]>(built.nodes);
  // React Flow keeps a node's measured size on the node object itself; a rebuilt node without it
  // stays hidden (the ResizeObserver does not fire again for an unchanged size), so carry it over.
  useEffect(() => setNodes(prev => {
    const old = new Map(prev.map(n => [n.id, n]));
    return built.nodes.map(n => { const m = old.get(n.id)?.measured; return m ? {...n, measured: m} : n; });
  }), [built]);
  // Newly added nodes are brought into view.
  const count = useRef(built.nodes.filter(x => x.type !== 'group').length);
  useEffect(() => {
    const n = built.nodes.filter(x => x.type !== 'group').length;
    if (n > count.current) requestAnimationFrame(() => void flow.fitView({duration: 150, maxZoom: 1, padding: fitPadding(n)}));
    count.current = n;
  }, [built, flow]);
  // The canvas changes size after mount (panel toggles, window resizes, the small-screen note).
  // Until the person pans or zooms, keep the whole graph fitted; after that their viewport is theirs.
  const userMoved = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const refit = debounceFit(() => { if (!userMoved.current) void flow.fitView({maxZoom: 1, padding: fitPadding(count.current)}); });
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [flow]);
  const dragStart = useRef<{id: string; x: number; y: number; members: Map<string, {x: number; y: number}>} | null>(null);

  const kindOf = useCallback((c: Connection | Edge): PortKind | 'any' => {
    if (c.source.startsWith('$')) { const v = st.spec.inputs.find(x => x.id === c.source.slice(1)); return v ? varPortKind(v.kind) : 'any'; }
    const n = built.nodes.find(x => x.id === c.source) as StepNode | undefined;
    return (n?.data.outputs.find(o => o.name === c.sourceHandle)?.kind ?? 'any') as PortKind | 'any';
  }, [st, built]);
  const acceptsOf = useCallback((c: Connection | Edge) => (built.nodes.find(x => x.id === c.target) as StepNode | undefined)?.data.inputs.find(p => p.name === c.targetHandle)?.accepts, [built]);
  const isValidConnection = useCallback((c: Connection | Edge) => {
    if (!c.targetHandle || c.targetHandle === '@ref' || c.target.startsWith('$')) return false;
    const k = kindOf(c), acc = acceptsOf(c);
    if (acc && k !== 'any' && !acc.includes(k)) return false;
    return c.source.startsWith('$') || !M.wouldCycle(st.spec, c.source, c.target);
  }, [st, kindOf, acceptsOf]);
  const onConnect = useCallback((c: Connection) => {
    if (!c.targetHandle) return;
    const binding = c.source.startsWith('$') ? c.source : M.bindingFor(st.known, c.source, c.sourceHandle ?? 'value');
    let result: M.ConnectResult = {ok: true};
    st.update(s => { result = M.connect(s, st.known, binding, {node: c.target, port: c.targetHandle!}); });
    if (!result.ok) notify((result as {reason: string}).reason, true);
    else notify(`Connected ${binding} → ${c.target}.${c.targetHandle}`);
  }, [st, notify]);

  // Selection is owned by the studio state: React Flow's select changes (click, modifier-click,
  // box selection) are turned into a studio selection, and the rebuilt nodes reflect it.
  const selectFrom = useCallback((picked: AnyNode[], edgeId?: string) => {
    let kind: 'node' | 'var' | 'group' | 'edge' | 'app' = 'app', ids: string[] = [];
    const steps = picked.filter(n => n.type !== 'group');
    if (steps.length) { kind = steps.length === 1 && steps[0]!.type === 'variable' ? 'var' : 'node'; ids = steps.map(n => n.id.replace(/^\$/, '')); }
    else if (picked.length) { kind = 'group'; ids = [picked[0]!.id.slice(6)]; }
    else if (edgeId) { kind = 'edge'; ids = [edgeId]; }
    const cur = st.selection;
    if (cur.kind === kind && cur.ids.join() === ids.join()) return;
    if (kind === 'app' && cur.kind === 'component') return;
    st.select(kind, ids);
  }, [st]);
  const onNodesChange = useCallback((changes: NodeChangeset<AnyNode>) => {
    const select = changes.toArray().filter(c => c.type === 'select') as {id: string; selected: boolean}[];
    if (select.length) {
      const on = new Set(built.nodes.filter(n => n.selected).map(n => n.id));
      for (const c of select) { if (c.selected) on.add(c.id); else on.delete(c.id); }
      selectFrom(built.nodes.filter(n => on.has(n.id)));
    }
    setNodes(ns => {
      // Selection is owned by the studio state; only geometry changes apply locally.
      let next = new NodeChangeset<AnyNode>(changes.toArray().filter(c => c.type === 'position' || c.type === 'dimensions')).applyTo(ns);
      // Dragging a group moves its members with it.
      const d = dragStart.current;
      if (d?.id.startsWith('group:')) {
        const g = next.find(n => n.id === d.id);
        if (g) { const dx = g.position.x - d.x, dy = g.position.y - d.y; next = next.map(n => d.members.has(n.id) ? {...n, position: {x: d.members.get(n.id)!.x + dx, y: d.members.get(n.id)!.y + dy}} : n); }
      }
      return next;
    });
  }, [built, selectFrom]);
  const onEdgesChange = useCallback((changes: {toArray(): Array<{type: string; id?: string; selected?: boolean}>}) => {
    const picked = changes.toArray().find(c => c.type === 'select' && c.selected);
    if (picked?.id) selectFrom([], picked.id);
  }, [selectFrom]);
  const onNodeDragStart = useCallback((_: unknown, node: AnyNode) => {
    const members = new Map<string, {x: number; y: number}>();
    if (node.type === 'group') { const g = st.spec.canvas?.groups.find(x => `group:${x.id}` === node.id); for (const id of g?.nodes ?? []) { const n = nodes.find(x => x.id === id || x.id === VAR(id)); if (n) members.set(n.id, n.position); } }
    dragStart.current = {id: node.id, x: node.position.x, y: node.position.y, members};
  }, [st, nodes]);
  const onNodeDragStop = useCallback((_: unknown, __: AnyNode, dragged: AnyNode[]) => {
    const ids = new Set(dragged.map(n => n.id));
    for (const id of dragStart.current?.members.keys() ?? []) ids.add(id);
    dragStart.current = null;
    st.update(s => { for (const n of nodes) if (ids.has(n.id) && n.type !== 'group') M.setPosition(s, n.id.replace(/^\$/, ''), n.position); }, 'drag');
  }, [st, nodes]);


  const onDelete = useCallback(({nodes: ns, edges: es}: {nodes: AnyNode[]; edges: Edge[]}) => {
    const ids = ns.filter(n => n.type !== 'group').map(n => n.id.replace(/^\$/, ''));
    const groups = ns.filter(n => n.type === 'group').map(n => n.id.slice(6));
    st.update(s => {
      for (const e of es) { const d = e.data as {binding?: string; target?: M.PortRef} | undefined; if (d?.target) M.disconnect(s, d.target, d.binding); }
      if (ids.length) M.removeItems(s, ids);
      if (groups.length) M.ungroup(s, groups);
    });
    if (ids.length) notify(`Deleted ${ids.join(', ')}`);
  }, [st, notify]);

  const onDrop = useCallback((e: ReactDragEvent) => {
    const type = e.dataTransfer.getData('application/x-foundry-node');
    if (!type) return;
    e.preventDefault();
    const at = flow.screenToFlowPosition({x: e.clientX, y: e.clientY});
    addFromLibrary(st, type, at, notify);
  }, [st, flow, notify]);

  const onKeyDown = useCallback((e: ReactKeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (!mod || (e.target as HTMLElement).closest('input, textarea, select')) return;
    const ids = st.selection.kind === 'node' || st.selection.kind === 'var' ? st.selection.ids : [];
    if (k === 'd' && ids.length) { e.preventDefault(); let made: string[] = []; st.update(s => { made = M.duplicateNodes(s, ids); }); st.select('node', made); notify(`Duplicated ${ids.length} node${ids.length > 1 ? 's' : ''}`); }
    else if (k === 'g' && e.shiftKey) { e.preventDefault(); st.update(s => M.ungroup(s, st.selection.kind === 'group' ? st.selection.ids : ids)); }
    else if (k === 'g' && ids.length) { e.preventDefault(); let g: string | null = null; st.update(s => { g = M.group(s, ids); }); if (g) st.select('group', [g]); else notify('Select at least two nodes to group', true); }
    else if (k === 'f') { e.preventDefault(); searchRef.current?.focus(); }
    else if (k === 'a') { e.preventDefault(); st.select('node', [...st.spec.sources, ...st.spec.graph, ...st.spec.objects].map(n => n.id)); }
  }, [st, notify]);

  const onSearchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setSearch(''); (e.target as HTMLInputElement).blur(); }
    if (e.key === 'Enter') {
      const hit = built.nodes.find(n => n.type !== 'group' && (n.data as StepData | VarData).match);
      if (hit) { st.select(hit.type === 'variable' ? 'var' : 'node', [hit.id.replace(/^\$/, '')]); void flow.fitView({nodes: [{id: hit.id}], duration: 300, maxZoom: 1.2}); }
      else notify(`No node matches “${search}”`, true);
    }
  };

  return <div className="logic" ref={host} onKeyDown={onKeyDown} onDragOver={e => { if (e.dataTransfer.types.includes('application/x-foundry-node')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }} onDrop={onDrop}>
    <ReactFlow<AnyNode, Edge> nodes={nodes} edges={built.edges} nodeTypes={nodeTypes} className="dark"
      onNodesChange={onNodesChange} onNodeDragStart={onNodeDragStart} onNodeDragStop={onNodeDragStop}
      onEdgesChange={onEdgesChange} onConnect={onConnect} isValidConnection={isValidConnection} onDelete={onDelete}
      deleteKeyCode={['Delete', 'Backspace']} multiSelectionKeyCode={['Meta', 'Control', 'Shift']} selectionKeyCode="Shift"
      onMoveStart={e => { if (e) userMoved.current = true; }}
      fitView fitViewOptions={{maxZoom: 1, padding: fitPadding(count.current)}} minZoom={0.2} maxZoom={2} proOptions={{hideAttribution: false}} aria-label="Logic graph">
      <Background gap={20} />
      <Controls showZoom={false} showFitView={false} showInteractive={false}>
        <ControlButton onClick={() => void flow.zoomIn({duration: 150})} title="Zoom in" aria-label="Zoom in"><Icon name="zoomIn" /></ControlButton>
        <ControlButton onClick={() => void flow.zoomOut({duration: 150})} title="Zoom out" aria-label="Zoom out"><Icon name="zoomOut" /></ControlButton>
        <ControlButton onClick={() => { userMoved.current = false; void flow.fitView({duration: 150, maxZoom: 1, padding: fitPadding(count.current)}); }} title="Fit view" aria-label="Fit view"><Icon name="fit" /></ControlButton>
      </Controls>
      {count.current >= MINIMAP_MIN_NODES ? <MiniMap pannable zoomable nodeClassName={(n: AnyNode) => n.type === 'group' ? 'mm-group' : (n.data as StepData).error ? 'mm-error' : `mm-${(n.data as StepData).category ?? 'var'}`} /> : null}
      <Panel position="top-left"><input ref={searchRef} className="flow-search" type="search" placeholder="Search nodes (Ctrl/⌘ F)" aria-label="Search nodes" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={onSearchKey} /></Panel>
      {!nodes.length ? <Panel position="top-center"><div className="flow-empty">Drag market data from the library to start, or click an item to add it.</div></Panel> : null}
    </ReactFlow>
  </div>;
}

/** Adds a library item (node type, preset or module) to the graph. */
function debounceFit(fn: () => void): () => void { let t: ReturnType<typeof setTimeout> | undefined; return () => { clearTimeout(t); t = setTimeout(fn, 120); }; }

export function addFromLibrary(st: StudioState, item: string, at: {x: number; y: number} | undefined, notify: (m: string, bad?: boolean) => void): string | null {
  let id: string | null = null;
  try {
    const [kind, rest] = item.split(':', 2) as [string, string];
    st.update(s => {
      if (kind === 'preset') { const p = PRESETS[rest]; if (p) id = M.addNode(s, st.known, p.type, {config: p.config, ...(at ? {at} : {})}); }
      else if (kind === 'var') { id = M.uniqueId('value', M.allIds(s)); s.inputs.push({id, label: 'Value', kind: 'number', initial: 0, min: 0, max: 100, step: 1} as never); if (at) M.setPosition(s, id, at); }
      else if (kind === 'condition') { id = M.uniqueId('condition', M.allIds(s)); s.conditions.push({id, when: s.inputs[0] ? `$${s.inputs[0].id} > 0` : '1 > 0'}); if (at) M.setPosition(s, id, at); }
      else if (kind === 'module') { const [mid, ver, ...title] = rest.split('|'); id = M.addModuleNode(s, {id: mid!, version: Number(ver)}, title.join('|')); if (at) M.setPosition(s, id, at); }
      else id = M.addNode(s, st.known, rest ?? kind, at ? {at} : {});
    });
  } catch (e) { notify((e as Error).message, true); return null; }
  if (id) { st.select(item.startsWith('var:') ? 'var' : 'node', [id]); notify(`Added ${id}`); }
  return id;
}

/** Market-data presets in the library: a source type with a ready configuration. */
export const PRESETS: Record<string, {label: string; type: string; config: M.Obj; doc: string}> = {
  'solana-pools': {label: 'Solana pools', type: 'data.pools', config: {source: 'curated'}, doc: 'Solana liquidity pools (synthetic scenarios in demo; trending pools live)'},
  'solana-trending': {label: 'Solana trending pools (live)', type: 'data.pools', config: {source: 'trending'}, doc: 'GeckoTerminal trending pools on Solana'},
  'curated-assets': {label: 'Curated crypto assets', type: 'data.collection', config: {source: 'curated'}, doc: 'SOL, BTC, ETH and others: prices, volume, market cap'},
};

export interface LogicHandle { dispose(): void; markRan(ids: Iterable<string>, values?: Map<string, string>): void }
export function mountLogic(el: HTMLElement, st: StudioState, notify: (m: string, bad?: boolean) => void): LogicHandle {
  const ranRef = {current: new Set<string>(), values: new Map<string, string>()};
  let tick = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const subs = new Set<() => void>();
  const root = createRoot(el);
  root.render(<ReactFlowProvider><LogicCanvas st={st} notify={notify} ranRef={ranRef} ranTick={() => tick} subscribeRan={f => { subs.add(f); return () => subs.delete(f); }} /></ReactFlowProvider>);
  return {
    dispose() { clearTimeout(timer); root.unmount(); },
    markRan(ids, values) {
      if (values) ranRef.values = values;
      ranRef.current = new Set([...ids].flatMap(id => [id, ...(st.known?.owner?.get(id) ? [st.known.owner.get(id)!] : [])]));
      tick++; subs.forEach(f => f());
      clearTimeout(timer);
      timer = setTimeout(() => { ranRef.current = new Set(); tick++; subs.forEach(f => f()); }, 1400);
    },
  };
}

export const categoryLabel = CATEGORY_LABEL;
