// Browser host for v3 applications. Owns only DOM concerns: it renders the component tree once,
// then after every recomputation patches exactly the components whose nodes or variables changed
// (a slider being dragged keeps focus because its own element is never replaced). Controls write to
// session state; buttons dispatch events; data loads go through the market API via the loader.
import {formatNumber} from '../src/core/app/format.ts';
import {componentDeps, parentColumns, renderApp, renderComponent, type UiState} from '../src/core/app/render.ts';
import {inspectorHtml} from '../src/core/app/inspector.ts';
import {createSession, type PassInfo, type Session} from '../src/core/app/session.ts';
import {createLoader, type ViewMode} from '../src/core/app/loader.ts';
import type {CompiledApp} from '../src/core/app/compile.ts';
import type {DataRequest, LoadedData, Scalar} from '../src/core/app/types.ts';
import type {DataMode} from '../src/core/market/object.ts';
import {esc} from '../src/core/format.ts';
import {client} from './api.ts';

let liveModes: Map<string, DataMode> | null = null, liveConfigured = false;
/** Each catalog entry's own non-fixture mode (latest observations are `live`, history is `historical`). */
export async function loadCatalogModes(): Promise<void> {
  if (liveModes) return;
  try {
    const catalog = await client.marketCatalog();
    liveConfigured = catalog.configured;
    liveModes = new Map(catalog.entries.map(e => [e.id, e.mode]));
  } catch { liveModes = new Map(); }
}

/** Players open on live data when this server has a CoinGecko key, so viewers see real numbers first;
 *  synthetic fixtures stay one choice away. Call after loadCatalogModes(). Studio keeps its own default. */
export function applyDefaultMode(mode: HTMLSelectElement, scenario?: HTMLSelectElement): void {
  if (!liveConfigured || ![...mode.options].some(o => o.value === 'live')) return;
  mode.value = 'live';
  if (scenario) scenario.disabled = true;
}

export const browserLoader = (view: () => {mode: ViewMode; scenario: string}) => createLoader({
  market: (source, mode, scenario) => client.market(source, mode, scenario),
  dataset: (id, mode, params) => client.marketDataset(id, mode, params),
  resolve: (definition, mode) => client.resolveObject(definition, mode),
  liveMode: id => liveModes?.get(id) ?? 'live',
}, view);

export interface HostOptions {
  view: () => {mode: ViewMode; scenario: string};
  /** Overrides the default loader (the studio wraps it with a cache). */
  load?: (req: DataRequest) => Promise<LoadedData>;
  wallet?: string | null;
  inspector?: HTMLElement | null;
  onPass?: (session: Session, pass: PassInfo) => void;
  /** Studio design mode: components are selectable and draggable, controls and buttons are inert
   *  (tabs still switch so their contents can be edited). */
  design?: boolean;
  /** Restores input values (e.g. a slider the creator moved before an edit). */
  initialState?: Readonly<Record<string, Scalar>>;
}

export interface Host { session: Session; dispose(): void; patches(): number }

export function mountV3(el: HTMLElement, app: CompiledApp, opts: HostOptions): Host {
  const session = createSession(app, {load: opts.load ?? browserLoader(opts.view), wallet: opts.wallet ?? null});
  const ui: UiState = {tabs: {}, ...(opts.design ? {design: true} : {})};
  const deps = componentDeps(app), cols = parentColumns(app);
  let previous: Record<string, Scalar> = session.state(), patched = 0, timer: ReturnType<typeof setInterval> | undefined;

  const patch = (id: string) => {
    const node = el.querySelector<HTMLElement>(`[data-cid="${CSS.escape(id)}"]`), c = app.components.get(id);
    if (!node || !c) return;
    const active = document.activeElement;
    if (c.type.group === 'control' && active && node.contains(active)) {
      // Keep the control the viewer is using; only refresh its displayed value.
      const out = node.querySelector('output');
      if (out && active instanceof HTMLInputElement) out.textContent = formatNumber(active.valueAsNumber, out.dataset.unit ?? '');
      return;
    }
    const tmp = document.createElement('div');
    tmp.innerHTML = renderComponent(c, session, ui, cols.get(id));
    node.replaceWith(tmp.firstElementChild!);
    patched++;
  };

  const draw = (pass: PassInfo) => {
    const changedNodes = new Set(pass.recomputed), now = session.state();
    const changedVars = new Set(Object.keys(now).filter(k => now[k] !== previous[k]));
    previous = now;
    // Outermost first: a re-rendered container already contains fresh children.
    const fresh = new Set<string>();
    for (const [id, d] of deps) {
      if (![...d.nodes].some(n => changedNodes.has(n)) && ![...d.vars].some(v => changedVars.has(v))) continue;
      if ([...fresh].some(f => el.querySelector(`[data-cid="${CSS.escape(f)}"] [data-cid="${CSS.escape(id)}"]`))) continue;
      patch(id); fresh.add(id);
    }
    if (opts.inspector) opts.inspector.innerHTML = inspectorHtml(session);
    opts.onPass?.(session, pass);
  };

  const showError = (target: HTMLElement, message: string | null) => {
    const wrap = target.closest('[data-cid]')!;
    let msg = wrap.querySelector<HTMLElement>('.ctl-error');
    if (!message) { msg?.remove(); target.removeAttribute('aria-invalid'); return; }
    if (!msg) { msg = document.createElement('small'); msg.className = 'ctl-error bad'; msg.setAttribute('role', 'alert'); wrap.append(msg); }
    msg.textContent = message; target.setAttribute('aria-invalid', 'true');
  };
  const onControl = (e: Event) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const name = t.dataset.var;
    if (!name || ui.design) return;
    if (e.type === 'input' && !(t instanceof HTMLInputElement && t.type === 'range')) return; // live updates for sliders only
    const value = t instanceof HTMLInputElement && t.type === 'checkbox' ? t.checked : t instanceof HTMLInputElement && (t.type === 'number' || t.type === 'range') ? (t.value === '' ? null : t.valueAsNumber) : t.value;
    const r = session.set(name, value);
    showError(t, r.ok ? null : r.error);
    const out = t.closest('[data-cid]')?.querySelector('output');
    if (out && r.ok && t instanceof HTMLInputElement) out.textContent = formatNumber(t.valueAsNumber, out.dataset.unit ?? '');
  };
  const onClick = (e: Event) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-event], button[data-tab], button[data-sort]');
    if (!b || ui.design && !b.dataset.tab) return;
    if (b.dataset.sort) {
      // Presentation only: re-orders the rendered rows; the graph and its results are unchanged.
      const id = b.dataset.sort, field = b.dataset.field!, cur = ui.sorts?.[id];
      ui.sorts = {...ui.sorts, [id]: {field, dir: cur?.field === field && cur.dir === 'desc' ? 'asc' : 'desc'}};
      patch(id);
      el.querySelector<HTMLElement>(`[data-cid="${CSS.escape(id)}"] button[data-field="${CSS.escape(field)}"]`)?.focus();
      return;
    }
    if (b.dataset.tab) { ui.tabs[b.dataset.tab] = Number(b.dataset.index); patch(b.dataset.tab); el.querySelector<HTMLElement>(`#tab-${CSS.escape(b.dataset.tab)}-${b.dataset.index}`)?.focus(); return; }
    const r = session.dispatch(b.dataset.event!);
    if (!r.ok) showError(b, r.error);
  };

  el.innerHTML = renderApp(session, ui);
  el.addEventListener('input', onControl);
  el.addEventListener('change', onControl);
  el.addEventListener('click', onClick);
  const off = session.subscribe(draw);
  session.start();
  for (const [k, v] of Object.entries(opts.initialState ?? {})) if (app.vars.get(k)?.input && session.state()[k] !== v) session.set(k, v);
  el.innerHTML = renderApp(session, ui); // reflect the loading state of the first pass
  if (opts.inspector) opts.inspector.innerHTML = inspectorHtml(session);
  if (app.spec.refresh.mode === 'interval') timer = setInterval(() => session.refresh(), app.spec.refresh.intervalSeconds * 1000);
  return {
    session, patches: () => patched,
    dispose() { off(); session.dispose(); if (timer) clearInterval(timer); el.removeEventListener('input', onControl); el.removeEventListener('change', onControl); el.removeEventListener('click', onClick); },
  };
}

/** Compile diagnostics as an accessible list. */
export const diagnosticsHtml = (app: CompiledApp, onlyErrors = false) => {
  const list = app.diagnostics.filter(d => !onlyErrors || d.severity === 'error');
  return list.length ? `<ul class="diagnostics">${list.map(d => `<li class="${d.severity === 'error' ? 'bad' : 'muted'}" data-path="${esc(d.path)}"><code>${esc(d.path)}</code> ${esc(d.message)}</li>`).join('')}</ul>` : '';
};
