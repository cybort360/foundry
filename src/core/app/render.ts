// Schema-driven renderer: turns the compiled component tree plus the session's current values into
// HTML strings. Isomorphic (no DOM), so it runs in Node tests and in the browser host, which patches
// one component at a time (`renderComponent`) after each recomputation.
import {explorerUrl} from '../solana/network.ts';
import {esc} from '../format.ts';
import {icon} from '../icons.ts';
import type {Expr} from '../expr/index.ts';
import type {DatasetCell, FieldSpec} from '../market/values.ts';
import {barChart, candleChart, lineChart, scatterChart, type LineSeries} from './charts.ts';
import type {CompiledApp, CompiledComponent, ResolvedBinding} from './compile.ts';
import {formatCell, formatNumber, formatValue} from './format.ts';
import {markdown} from './markdown.ts';
import type {Session} from './session.ts';
import type {Scalar, Value} from './types.ts';

export interface UiState {
  tabs: Record<string, number>;
  /** Viewer-chosen sort per sortable table (presentation only: the calculation graph is unchanged). */
  sorts?: Record<string, {field: string; dir: 'asc' | 'desc'}>;
  /** Studio design mode: components are draggable and hidden ones stay visible (dimmed). */
  design?: boolean;
}

/** Nodes and variables each component reads, so the host re-renders only what changed. */
export interface ComponentDeps { nodes: Set<string>; vars: Set<string> }

function exprDeps(e: Expr | undefined, d: ComponentDeps) {
  if (!e) return;
  if (e.k === 'ref') d.nodes.add(e.name);
  else if (e.k === 'input') d.vars.add(e.name);
  else if (e.k === 'unary') exprDeps(e.arg, d);
  else if (e.k === 'binary') { exprDeps(e.left, d); exprDeps(e.right, d); }
  else if (e.k === 'call') e.args.forEach(a => exprDeps(a, d));
}

export function componentDeps(app: CompiledApp): Map<string, ComponentDeps> {
  const out = new Map<string, ComponentDeps>();
  for (const c of app.components.values()) {
    const d: ComponentDeps = {nodes: new Set(), vars: new Set()};
    for (const b of Object.values(c.slots).flat()) { if (b.kind === 'node') d.nodes.add(b.node); if (b.kind === 'var') d.vars.add(b.var); }
    exprDeps(c.visible, d);
    for (const r of c.refs) (r[0] === '@' ? d.nodes : d.vars).add(r.slice(1));
    if (c.type.controls) d.vars.add(c.config.var as string);
    out.set(c.id, d);
  }
  return out;
}

const STATUS_TEXT = {idle: 'Waiting to load', loading: 'Loading…', unavailable: 'Data unavailable', error: 'Calculation error', blocked: 'Unavailable'} as const;

/** The state of every node a component reads: the first non-ok one wins. */
function problem(session: Session, c: CompiledComponent): string | null {
  for (const b of Object.values(c.slots).flat()) {
    if (b.kind !== 'node') continue;
    const r = session.node(b.node);
    if (!r || r.status === 'ok') continue;
    if (r.status === 'loading' || r.status === 'idle') return `<div class="loading" aria-busy="true">${STATUS_TEXT[r.status]}</div>`;
    return `<div class="notice ${r.status === 'error' ? 'error' : ''}" data-status="${r.status}"><b>${STATUS_TEXT[r.status]}.</b> ${esc(r.error ?? '')}</div>`;
  }
  return null;
}

const one = (session: Session, b: ResolvedBinding | ResolvedBinding[] | undefined): Value | undefined => b && !Array.isArray(b) ? session.value(b) : undefined;
const fieldOf = (fields: readonly FieldSpec[], name: unknown) => fields.find(f => f.name === name);
const signedField = (f: FieldSpec | undefined) => f?.type === 'percentage';
type Row = Readonly<Record<string, DatasetCell>>;

// Record links go only to fixed, allowlisted explorers, and only for values of the expected shape
// (a base58 Solana address or a CoinGecko id): a creator cannot produce an arbitrary URL.
export type LinkKind = 'solana-account' | 'solana-token' | 'solana-transaction' | 'geckoterminal-pool' | 'coingecko-coin';
const LINK_LABEL: Record<LinkKind, string> = {'solana-account': 'Solscan account', 'solana-token': 'Solscan token', 'solana-transaction': 'Solana Explorer transaction', 'geckoterminal-pool': 'GeckoTerminal pool', 'coingecko-coin': 'CoinGecko coin'};
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, COIN_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;
export function recordUrl(kind: LinkKind, value: string): string | null {
  switch (kind) {
    case 'solana-account': return BASE58.test(value) ? `https://solscan.io/account/${value}` : null;
    case 'solana-token': return BASE58.test(value) ? `https://solscan.io/token/${value}` : null;
    case 'solana-transaction': return explorerUrl('tx', value);
    case 'geckoterminal-pool': return BASE58.test(value) ? `https://www.geckoterminal.com/solana/pools/${value}` : null;
    case 'coingecko-coin': return COIN_ID.test(value) ? `https://www.coingecko.com/en/coins/${value}` : null;
    default: return null;
  }
}

/** Stable sort for viewer-sorted tables; unavailable values always last, like the sort node. */
function sortRows(rows: readonly Row[], field: string, dir: 'asc' | 'desc'): Row[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows.map((r, i) => [r, i] as const).sort(([a, i], [b, j]) => {
    const x = a[field], y = b[field];
    const xm = x === null || x === undefined, ym = y === null || y === undefined;
    if (xm || ym) return xm && ym ? i - j : xm ? 1 : -1;
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return c ? c * sign : i - j;
  }).map(([r]) => r);
}

/** True when any data node feeding the binding returned synthetic fixture data. */
function hasSyntheticUpstream(session: Session, b: ResolvedBinding | ResolvedBinding[] | undefined): boolean {
  if (!b || Array.isArray(b) || b.kind !== 'node') return false;
  const seen = new Set<string>(), stack = [b.node];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (session.node(id)?.provenance?.freshness === 'synthetic') return true;
    stack.push(...(session.app.nodes.get(id)?.deps ?? []));
  }
  return false;
}

function interpolate(text: string, session: Session): string {
  return esc(text).replace(/\{\{\s*([@$])([A-Za-z][A-Za-z0-9_]*)(?:\.([A-Za-z][A-Za-z0-9_]*))?\s*\}\}/g, (_, sigil: string, name: string, named?: string) => {
    if (sigil === '$') { const v = session.state()[name]; return typeof v === 'number' ? esc(formatNumber(v)) : v === null || v === undefined ? '—' : esc(String(v)); }
    const node = session.app.nodes.get(name), r = session.node(name);
    if (!node || r?.status !== 'ok') return '—';
    const port = named ?? Object.keys(node.outputs).find(k => ['number', 'text', 'boolean'].includes(node.outputs[k]!.kind));
    return port ? formatValue(r.outputs[port]) : '—';
  });
}

function body(c: CompiledComponent, session: Session, ui: UiState): string {
  const cfg = c.config, title = typeof cfg.title === 'string' && cfg.title ? `<h3>${esc(cfg.title)}</h3>` : '';
  const state = session.state();
  switch (c.type.type) {
    case 'grid': return `${title}<div class="appgrid cols-${cfg.columns}">${c.children.map(k => renderComponent(k, session, ui, cfg.columns as number)).join('')}</div>`;
    case 'container': return `${title}<div class="stack">${c.children.map(k => renderComponent(k, session, ui)).join('')}</div>`;
    case 'section': return `<div class="section-title">${title}${cfg.description ? `<p class="muted">${esc(cfg.description)}</p>` : ''}</div><div class="stack">${c.children.map(k => renderComponent(k, session, ui)).join('')}</div>`;
    case 'tabs': {
      const active = Math.min(ui.tabs[c.id] ?? 0, (c.tabs?.length ?? 1) - 1);
      return `<div class="tablist" role="tablist">${(c.tabs ?? []).map((t, i) => `<button type="button" role="tab" class="tab${i === active ? ' active' : ''}" aria-selected="${i === active}" data-tab="${esc(c.id)}" data-index="${i}" id="tab-${esc(c.id)}-${i}">${esc(t.label)}</button>`).join('')}</div>${(c.tabs ?? []).map((t, i) => `<div role="tabpanel" aria-labelledby="tab-${esc(c.id)}-${i}" class="stack"${i === active ? '' : ' hidden'}>${t.children.map(k => renderComponent(k, session, ui)).join('')}</div>`).join('')}`;
    }
  }
  if (c.type.group === 'control') return control(c, session, state);
  const blocked = problem(session, c);
  if (blocked) return `${title}${blocked}`;
  switch (c.type.type) {
    case 'metric': {
      const v = one(session, c.slots.value);
      const cls = v?.kind === 'number' && v.unit === '%' && v.value !== null ? (v.value < 0 ? ' bad' : ' good') : '';
      const total = one(session, c.slots.total);
      // "11 of 20": the count alone means little without the population it was drawn from.
      const value = `<div class="metric${cls}">${formatValue(v)}</div>`;
      // With a total, a thin bar shows the share; only when both are known numbers and the share is 0–100%.
      const share = v?.kind === 'number' && total?.kind === 'number' && v.value !== null && total.value !== null && total.value > 0 && v.value >= 0 && v.value <= total.value ? v.value / total.value : null;
      const bar = share === null ? '' : `<div class="metric-share" aria-hidden="true"><span style="width:${(share * 100).toFixed(1)}%"></span></div>`;
      return `${title}${total ? `<div class="metric-line">${value}<span class="metric-of">of ${formatValue(total)}</span></div>${bar}` : value}${cfg.caption ? `<small>${esc(cfg.caption)}</small>` : ''}`;
    }
    case 'table': {
      const v = one(session, c.slots.rows);
      if (v?.kind !== 'table') return title;
      const fields = (cfg.columns as string[] | undefined)?.map(n => fieldOf(v.data.fields, n)).filter((f): f is FieldSpec => !!f) ?? v.data.fields.slice(0, 8);
      const sort = cfg.sortable ? ui.sorts?.[c.id] : undefined;
      const ordered = sort && fieldOf(v.data.fields, sort.field) ? sortRows(v.data.rows, sort.field, sort.dir) : v.data.rows;
      const rows = ordered.slice(0, cfg.limit as number);
      const linkTo = cfg.linkTo as LinkKind | 'none' | undefined, linkField = cfg.linkField as string | undefined;
      const synthetic = linkTo && linkTo !== 'none' ? hasSyntheticUpstream(session, c.slots.rows) : false;
      const head = (f: FieldSpec) => {
        if (!cfg.sortable) return `<th title="${esc(f.description)}">${esc(f.label)}</th>`;
        const dir = sort?.field === f.name ? sort.dir : null;
        return `<th title="${esc(f.description)}" aria-sort="${dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}"><button type="button" class="sorter" data-sort="${esc(c.id)}" data-field="${esc(f.name)}">${esc(f.label)}${dir ? icon(dir === 'asc' ? 'up' : 'down') : ''}</button></th>`;
      };
      const cell = (r: Row, f: FieldSpec) => {
        const x = r[f.name];
        let shown = formatCell(x, f);
        if (f.name === linkField && linkTo && linkTo !== 'none' && typeof x === 'string') {
          const url = recordUrl(linkTo as LinkKind, x);
          shown = !url ? shown : synthetic ? `<span title="Synthetic fixture: there is no on-chain record for this address">${shown}</span>` : `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow" title="Open the ${esc(LINK_LABEL[linkTo as LinkKind])} record">${shown} ${icon('external')}</a>`;
        }
        return signedField(f) ? `<td class="${typeof x === 'number' && x < 0 ? 'bad' : 'good'}">${shown}</td>` : `<td>${shown}</td>`;
      };
      return `${title}<div class="tablewrap"><table><thead><tr>${fields.map(head).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${fields.map(f => cell(r, f)).join('')}</tr>`).join('')}</tbody></table>${rows.length ? '' : '<p class="muted">No matching rows.</p>'}${v.data.rows.length > rows.length ? `<p class="muted tiny">Showing ${rows.length} of ${v.data.rows.length} rows.</p>` : ''}</div>`;
    }
    case 'line': case 'area': {
      const area = c.type.type === 'area';
      if (c.slots.series) {
        const labels = String(cfg.labels ?? '').split(',').map(s => s.trim());
        const list: LineSeries[] = (c.slots.series as ResolvedBinding[]).map((b, i) => { const v = session.value(b); return v?.kind === 'series' ? {label: labels[i] || (b.kind === 'node' ? b.node : `Series ${i + 1}`), points: v.data.points, unit: v.data.unit} : null; }).filter((x): x is LineSeries => !!x);
        return `${title}${lineChart(list, {area, time: true})}`;
      }
      const v = one(session, c.slots.rows);
      if (v?.kind !== 'table') return title;
      const fx = fieldOf(v.data.fields, cfg.x), fy = fieldOf(v.data.fields, cfg.y);
      const time = fx?.type === 'timestamp';
      const toX = (x: DatasetCell | undefined) => typeof x === 'number' ? x : typeof x === 'string' && time ? Date.parse(x) : NaN;
      const pts = v.data.rows.map(r => [toX(r[cfg.x as string]), typeof r[cfg.y as string] === 'number' ? r[cfg.y as string] as number : null] as [number, number | null]).filter(p => Number.isFinite(p[0])).sort((a, b) => a[0] - b[0]);
      return `${title}${lineChart([{label: fy?.label ?? String(cfg.y), points: pts, unit: fy?.unit ?? ''}], {area, time, xUnit: fx?.unit ?? ''})}`;
    }
    case 'bar': {
      const v = one(session, c.slots.rows);
      if (v?.kind !== 'table') return title;
      const fy = fieldOf(v.data.fields, cfg.value);
      return `${title}${barChart(v.data.rows.slice(0, cfg.limit as number).map(r => ({label: String(r[cfg.label as string] ?? '—'), value: typeof r[cfg.value as string] === 'number' ? r[cfg.value as string] as number : null})), fy?.unit ?? '')}`;
    }
    case 'candles': {
      const v = one(session, c.slots.data);
      return v?.kind === 'ohlcv' ? `${title}${candleChart(v.data)}` : title;
    }
    case 'scatter': {
      const v = one(session, c.slots.rows);
      if (v?.kind !== 'table') return title;
      const fx = fieldOf(v.data.fields, cfg.x), fy = fieldOf(v.data.fields, cfg.y);
      const pts = v.data.rows.flatMap(r => typeof r[cfg.x as string] === 'number' && typeof r[cfg.y as string] === 'number' ? [{label: String(r[cfg.label as string] ?? ''), x: r[cfg.x as string] as number, y: r[cfg.y as string] as number}] : []);
      return `${title}${scatterChart(pts, {label: fx?.label ?? String(cfg.x), unit: fx?.unit ?? ''}, {label: fy?.label ?? String(cfg.y), unit: fy?.unit ?? ''}, v.data.rows.length - pts.length)}`;
    }
    case 'progress': {
      const v = one(session, c.slots.value), min = cfg.min as number, max = cfg.max as number;
      const n = v?.kind === 'number' ? v.value : null;
      const pct = n === null ? 0 : Math.max(0, Math.min(100, (n - min) / (max - min) * 100));
      return `${title}<div class="progress" role="progressbar" aria-valuemin="${min}" aria-valuemax="${max}"${n === null ? '' : ` aria-valuenow="${n}"`}><div style="width:${pct.toFixed(2)}%"></div></div><small>${formatValue(v)} of ${esc(formatNumber(max, v?.kind === 'number' ? v.unit : ''))}</small>`;
    }
    case 'indicator': {
      const v = one(session, c.slots.condition), b = v?.kind === 'boolean' ? v.value : null;
      const tone = b === null ? 'neutral' : (b ? cfg.tone : cfg.tone === 'good' ? 'bad' : cfg.tone === 'bad' ? 'good' : 'neutral');
      return `${title}<div class="indicator ${tone}" data-state="${b === null ? 'unknown' : b}"><i aria-hidden="true"></i>${esc(b === null ? cfg.unknown : b ? cfg.on : cfg.off)}</div>`;
    }
    case 'text': return `${title}<p class="muted">${interpolate(String(cfg.text), session)}</p>`;
    case 'markdown': return markdown(String(cfg.source));
  }
  return title;
}

function control(c: CompiledComponent, session: Session, state: Readonly<Record<string, Scalar>>): string {
  const cfg = c.config;
  if (c.type.type === 'button') return `<button type="button" class="${cfg.variant === 'primary' ? '' : 'secondary'}" data-event="${esc(cfg.event)}">${esc(cfg.label)}</button>`;
  const def = session.app.vars.get(cfg.var as string)!, value = state[def.id], id = `ctl-${esc(c.id)}`, label = esc(cfg.label || def.label);
  switch (c.type.type) {
    case 'number_input': return `<label for="${id}">${label}<input id="${id}" type="number" data-var="${esc(def.id)}" value="${esc(value)}"${def.min !== undefined ? ` min="${def.min}"` : ''}${def.max !== undefined ? ` max="${def.max}"` : ''} step="${def.step ?? 'any'}"></label>`;
    case 'slider': {
      // The unit is display only ($100,000); the range ends are labelled so the viewer knows the scale.
      const unit = def.unit ?? '', end = (n: number) => esc(formatNumber(n, unit === 'USD' && Math.abs(n) >= 1e6 ? 'USD' : unit));
      return `<label for="${id}">${label} <output for="${id}" data-output="${esc(def.id)}" data-unit="${esc(unit)}">${esc(formatNumber(value as number, unit))}</output><input id="${id}" type="range" data-var="${esc(def.id)}" value="${esc(value)}" min="${def.min}" max="${def.max}" step="${def.step ?? (def.max! - def.min!) / 100}"></label><div class="range-ends" aria-hidden="true"><span>${end(def.min!)}</span><span>${end(def.max!)}</span></div>`;
    }
    case 'toggle': return `<label class="check" for="${id}"><input id="${id}" type="checkbox" data-var="${esc(def.id)}"${value === true ? ' checked' : ''}> ${label}</label>`;
    case 'select': {
      let options = def.options ?? [];
      if (c.slots.options) {
        const v = session.value(c.slots.options as ResolvedBinding);
        options = v?.kind === 'table' ? v.data.rows.slice(0, 200).map(r => ({value: String(r[cfg.valueField as string] ?? ''), label: String(r[cfg.labelField as string] ?? r[cfg.valueField as string] ?? '')})).filter(o => o.value) : [];
        if (!options.some(o => o.value === value) && typeof value === 'string') options = [{value, label: value}, ...options];
      }
      return `<label for="${id}">${label}<select id="${id}" data-var="${esc(def.id)}">${options.map(o => `<option value="${esc(o.value)}"${o.value === value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
    }
  }
  return '';
}

/** Whether a component is visible (`visibleWhen` must evaluate to true; unavailable hides it). */
export function isVisible(c: CompiledComponent, session: Session): boolean {
  if (!c.visible) return true;
  try { return session.evaluate(c.visible) === true; } catch { return false; }
}

const DEFAULT_WIDE = new Set(['table', 'bar', 'line', 'area', 'candles', 'scatter', 'tabs', 'section', 'markdown']);
const STYLE_CLASS: Record<string, string> = {height: 'st-h', text: 'st-t', weight: 'st-w', align: 'st-a', tone: 'st-tone', background: 'st-bg', padding: 'st-p', gap: 'st-gap', border: 'st-b', mobile: 'm', desktop: 'd'};

/** Classes and custom properties for a component's style tokens (all values come from closed lists). */
function styleAttrs(c: CompiledComponent, parentCols: number): {cls: string; wide: boolean; css: string} {
  const st = c.style, cls: string[] = [];
  for (const [k, prefix] of Object.entries(STYLE_CLASS)) { const v = st[k as keyof typeof st]; if (typeof v === 'string' && v !== 'default' && v !== 'auto' && v !== 'show') cls.push(`${prefix}-${v}`); }
  let wide = c.span === 'full' || c.span === 'auto' && DEFAULT_WIDE.has(c.type.type);
  if (st.colSpan !== undefined) { const n = Math.min(st.colSpan, parentCols); wide = n >= parentCols; if (!wide) cls.push(`span-${n}`); }
  else if (c.span === 'half') wide = false;
  const css = st.color && /^#[0-9a-fA-F]{6}$/.test(st.color) ? ` style="--cc:${st.color}"` : '';
  if (css) cls.push('st-color');
  return {cls: cls.length ? ` ${cls.join(' ')}` : '', wide, css};
}

export function renderComponent(c: CompiledComponent, session: Session, ui: UiState, parentCols = 2): string {
  const visible = isVisible(c, session);
  const base = c.type.group === 'layout' ? (c.type.type === 'grid' ? 'cmp layout' : 'cmp panel layout') : c.type.group === 'control' ? 'cmp control' : 'cmp panel';
  const st = styleAttrs(c, parentCols);
  const show = visible || ui.design;
  const design = ui.design ? ` draggable="true" tabindex="0"${visible ? '' : ' data-design-hidden="true"'}` : '';
  return `<div class="${base}${st.wide ? ' wide' : ''} cmp-${c.type.type}${st.cls}" data-cid="${esc(c.id)}"${st.css}${show ? '' : ' hidden'}${design}>${show ? body(c, session, ui) : ''}</div>`;
}

export function renderApp(session: Session, ui: UiState = {tabs: {}}): string {
  const {app} = session;
  return app.ui ? `<div class="app3 density-${app.spec.layout.density} width-${app.spec.layout.width}${ui.design ? ' design' : ''}">${renderComponent(app.ui, session, ui, app.spec.layout.columns)}</div>` : '<div class="empty">This app has no components</div>';
}

/** The column count of each component's parent grid (1 inside stacks), for re-rendering one component. */
export function parentColumns(app: CompiledApp): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (c: CompiledComponent, cols: number) => {
    out.set(c.id, cols);
    const inner = c.type.type === 'grid' ? Number(c.config.columns) || 2 : 1;
    for (const k of c.children) walk(k, inner);
    for (const t of c.tabs ?? []) for (const k of t.children) walk(k, 1);
  };
  if (app.ui) walk(app.ui, app.spec.layout.columns);
  return out;
}
