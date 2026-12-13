// FOUNDRY Studio workspace. One specification, three views of it: Logic (dependency graph),
// Design (interface canvas) and Preview (the running app at a chosen viewport and data mode).
// A single runtime host always runs the current app, so the debugger, data inspector and graph
// highlights reflect real execution in every mode. Work autosaves to a local project.
import {esc} from '../../src/core/format.ts';
import {icon} from '../../src/core/icons.ts';
import {parseSpecV3} from '../../src/core/app/spec.ts';
import {NODE_TYPES, CATEGORY_LABEL, type Category} from '../../src/core/app/nodes.ts';
import {COMPONENT_TYPES} from '../../src/core/app/components.ts';
import {diffSpecs} from '../../src/core/spec/index.ts';
import {inspectorHtml} from '../../src/core/app/inspector.ts';
import {describeType, requestKey, type DataRequest, type LoadedData, type Value} from '../../src/core/app/types.ts';
import {parseModule, refKey} from '../../src/core/app/modules.ts';
import type {Session, PassInfo} from '../../src/core/app/session.ts';
import type {ViewMode} from '../../src/core/app/loader.ts';
import {formatCell, formatNumber} from '../../src/core/app/format.ts';
import {browserLoader, loadCatalogModes, mountV3, type Host} from '../app-host.ts';
import {appAttributionHtml, appSourcesHtml} from '../provenance.ts';
import {applyAppearance, debounce} from '../ui.ts';
import {api, client, type Publication, type SavedObject} from '../api.ts';
import * as M from './model.ts';
import {StudioState, type Mode} from './state.ts';
import {applyField, propertiesHtml} from './properties.ts';
import {DRAG_COMPONENT, hierarchyHtml, treeAction, wireCanvas} from './design.ts';
import {addFromLibrary, mountLogic, PRESETS, type LogicHandle} from './logic.tsx';
import {addCheckpoint, saveProject, type Project} from './projects.ts';

export interface WorkspaceDeps {
  project: Project;
  me: {displayName: string} | null;
  anonymousPublish: boolean;
  /** Publishes the spec; `options` are present when the creator is signed in (application publishing). */
  publish(spec: unknown, parent: string | null, options?: PublishSettings): Promise<PublishResult>;
  /** Vocabulary for the signed-in publish form; absent for anonymous (v0.2) publishing. */
  publishForm?: {categories: {id: string; label: string}[]; licenses: {id: string}[]; current: PublishSettings | null};
  saveDraft?(spec: unknown, id?: string): Promise<{id: string}>;
  recovered?: boolean;
  initialMode?: Mode;
}
export interface PublishSettings { visibility: string; category: string; remixPolicy: string; license: string; notes: string; tags: string[] }
export interface PublishResult { id: string; createdAt: string; contentHash: string; link: string; label: string }
interface ModuleSummary { id: string; version: number; kind: string; title: string; description: string; ports: {name: string; label: string; kind: string}[]; outputs: {name: string; label: string}[] }

const SOL_PRICE_OBJECT = {schemaVersion: 1, title: 'SOL price', dataset: 'coins.markets', params: {ids: 'solana'}, metric: 'price', subject: 'solana'};
const DRAG_NODE = 'application/x-foundry-node';
const VIEWPORTS = {desktop: '100%', tablet: '768px', mobile: '390px'} as const;
type Viewport = keyof typeof VIEWPORTS;

export function mountWorkspace(el: HTMLElement, deps: WorkspaceDeps): () => void {
  const project = deps.project;
  const st = new StudioState(project.spec);
  st.mode = deps.initialMode ?? 'logic';
  let host: Host | null = null, logic: LogicHandle | null = null;
  let view: ViewMode = 'demo', scenario = 'normal', viewport: Viewport = 'desktop';
  let modules: ModuleSummary[] = [], objects: SavedObject[] = [], libQuery = '', panel = project.spec.sources.length ? 'results' : 'problems', dataNode = '';
  // The tools panel shrinks to its tab bar while Problems has nothing to say; a problem or a tab click opens it.
  let panelOpened = project.spec.sources.length > 0;
  const passes: (PassInfo & {at: string})[] = [];
  const cache = new Map<string, Promise<LoadedData>>();
  const baseLoad = browserLoader(() => ({mode: view, scenario}));
  const load = (req: DataRequest) => {
    const key = `${view}:${scenario}:${requestKey(req)}`;
    if (!cache.has(key)) { const p = baseLoad(req); cache.set(key, p); p.catch(() => cache.delete(key)); }
    return cache.get(key)!;
  };

  // Panel visibility is a per-browser workspace preference.
  const PANELS = 'foundry:studio:panels';
  const panelPrefs = (() => { try { return {left: !project.spec.sources.length, right: true, bottom: true, ...JSON.parse(localStorage.getItem(PANELS) ?? '{}')} as Record<'left' | 'right' | 'bottom', boolean>; } catch { return {left: !project.spec.sources.length, right: true, bottom: true}; } })();
  el.innerHTML = `<div class="ws signal-workspace surface-graphite" data-mode="logic" data-left="${panelPrefs.left ? 'shown' : 'hidden'}" data-right="${panelPrefs.right ? 'shown' : 'hidden'}" data-bottom="${panelPrefs.bottom ? 'shown' : 'hidden'}">
<div class="ws-projectbar">
  <a class="ws-project-back" href="/foundry/studio">Projects</a><span class="ws-project-slash" aria-hidden="true">/</span>
  <input id="project-name" class="project-name" aria-label="Application name" maxlength="70">
  <button type="button" class="secondary small" id="checkpoint">Save version</button><span class="ws-spacer"></span><span id="save-state" class="ws-save" role="status">Saved</span>
  <details class="ws-actions"><summary>Project actions</summary><div class="stack">
    <a class="button secondary small" id="private-preview" href="/foundry/preview?project=${esc(project.id)}" target="_blank" rel="noopener" aria-label="Private preview (opens in a new tab)">Private preview ${icon('external')}</a>
    ${deps.saveDraft ? '<button type="button" class="secondary small" id="save-draft">Save to account</button>' : ''}
  </div></details><button type="button" class="cta" id="publish">Publish…</button>
</div>
<div class="ws-top" role="toolbar" aria-label="Studio">
  <p class="notice small ws-mobile" role="note">Panels stack on smaller screens. Graph dragging works best on desktop. Use Preview to try your app.</p>
  <div class="modes" role="tablist" aria-label="Studio mode">${(['logic', 'design', 'preview'] as Mode[]).map(m => `<button type="button" role="tab" id="mode-${m}" data-mode="${m}" title="${m === 'preview' ? 'Try the app and its controls' : m === 'design' ? 'Edit the layout and appearance' : 'Edit data sources and calculation rules'}" aria-selected="${m === 'logic'}">${m === 'logic' ? 'Logic' : m === 'design' ? 'Design' : 'Preview'}</button>`).join('')}</div>
  <button type="button" class="secondary small" id="undo" title="Undo (Ctrl/⌘ Z)" aria-label="Undo">${icon('undo')}</button><button type="button" class="secondary small" id="redo" title="Redo (Ctrl/⌘ Shift Z)" aria-label="Redo">${icon('redo')}</button><span class="ws-spacer"></span>
  <label class="inline"><span class="sr-only">Viewport</span><select id="viewport" title="Preview viewport"><option value="desktop">Desktop</option><option value="tablet">Tablet</option><option value="mobile">Mobile</option></select></label>
  <label class="inline"><span class="sr-only">Data</span><select id="data-mode" title="Data mode for the preview"><option value="demo">Synthetic</option><option value="live">Live</option><option value="historical">Historical</option></select></label>
  <label class="inline" id="scenario-label"><span class="sr-only">Scenario</span><select id="scenario" title="Synthetic market scenario"><option value="normal">Normal market</option><option value="storm">Volatility storm</option><option value="quiet">Quiet market</option></select></label>
  <button type="button" class="secondary small" id="refresh" title="Reload data">Reload</button>
</div>
<div class="ws-body">
  <nav class="ws-rail" aria-label="Workspace tools">
    <button type="button" data-toggle-panel="left" aria-pressed="${panelPrefs.left}" aria-label="Library" title="Add data, calculations or components">${icon('zoomIn')}</button>
    <button type="button" id="rail-data" aria-label="Inspect results" title="Inspect results">${icon('database')}</button>
    <button type="button" data-toggle-panel="right" aria-pressed="${panelPrefs.right}" aria-label="Inspector" title="Show or hide Inspector">${icon('filter')}</button>
    <button type="button" id="rail-settings" aria-label="Application settings" title="Application settings">${icon('layers')}</button>
    <button type="button" data-toggle-panel="bottom" aria-pressed="${panelPrefs.bottom}" aria-label="Tools" title="Show or hide result tools">${icon('chart')}</button>
  </nav>
  <aside class="ws-left" id="library" aria-label="Library"></aside>
  <section class="ws-center" aria-label="Canvas">
    <div id="logic" class="logic-root"></div>
    <div id="canvas-wrap" class="canvas-wrap"><div class="device" id="device"><div id="canvas" class="canvas" aria-label="Application canvas"></div></div><div class="drop-indicator" id="drop-indicator" hidden></div><div id="preview-attribution"></div><div id="preview-sources"></div></div>
  </section>
  <aside class="ws-right" id="props" aria-label="Properties"></aside>
</div>
<div class="ws-bottom">
  <div class="panel-tabs" role="tablist" aria-label="Panels">${[['results', 'Result'], ['problems', 'Problems'], ['debugger', 'Debugger'], ['data', 'Data inspector'], ['versions', 'Versions'], ['spec', 'Specification']].map(([k, l]) => `<button type="button" role="tab" id="tab-${k}" data-panel="${k}" aria-selected="${k === 'problems'}">${l}<span class="count" id="count-${k}"></span></button>`).join('')}<span id="status" class="status-line" role="status"></span></div>
  <div class="panel-body" id="panel-body" role="tabpanel"></div>
</div>
<dialog id="publish-dialog" aria-labelledby="publish-title"><form method="dialog" class="stack"><h2 id="publish-title">Publish this application</h2><div id="publish-checks"></div><div id="publish-settings"></div><div id="publish-result"></div><div class="row"><button type="button" id="publish-confirm">Publish immutable version</button><button type="submit" class="secondary" value="close">Close</button></div></form></dialog>
</div>`;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const root = q('.ws'), canvas = q('#canvas'), props = q('#props'), library = q('#library'), status = q('#status');
  root.querySelectorAll<HTMLButtonElement>('[data-toggle-panel]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.togglePanel as 'left' | 'right' | 'bottom';
    panelPrefs[k] = !panelPrefs[k];
    root.dataset[k] = panelPrefs[k] ? 'shown' : 'hidden';
    b.setAttribute('aria-pressed', String(panelPrefs[k]));
    try { localStorage.setItem(PANELS, JSON.stringify(panelPrefs)); } catch { /* storage unavailable: preference lasts for this page */ }
  }));
  q('#rail-data').addEventListener('click', () => { panel = 'results'; panelOpened = true; panelPrefs.bottom = true; root.dataset.bottom = 'shown'; renderPanel(); });
  q('#rail-settings').addEventListener('click', () => { if (st.mode === 'preview') st.setMode('design'); st.select('app'); panelPrefs.right = true; root.dataset.right = 'shown'; renderProps(); });
  // A message stays up for its duration; routine pass summaries do not overwrite it meanwhile.
  let statusTimer: ReturnType<typeof setTimeout> | undefined, messageShowing = false;
  const notify = (m: string, bad = false, ms = 5000) => {
    status.textContent = m; status.className = `status-line${bad ? ' bad' : ''}`; messageShowing = true;
    clearTimeout(statusTimer); statusTimer = setTimeout(() => { status.textContent = ''; messageShowing = false; }, ms);
  };

  if (deps.recovered) notify('This project’s last save was damaged; the previous valid save was restored.', true, 15000);

  // ── Library ─────────────────────────────────────────────────────────────
  const libItem = (key: string, label: string, doc: string, drag: string) => !libQuery || `${label} ${doc}`.toLowerCase().includes(libQuery) ? `<button type="button" class="lib-item" draggable="true" data-lib="${esc(key)}" data-drag="${esc(drag)}" title="${esc(doc)}"><span>${esc(label)}</span><small>${esc(doc)}</small></button>` : '';
  const libGroup = (title: string, items: string) => items ? `<details class="lib-group" open><summary>${esc(title)}</summary>${items}</details>` : '';
  function renderLibrary() {
    const search = `<input type="search" id="lib-search" placeholder="Search library" aria-label="Search library" value="${esc(libQuery)}">`;
    if (st.mode === 'logic') {
      const nodes = (cats: Category[]) => cats.map(cat => libGroup(CATEGORY_LABEL[cat], [...NODE_TYPES.values()].filter(t => t.category === cat && !t.hidden).map(t => libItem(`node:${t.type}`, t.label, t.doc, DRAG_NODE)).join(''))).join('');
      library.innerHTML = `${search}<div class="lib-scroll">${libGroup('Market data', Object.entries(PRESETS).map(([k, p]) => libItem(`preset:${k}`, p.label, p.doc, DRAG_NODE)).join('') + [...NODE_TYPES.values()].filter(t => t.category === 'data' && !t.hidden).map(t => libItem(`node:${t.type}`, t.label, t.doc, DRAG_NODE)).join(''))}
${libGroup('Market Objects', libItem('object:sol', 'SOL price (Market Object)', 'A typed, provenance-tracked price for Solana', DRAG_NODE) + objects.map((o, i) => libItem(`object:${i}`, o.title, 'Your saved Market Object', DRAG_NODE)).join(''))}
${libGroup('Inputs and conditions', libItem('var:new', 'Input variable', 'A value viewers control (connect a slider to it)', DRAG_NODE) + libItem('condition:new', 'Condition', 'A named true/false rule (@name)', DRAG_NODE))}
${nodes(['transform', 'financial', 'logic', 'state'])}
${libGroup('Modules', modules.filter(m => m.kind !== 'layout').map(m => libItem(`module:${m.id}|${m.version}|${m.title}`, `${m.title} · v${m.version}`, `${m.kind} module: ${m.ports.map(p => p.name).join(', ') || 'no inputs'} → ${m.outputs.map(o => o.name).join(', ')}`, DRAG_NODE)).join('') || '<small class="help">Save selected calculations as a module to reuse them.</small>')}</div>`;
    } else {
      const comps = (g: string, title: string) => libGroup(title, [...COMPONENT_TYPES.values()].filter(c => c.group === g && c.type !== 'module_view').map(c => libItem(`comp:${c.type}`, c.label, c.doc, DRAG_COMPONENT)).join(''));
      library.innerHTML = `${search}<div class="lib-scroll">${comps('layout', 'Layout')}${comps('output', 'Outputs')}${comps('control', 'Controls')}${libGroup('Reusable layouts and fragments', modules.filter(m => m.kind === 'layout' || m.kind === 'fragment').map(m => libItem(`${m.kind}:${m.id}|${m.version}|${m.title}`, `${m.title} · v${m.version}`, m.kind === 'layout' ? 'Layout module (presentation only)' : 'Fragment module (components + calculations)', DRAG_COMPONENT)).join('') || '<small class="help">Save a component as a layout to reuse it.</small>')}</div><h3 class="lib-h">Hierarchy</h3><div id="hierarchy">${hierarchyHtml(st)}</div>`;
    }
  }
  library.addEventListener('input', e => { if ((e.target as HTMLElement).id === 'lib-search') { libQuery = (e.target as HTMLInputElement).value.toLowerCase(); const pos = (e.target as HTMLInputElement).selectionStart; renderLibrary(); const s = q<HTMLInputElement>('#lib-search'); s.focus(); s.setSelectionRange(pos, pos); } });
  library.addEventListener('dragstart', e => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-lib]'); if (b) { e.dataTransfer!.setData(b.dataset.drag!, b.dataset.lib!); e.dataTransfer!.effectAllowed = 'copy'; } });
  library.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-lib]');
    if (b) { if (st.mode === 'logic') addNodeItem(b.dataset.lib!); else { const sel = st.selection.kind === 'component' ? M.findComponent(st.spec, st.selection.ids[0]!) : null; const parent = sel && M.isContainer(sel.c) ? String(sel.c.id) : sel?.parent ? String(sel.parent.id) : 'root'; const index = sel && !M.isContainer(sel.c) ? sel.index + 1 : undefined; void insertComponent(b.dataset.lib!, parent, index); } return; }
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tree]');
    if (t) { st.select('component', [t.dataset.tree!]); return; }
    const mv = (e.target as HTMLElement).closest<HTMLElement>('[data-tree-move]');
    if (mv) { const err = treeAction(st, mv.dataset.treeMove!); if (err) notify(err, true); }
  });

  function addNodeItem(item: string, at?: {x: number; y: number}) {
    if (item.startsWith('object:')) {
      const def = item === 'object:sol' ? SOL_PRICE_OBJECT : objects[Number(item.slice(7))]?.definition as M.Obj | undefined;
      if (!def) return;
      let id = '';
      st.update(s => { id = M.uniqueId(String(def.title ?? 'object').replace(/\W+/g, '').toLowerCase() || 'object', M.allIds(s)); s.objects.push({id, title: String(def.title ?? 'Market Object').slice(0, 80), output: 'number', unit: '', definition: def} as never); if (at) M.setPosition(s, id, at); });
      st.select('node', [id]); notify(`Added Market Object ${id}`);
      return;
    }
    addFromLibrary(st, item.startsWith('node:') || item.startsWith('preset:') || item.startsWith('var:') || item.startsWith('condition:') || item.startsWith('module:') ? item : `node:${item}`, at, notify);
  }
  async function moduleDef(id: string, version: number) {
    const key = refKey({id, version});
    if (!st.modules.has(key)) { const m = await api<{definition: unknown}>(`/api/modules/${encodeURIComponent(id)}/${version}`); st.addModule(key, parseModule(m.definition)); }
    return st.modules.get(key)!;
  }
  async function insertComponent(item: string, parent: string, index?: number) {
    const [kind, rest = ''] = item.split(/:(.*)/s) as [string, string];
    try {
      if (kind === 'comp') { let id = ''; st.update(s => { id = M.addComponent(s, st.known, rest, parent, index); }); st.select('component', [id]); notify(`Added ${COMPONENT_TYPES.get(rest)?.label ?? rest}`); }
      else {
        const [mid, ver, ...title] = rest.split('|');
        const def = await moduleDef(mid!, Number(ver));
        if (kind === 'layout') { let id = ''; st.update(s => { id = M.insertFragment(s, def.ui as M.Obj, parent, index); }); st.select('component', [id]); notify(`Inserted layout “${def.title}”`); }
        else if (kind === 'fragment') {
          let id = '';
          st.update(s => { const node = M.addModuleNode(s, {id: mid!, version: Number(ver)}, title.join('|')); id = M.addComponent(s, st.known, 'module_view', parent, index); const c = M.findComponent(s, id)!.c; c.node = node; });
          st.select('component', [id]); notify(`Inserted fragment “${def.title}”: connect its inputs in Logic mode`);
        }
      }
    } catch (e) { notify((e as Error).message, true); }
  }

  // ── Properties ──────────────────────────────────────────────────────────
  function edgeHtml(id: string): string {
    const [binding, target] = id.split('->') as [string, string];
    const [node, port] = target.split('.') as [string, string];
    const head = binding.startsWith('$') ? null : binding.split('.')[0]!;
    const t = M.outputType(st.known, binding), accepts = M.portAccepts(st.spec, {node, port})?.accepts;
    const rec = head ? host?.session.node(head) : null;
    const v = binding.startsWith('$') ? host?.session.state()[binding.slice(1)] : rec ? (binding.includes('.') ? rec.outputs[binding.split('.')[1]!] : Object.values(rec.outputs)[0]) : undefined;
    return `<h3>Connection</h3><dl class="kv"><dt>From</dt><dd><code>${esc(binding)}</code> ${t ? esc(describeType(t)) : binding.startsWith('$') ? 'variable' : ''}</dd><dt>To</dt><dd><code>${esc(node)}.${esc(port)}</code> accepts ${esc(accepts?.join(' / ') ?? 'module input')}</dd><dt>Current value</dt><dd>${esc(valueSummary(v as Value | undefined))}</dd>${rec ? `<dt>Source status</dt><dd>${esc(rec.status)}${rec.error ? ` · ${esc(rec.error)}` : ''}</dd>` : ''}</dl><button type="button" class="secondary small" data-action="disconnect" data-edge="${esc(id)}">Disconnect</button>`;
  }
  function moduleSaveHtml(): string {
    const {kind, ids} = st.selection;
    if (!((kind === 'node' && ids.length) || (kind === 'component' && ids[0] && ids[0] !== 'root'))) return '';
    const what = kind === 'node' ? 'module' : 'layout';
    return `<details class="prop-section save-module"><summary>Save as reusable ${what}</summary><div class="stack">${deps.me ? `<label>Module title<input id="module-title" maxlength="60" value="${esc(kind === 'node' ? `${ids[0]} module` : `${ids[0]} layout`)}"></label><button type="button" class="secondary small" data-action="save-module">Save ${what} (version 1)</button><small class="help">Modules are versioned; apps pin a version. ${kind === 'node' ? 'Outside connections become typed inputs.' : 'Data bindings are removed: layouts hold presentation only.'}</small>` : '<small class="help">Sign in with a Solana wallet to save modules.</small>'}</div></details>`;
  }
  function renderProps() {
    if (st.mode === 'preview') { props.innerHTML = ''; return; }
    props.innerHTML = st.selection.kind === 'edge' && st.selection.ids[0] ? edgeHtml(st.selection.ids[0]) : propertiesHtml(st) + moduleSaveHtml();
  }
  props.addEventListener('change', e => {
    const t = e.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (t.dataset.connectControl) {
      const [node, port] = t.value.split('|');
      if (!node || !port) return;
      let r: M.ConnectResult = {ok: true};
      // Fit a numeric control's range to the values it will be compared with (if they are loaded).
      const cf = M.comparedField(st.spec, {node, port});
      let sample: number[] = [];
      if (cf && typeof cf.rows === 'string' && host) {
        const head = cf.rows.split('.')[0]!, rec = host.session.node(head);
        const v = rec ? (cf.rows.includes('.') ? rec.outputs[cf.rows.split('.')[1]!] : Object.values(rec.outputs)[0]) : undefined;
        if (v?.kind === 'table') sample = v.data.rows.map(row => row[cf.field]).filter((x): x is number => typeof x === 'number');
      }
      st.update(s => { r = M.connectControl(s, st.known, t.dataset.connectControl!, {node, port}, sample); });
      notify(r.ok ? `Connected to ${node}.${port}` : (r as {reason: string}).reason, !r.ok);
      return;
    }
    const err = applyField(st, t);
    if (err) notify(err, true);
  });
  props.addEventListener('click', async e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.dataset.selectVar) { st.select('var', [b.dataset.selectVar]); return; }
    if (b.dataset.clear) { st.update(s => M.setPath(s, b.dataset.clear!, undefined)); return; }
    if (b.dataset.removeItem) { st.update(s => M.removeItems(s, [b.dataset.removeItem!])); return; }
    const a = b.dataset.action;
    if (a === 'add-condition') st.update(s => { s.conditions.push({id: M.uniqueId('condition', M.allIds(s)), when: s.inputs[0] ? `$${s.inputs[0].id} > 0` : '1 > 0'}); });
    else if (a === 'add-event') st.update(s => { s.events.push({id: M.uniqueId('reset', new Set(s.events.map(x => x.id))), actions: [{reset: 'all'}]} as never); });
    else if (a === 'disconnect') { const [binding, target] = b.dataset.edge!.split('->') as [string, string]; const [node, port] = target.split('.'); st.update(s => M.disconnect(s, {node: node!, port: port!}, binding)); st.select('app'); }
    else if (a === 'group') { let g: string | null = null; st.update(s => { g = M.group(s, st.selection.ids); }); if (g) st.select('group', [g]); }
    else if (a === 'ungroup') st.update(s => M.ungroup(s, st.selection.ids));
    else if (a === 'duplicate') { let made: string[] = []; st.update(s => { made = M.duplicateNodes(s, st.selection.ids); }); st.select('node', made); }
    else if (a === 'delete') deleteSelection();
    else if (a === 'save-module') await saveModule(b);
  });
  async function saveModule(b: HTMLButtonElement) {
    const title = q<HTMLInputElement>('#module-title').value.trim() || 'Module';
    try {
      const def = st.selection.kind === 'node' ? M.moduleFromSelection(st.spec, st.known, st.selection.ids, title) : M.layoutModuleFrom(st.spec, st.selection.ids[0]!, title);
      b.disabled = true;
      const m = await api<ModuleSummary>('/api/modules', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({definition: def})});
      notify(`Saved “${m.title}” as module version ${m.version}`);
      await loadModules();
    } catch (e) { notify((e as Error).message, true); }
    finally { b.disabled = false; }
  }
  function deleteSelection() {
    const {kind, ids} = st.selection;
    if (kind === 'component') { const err = treeAction(st, 'delete'); if (err) notify(err, true); }
    else if ((kind === 'node' || kind === 'var') && ids.length) { st.update(s => M.removeItems(s, ids)); st.select('app'); notify(`Deleted ${ids.join(', ')}`); }
    else if (kind === 'group') { st.update(s => M.ungroup(s, ids)); st.select('app'); }
  }

  // ── Runtime host (canvas in design, app in preview, headless in logic) ──
  function selectionStyle() {
    let s = el.querySelector<HTMLStyleElement>('#sel-style');
    if (!s) { s = document.createElement('style'); s.id = 'sel-style'; el.append(s); }
    const id = st.mode === 'design' && st.selection.kind === 'component' ? st.selection.ids[0] : undefined;
    s.textContent = id ? `#canvas [data-cid="${CSS.escape(id)}"]{outline:2px solid var(--accent);outline-offset:2px}` : '';
  }
  // What the running host was built from: a debounced remount with nothing new is skipped, so a
  // late remount never restarts a session (and its inputs, passes and loads) for no reason.
  let mountedKey = '';
  const hostKey = () => `${st.mode === "design"}|${view}|${scenario}|${st.revision}|${st.modules.size}`;
  function mountHost() {
    mountedKey = hostKey();
    const prev = host?.session, moved: Record<string, string | number | boolean | null> = {};
    if (prev) for (const [k, v] of Object.entries(prev.state())) if (v !== prev.app.vars.get(k)?.initial) moved[k] = v;
    host?.dispose(); host = null;
    applyAppearance(q('#device'), st.spec);
    const app = st.app;
    if (!app?.ok) {
      canvas.innerHTML = `<div class="notice error canvas-error"><b>Fix ${st.errors().length} problem${st.errors().length === 1 ? '' : 's'} to run the app.</b><ul>${st.errors().slice(0, 6).map(d => `<li><code>${esc(d.path)}</code> ${esc(d.message)}</li>`).join('')}</ul></div>`;
      q('#preview-sources').innerHTML = ''; q('#preview-attribution').innerHTML = '';
      return;
    }
    host = mountV3(canvas, app, {view: () => ({mode: view, scenario}), load, design: st.mode === 'design', initialState: moved, onPass: onPass});
    selectionStyle();
  }
  const remount = debounce(() => { if (hostKey() !== mountedKey) mountHost(); }, 120);
  function onPass(s: Session, pass: PassInfo) {
    passes.unshift({...pass, at: new Date().toLocaleTimeString()}); passes.length = Math.min(passes.length, 50);
    logic?.markRan(pass.recomputed, new Map(s.app.order.map(id => [id, valueSummary(Object.values(s.node(id)?.outputs ?? {})[0])])));
    q('#preview-attribution').innerHTML = appAttributionHtml(s);
    const open = !!q('#preview-sources').querySelector('details')?.open;
    q('#preview-sources').innerHTML = appSourcesHtml(s);
    if (open) q('#preview-sources').querySelector('details')!.open = true;
    const failed = s.app.order.map(id => [id, s.node(id)!] as const).find(([, r]) => r.status === 'unavailable');
    const loading = s.app.order.some(id => s.node(id)!.status === 'loading');
    if (failed) notify(`${failed[0]}: ${failed[1].error ?? 'data unavailable'}`, true);
    else if (!loading && !messageShowing && pass.recomputed.length) status.className = "status-line", status.textContent = `${view === 'demo' ? `Synthetic data · ${scenario}` : view === 'live' ? 'Live data through the FOUNDRY gateway' : 'Historical data'} · pass ${pass.pass}: ${pass.recomputed.length} node${pass.recomputed.length === 1 ? '' : 's'} in ${pass.ms.toFixed(1)} ms`;
    if (panel === 'debugger' || panel === 'data' || panel === 'results') renderPanel();
  }

  // ── Bottom panels ───────────────────────────────────────────────────────
  function valueSummary(v: Value | undefined): string {
    if (!v) return '—';
    if (v.kind === 'number') return v.value === null ? 'unavailable' : `${formatNumber(v.value)}${v.unit ? ` ${v.unit}` : ''}`;
    if (v.kind === 'table') return `${v.data.rows.length} rows × ${v.data.fields.length} fields`;
    if (v.kind === 'series') return `${v.data.points.length} points`;
    return String((v as {value?: unknown}).value ?? v.kind);
  }
  function resultPanel(): string {
    const session = host?.session;
    if (!session) return '<p class="muted">Load an application to inspect its result.</p>';
    const tables = session.app.order.flatMap(id => Object.values(session.node(id)?.outputs ?? {}).filter(v => v.kind === 'table').map(value => ({id, value})));
    const selected = st.selection.kind === 'node' ? st.selection.ids[0] : '';
    const result = tables.find(t => t.id === selected) ?? tables.at(-1);
    if (!result || result.value.kind !== 'table') return '<p class="muted">Select Data inspector for scalar values, price series and execution details.</p>';
    const data = result.value.data;
    const preferred = ['name', 'liquidity', 'volume_24h', 'change_24h'];
    const fields = data.fields.some(f => f.name === 'liquidity') ? preferred.map(name => data.fields.find(f => f.name === name)).filter((f): f is typeof data.fields[number] => !!f) : data.fields.slice(0, 5);
    const label = [...st.spec.sources, ...st.spec.graph].find(n => n.id === result.id)?.label ?? result.id;
    return `<div class="result-heading"><span>${esc(label)}</span><span class="muted">${data.rows.length} rows · first ${Math.min(5, data.rows.length)} shown</span></div>${data.rows.length ? `<div class="tablewrap"><table><thead><tr>${fields.map(f => `<th>${esc(f.label)}</th>`).join('')}</tr></thead><tbody>${data.rows.slice(0, 5).map(row => `<tr>${fields.map(f => `<td>${formatCell(row[f.name], f)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">No rows match. Adjust a threshold or inspect the source in Data inspector.</p>'}`;
  }
  function dataPanel(): string {
    const s = host?.session;
    if (!s) return '<div class="empty">The app is not running (fix the problems first).</div>';
    const ids = s.app.order.filter(id => !s.app.owner?.has(id) || true);
    const pick = st.selection.kind === 'node' && st.selection.ids[0] && s.app.nodes.has(st.selection.ids[0]) ? st.selection.ids[0] : dataNode && s.app.nodes.has(dataNode) ? dataNode : ids[ids.length - 1] ?? '';
    const r = pick ? s.node(pick) : undefined;
    const outs = Object.entries(r?.outputs ?? {});
    const table = (v: Value) => v.kind === 'table' ? `<div class="tablewrap"><table><thead><tr>${v.data.fields.map(f => `<th title="${esc(f.type)}${f.unit ? ` · ${esc(f.unit)}` : ''}">${esc(f.label)}</th>`).join('')}</tr></thead><tbody>${v.data.rows.slice(0, 25).map(row => `<tr>${v.data.fields.map(f => `<td>${formatCell(row[f.name], f)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${v.data.rows.length > 25 ? `<small class="help">First 25 of ${v.data.rows.length} rows</small>` : ''}` : '';
    const p = r?.provenance;
    return `<div class="row"><label class="inline">Node<select id="data-node">${ids.map(id => `<option value="${esc(id)}"${id === pick ? ' selected' : ''}>${esc(id)} · ${esc(s.app.nodes.get(id)!.type.label)}</option>`).join('')}</select></label>${r ? `<span class="status ${esc(r.status)}">${esc(r.status)}</span> <small class="muted">${r.runs} run${r.runs === 1 ? '' : 's'} · ${r.ms.toFixed(1)} ms · pass ${r.pass}</small>` : ''}</div>${r?.error ? `<div class="notice error">${esc(r.error)}</div>` : ''}${outs.map(([k, v]) => `<div class="data-out"><b>${esc(k)}</b> <small class="muted">${esc(describeType(s.app.nodes.get(pick)!.outputs[k]!))}</small> · ${esc(valueSummary(v))}${table(v)}</div>`).join('')}${p ? `<dl class="kv"><dt>Provider</dt><dd>${esc(p.provider)}</dd><dt>Endpoint</dt><dd><code>${esc(p.endpoint)}</code></dd><dt>Mode</dt><dd>${esc(p.mode)}</dd><dt>Freshness</dt><dd>${esc(p.freshness)}${p.note ? ` · ${esc(p.note)}` : ''}</dd><dt>Retrieved</dt><dd>${esc(p.retrievedAt ?? '—')}</dd></dl>` : ''}<h4>State</h4><dl class="kv">${Object.entries(s.state()).map(([k, v]) => `<dt>$${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join('')}</dl>`;
  }
  function versionsPanel(): string {
    const pubs = project.published.map(p => `<li><a href="/foundry/p/${esc(p.id)}" target="_blank" rel="noopener">Published ${esc(p.at.slice(0, 16).replace('T', ' '))} ${icon('external')}</a> <code>${esc(p.contentHash.slice(0, 18))}…</code></li>`).join('');
    return `<div class="row"><button type="button" class="secondary small" data-act="checkpoint">Save version</button><small class="help">Versions are kept in this browser with the project. Compare shows what changed since a version.</small></div>${project.checkpoints.length ? `<ul class="versions">${project.checkpoints.map(c => `<li class="row between"><span><b>${esc(c.label)}</b> <small class="muted">${esc(c.at.slice(0, 19).replace('T', ' '))}${c.publication ? ' · published' : ''}</small></span><span class="row"><button type="button" class="secondary small" data-compare="${esc(c.id)}">Compare with current</button><button type="button" class="secondary small" data-restore="${esc(c.id)}">Restore</button></span></li>`).join('')}</ul>` : '<div class="empty">No saved versions yet.</div>'}<div id="compare"></div>${pubs ? `<h4>Published</h4><ul>${pubs}</ul>` : ''}`;
  }
  function specPanel(): string {
    return `<div class="row"><button type="button" class="secondary small" data-act="export">Export application file</button><label class="button secondary small file">Import application file<input type="file" id="import-file" accept=".json,application/json" hidden></label><button type="button" class="secondary small" data-act="apply-json">Apply JSON</button><small class="help">Exports hold your configuration and module references only, never provider data.</small></div><textarea id="spec-json" rows="14" spellcheck="false" aria-label="Specification JSON">${esc(JSON.stringify(st.spec, null, 2))}</textarea>`;
  }
  function renderPanel() {
    const body = q('#panel-body');
    const errs = st.errors(), warns = st.diagnostics().filter(d => d.severity === 'warning');
    q('#count-problems').innerHTML = errs.length ? ` ${errs.length}` : warns.length ? ` ·${warns.length}` : `${icon('check')}<span class="sr-only"> none</span>`;
    q('.ws-bottom').dataset.collapsed = String(!panelOpened && !errs.length && !warns.length);
    q('#count-problems').className = `count${errs.length ? ' bad' : ''}`;
    for (const b of el.querySelectorAll<HTMLElement>('[data-panel]')) b.setAttribute('aria-selected', String(b.dataset.panel === panel));
    body.setAttribute('aria-labelledby', `tab-${panel}`);
    if (panel === 'results') body.innerHTML = resultPanel();
    else if (panel === 'problems') body.innerHTML = errs.length || warns.length ? `<ul class="diagnostics" id="diagnostics">${[...errs, ...warns].map(d => `<li class="${d.severity === 'error' ? 'bad' : 'muted'}"><button type="button" class="linkish" data-goto="${esc(d.node ?? '')}" data-path="${esc(d.path)}"><code>${esc(d.path)}</code></button> ${esc(d.message)}</li>`).join('')}</ul>` : '<div class="empty" id="diagnostics">No problems. The app compiles and can be published.</div>';
    else if (panel === 'debugger') body.innerHTML = `<div class="debug"><div><h4>Execution passes</h4><ol class="passes">${passes.map(p => `<li><b>#${p.pass}</b> ${esc(p.reason)} · ${p.recomputed.length} recomputed · ${p.ms.toFixed(1)} ms${p.timedOut ? ' · <span class="bad">timed out</span>' : ''} <small class="muted">${esc(p.at)}</small><br><small>${p.recomputed.map(r => `<code>${esc(r)}</code>`).join(' ')}</small></li>`).join('') || '<li class="muted">No passes yet</li>'}</ol></div><div id="exec">${host ? inspectorHtml(host.session) : ''}</div></div>`;
    else if (panel === 'data') body.innerHTML = dataPanel();
    else if (panel === 'versions') body.innerHTML = versionsPanel();
    else body.innerHTML = specPanel();
  }
  q('.panel-tabs').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-panel]');
    if (!b) return;
    // Clicking the selected tab of an open panel folds it back to the bar; any other click opens it.
    panelOpened = !(b.dataset.panel === panel && panelOpened);
    panel = b.dataset.panel!; renderPanel();
  });
  q('#panel-body').addEventListener('change', async e => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'data-node') { dataNode = t.value; renderPanel(); }
    if (t.id === 'import-file' && t.files?.[0]) {
      try { const next = M.parseImport(JSON.parse(await t.files[0].text())); st.replace(next); notify(`Imported “${next.title}”`); }
      catch (err) { notify(`Import failed: ${(err as Error).message}`, true); }
    }
  });
  q('#panel-body').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!b) return;
    if (b.dataset.goto !== undefined) { goToProblem(b.dataset.goto, b.dataset.path!); return; }
    if (b.dataset.act === 'checkpoint') { checkpoint(); return; }
    if (b.dataset.act === 'export') { exportFile(); return; }
    if (b.dataset.act === 'apply-json') {
      try { const next = JSON.parse(q<HTMLTextAreaElement>('#spec-json').value); st.replace(next); notify('Specification applied'); } catch (err) { notify(`Invalid JSON: ${(err as Error).message}`, true); }
      return;
    }
    const c = project.checkpoints.find(x => x.id === (b.dataset.compare ?? b.dataset.restore));
    if (c && b.dataset.compare) {
      let changes: {path: string; kind?: string; op?: string}[] = [];
      try { changes = diffSpecs(c.spec as never, parseSpecV3(st.spec) as never) as never; } catch { notify('Fix structural problems to compare', true); return; }
      q('#compare').innerHTML = `<h4>Changes since “${esc(c.label)}”</h4>${changes.length ? `<ul class="changes">${changes.slice(0, 80).map(ch => `<li><code>${esc(ch.path)}</code> ${esc(String(ch.kind ?? ch.op ?? 'changed'))}</li>`).join('')}</ul>` : '<p class="muted">No differences.</p>'}`;
    } else if (c && b.dataset.restore) { st.replace(structuredClone(c.spec) as M.Spec); notify(`Restored “${c.label}” (undo to go back)`); }
  });
  function goToProblem(node: string, path: string) {
    const m = /^ui(\.children\.\d+|\.tabs\.\d+\.children\.\d+)*/.exec(path);
    if (node) { st.setMode('logic'); st.select('node', [node]); return; }
    const top = /^(inputs)\.(\d+)/.exec(path);
    if (top) { const v = st.spec.inputs[Number(top[2])]; if (v) { st.select('var', [v.id]); return; } }
    if (m && m[0] !== 'ui') { const c = M.getPath(st.spec, m[0]) as M.Obj | undefined; if (c?.id) { st.setMode('design'); st.select('component', [String(c.id)]); return; } }
    st.select('app');
  }
  function checkpoint(label?: string, publication?: string) {
    try { project.spec = structuredClone(st.spec); addCheckpoint(project, label ?? `Version ${project.checkpoints.length + 1}`, publication); notify('Version saved'); if (panel === 'versions') renderPanel(); }
    catch (err) { notify(`Cannot save a version with structural problems: ${(err as Error).message}`, true); }
  }
  function exportFile() {
    try {
      const env = M.exportEnvelope(st.spec);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(env, null, 2)], {type: 'application/json'}));
      a.download = `${st.spec.title.replace(/[^\w-]+/g, '-').toLowerCase() || 'application'}.foundry.json`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      notify('Exported the application configuration');
    } catch (err) { notify(`Fix structural problems before exporting: ${(err as Error).message}`, true); }
  }

  // ── Publishing ──────────────────────────────────────────────────────────
  const dialog = q<HTMLDialogElement>('#publish-dialog');
  async function openPublish() {
    q('#publish-result').innerHTML = '';
    const errs = st.errors(), warns = st.diagnostics().filter(d => d.severity === 'warning');
    const check = (ok: boolean | null, text: string) => `<li class="${ok === null ? 'muted' : ok ? 'good' : 'bad'}">${text}</li>`;
    let server: {ok: boolean; diagnostics: {path: string; message: string; severity: string}[]} | null = null;
    q('#publish-checks').innerHTML = '<p class="muted">Validating with the server…</p>';
    dialog.showModal();
    try { server = await api('/api/validate', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({spec: st.spec})}); } catch { server = null; }
    const modulesUsed = st.known?.modules?.size ?? 0;
    const titled = st.spec.title.trim() !== '' && st.spec.title !== 'Untitled application';
    const canPublish = !errs.length && !!server?.ok && titled && (!!deps.me || deps.anonymousPublish);
    q('#publish-checks').innerHTML = `<ul class="checks" id="publish-checklist">
${check(!errs.length, errs.length ? `${errs.length} problem${errs.length > 1 ? 's' : ''} must be fixed (see Problems)` : 'Compiles with no errors')}
${check(server ? server.ok : false, server ? server.ok ? 'Server validation passed (same compiler, module versions resolved)' : `Server validation failed: ${esc(server.diagnostics.find(d => d.severity === 'error')?.message ?? 'see Problems')}` : 'Server validation unavailable')}
${check(titled, titled ? `Title: “${esc(st.spec.title)}”` : 'Give the application a title (it appears in the marketplace)')}
${check(st.app ? st.app.stats.nodes > 0 : false, `${st.app?.stats.nodes ?? 0} calculation nodes, ${st.app?.stats.components ?? 0} components${modulesUsed ? `, ${modulesUsed} pinned module version${modulesUsed > 1 ? 's' : ''}` : ''}`)}
${check(deps.me ? true : deps.anonymousPublish ? null : false, deps.me ? `Publishing as ${esc(deps.me.displayName)} (wallet verified)` : deps.anonymousPublish ? 'Publishing anonymously: the creator name is not verified' : 'Sign in with a Solana wallet to publish')}
${warns.length ? check(null, `${warns.length} suggestion${warns.length > 1 ? 's' : ''}: ${esc(warns.slice(0, 2).map(w => w.message).join('; '))}`) : ''}
${check(null, 'Published versions are immutable. Provider data is never stored with the app; viewers load it through the FOUNDRY gateway with attribution.')}
</ul>`;
    q<HTMLButtonElement>('#publish-confirm').disabled = !canPublish;
    const form = deps.me ? deps.publishForm : undefined;
    const cur = form?.current;
    const opt = (list: {id: string; label?: string}[], v: string | undefined) => list.map(o => `<option value="${esc(o.id)}" ${o.id === v ? 'selected' : ''}>${esc(o.label ?? o.id)}</option>`).join('');
    q('#publish-settings').innerHTML = form ? `<fieldset class="stack publish-settings"><legend>Publication settings${cur ? ' <small class="muted">(this application is already published; a new version will be added)</small>' : ''}</legend>
<div class="row wrap"><label>Visibility<select name="visibility">${opt([{id: 'public', label: 'Public: listed in discovery'}, {id: 'unlisted', label: 'Unlisted: only people with the link'}], cur?.visibility)}</select></label>
<label>Category<select name="category">${opt(form.categories, cur?.category)}</select></label>
<label>Remixing<select name="remixPolicy">${opt([{id: 'open', label: 'Allow remixes'}, {id: 'closed', label: 'No remixes'}], cur?.remixPolicy)}</select></label>
<label>License<select name="license">${opt(form.licenses, cur?.license ?? 'CC-BY-4.0')}</select></label></div>
<label>Tags <small class="muted">comma separated</small><input name="tags" maxlength="120" value="${esc((cur?.tags ?? []).join(', '))}"></label>
<label>Release notes<input name="notes" maxlength="500" placeholder="What changed in this version"></label></fieldset>` : '';
  }
  q('#publish').addEventListener('click', () => void openPublish());
  q('#publish-confirm').addEventListener('click', async () => {
    const b = q<HTMLButtonElement>('#publish-confirm');
    b.disabled = true;
    try {
      const fs = q('#publish-settings').querySelector('fieldset');
      const val = (n: string) => (fs?.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`)?.value ?? '').trim();
      const settings: PublishSettings | undefined = fs ? {visibility: val('visibility'), category: val('category'), remixPolicy: val('remixPolicy'), license: val('license'), notes: val('notes'), tags: val('tags').split(',').map(t => t.trim()).filter(Boolean)} : undefined;
      const item = await deps.publish(structuredClone(st.spec), project.parent, settings);
      project.published.unshift({id: item.id, at: item.createdAt, contentHash: item.contentHash});
      checkpoint(`Published ${item.createdAt.slice(0, 16).replace('T', ' ')}`, item.id);
      if (deps.publishForm && settings) deps.publishForm.current = {...settings, notes: ''};
      q('#publish-result').innerHTML = `<div class="notice good">Published ${esc(item.label)}. <a class="publishlink" href="${esc(item.link)}" target="_blank" rel="noopener"><u>Open public page</u> ${icon('external')}</a><br><small>Content hash <code>${esc(item.contentHash)}</code></small></div>`;
    } catch (e) { q('#publish-result').innerHTML = `<div class="notice error">${esc((e as Error).message)}</div>`; b.disabled = false; }
  });

  // ── Modes, toolbar, keyboard ────────────────────────────────────────────
  function applyMode() {
    root.dataset.mode = st.mode;
    root.dataset.bottom = st.mode === 'preview' ? 'hidden' : panelPrefs.bottom ? 'shown' : 'hidden';
    for (const b of el.querySelectorAll<HTMLElement>('.modes [data-mode]')) b.setAttribute('aria-selected', String(b.dataset.mode === st.mode));
    if (st.mode === 'logic' && !logic) logic = mountLogic(q('#logic'), st, notify);
    renderLibrary(); renderProps(); mountHost();
  }
  q('.modes').addEventListener('click', e => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-mode]'); if (b) st.setMode(b.dataset.mode as Mode); });
  q('.modes').addEventListener('keydown', e => {
    const order: Mode[] = ['logic', 'design', 'preview'];
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = order[(order.indexOf(st.mode) + (e.key === 'ArrowRight' ? 1 : 2)) % 3]!;
    st.setMode(next); q(`#mode-${next}`).focus();
  });
  q('#undo').addEventListener('click', () => st.undo());
  q('#redo').addEventListener('click', () => st.redo());
  q('#checkpoint').addEventListener('click', () => checkpoint());
  el.querySelector('#save-draft')?.addEventListener('click', async () => {
    const b = q<HTMLButtonElement>('#save-draft');
    b.disabled = true;
    try { const d = await deps.saveDraft!(structuredClone(st.spec), project.draftId); project.draftId = d.id; saveProject(project); b.textContent = 'Saved to account'; setTimeout(() => { b.textContent = 'Save to account'; }, 1500); }
    catch (e) { notify((e as Error).message, true); }
    finally { b.disabled = false; }
  });
  const name = q<HTMLInputElement>('#project-name');
  name.addEventListener('input', () => st.update(s => { s.title = name.value.slice(0, 70); }, 'title'));
  q('#viewport').addEventListener('change', e => { viewport = (e.target as HTMLSelectElement).value as Viewport; q('#device').style.width = VIEWPORTS[viewport]; q('#device').dataset.viewport = viewport; });
  q('#data-mode').addEventListener('change', e => { view = (e.target as HTMLSelectElement).value as ViewMode; q('#scenario-label').hidden = view !== 'demo'; mountHost(); });
  q('#scenario').addEventListener('change', e => { scenario = (e.target as HTMLSelectElement).value; mountHost(); });
  q('#refresh').addEventListener('click', () => { cache.clear(); mountHost(); });
  el.addEventListener('keydown', e => {
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    const typing = (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]');
    if (mod && k === 'z' && !typing) { e.preventDefault(); if (e.shiftKey) st.redo(); else st.undo(); return; }
    if (mod && k === 'y' && !typing) { e.preventDefault(); st.redo(); return; }
    if (st.mode === 'design' && st.selection.kind === 'component' && !typing) {
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); }
      else if (mod && k === 'd') { e.preventDefault(); treeAction(st, 'duplicate'); }
      else if (e.altKey && e.key.startsWith('Arrow')) { e.preventDefault(); const err = treeAction(st, {ArrowUp: 'up', ArrowDown: 'down', ArrowRight: 'in', ArrowLeft: 'out'}[e.key]!); if (err) notify(err, true); }
      else if (e.key === 'Escape') st.select('app');
    }
  });
  wireCanvas(canvas, q('#drop-indicator'), st, notify, (item, parent, index) => void insertComponent(item, parent, index));

  // ── Change propagation ─────────────────────────────────────────────────
  const save = debounce(() => {
    project.spec = structuredClone(st.spec);
    try { saveProject(project); q('#save-state').textContent = 'Saved'; } catch (e) { q('#save-state').textContent = 'Not saved'; notify(`Autosave failed: ${(e as Error).message}`, true); }
  }, 400);
  st.on(c => {
    if (c === 'spec' || c === 'modules') {
      q('#save-state').textContent = 'Saving…'; save();
      q<HTMLButtonElement>('#undo').disabled = !st.canUndo; q<HTMLButtonElement>('#redo').disabled = !st.canRedo;
      if (document.activeElement !== name) name.value = st.spec.title;
      if (st.errors().length) { panel = 'problems'; panelOpened = true; root.dataset.bottom = 'shown'; } renderProps(); if (st.mode === 'design') renderLibrary(); renderPanel(); remount();
    } else if (c === 'selection') { if (st.selection.kind !== 'app') { panelPrefs.right = true; root.dataset.right = 'shown'; el.querySelector('[data-toggle-panel=right]')?.setAttribute('aria-pressed', 'true'); } renderProps(); if (st.mode === 'design') { const h = el.querySelector('#hierarchy'); if (h) h.innerHTML = hierarchyHtml(st); } selectionStyle(); if (panel === 'data' || panel === 'results') renderPanel(); }
    else if (c === 'mode') applyMode();
  });

  async function loadModules() {
    try { modules = await api<ModuleSummary[]>('/api/modules?limit=60'); } catch { modules = []; }
    renderLibrary();
  }
  if (st.mode !== 'preview' && st.spec.title === 'Scout' && st.spec.graph.length === 3 && st.spec.graph.some(n => n.id === 'filtered')) st.selection = {kind: 'node', ids: ['filtered']};
  name.value = st.spec.title;
  q<HTMLButtonElement>('#undo').disabled = true; q<HTMLButtonElement>('#redo').disabled = true;
  applyMode(); renderPanel();
  void loadCatalogModes().then(() => mountHost());
  void loadModules();
  if (deps.me) void client.marketObjects().then(o => { objects = o; renderLibrary(); }).catch(() => {});
  const beforeUnload = () => { project.spec = structuredClone(st.spec); try { saveProject(project); } catch { /* storage full */ } };
  addEventListener('beforeunload', beforeUnload);
  return () => { removeEventListener('beforeunload', beforeUnload); host?.dispose(); logic?.dispose(); };
}
