// Market Explorer (/foundry/explorer): search assets, browse supported datasets, inspect their
// schemas, preview data in any of the three data modes, and build reusable Market Objects.
import {esc, fmt} from '../src/core/format.ts';
import {icon} from '../src/core/icons.ts';
import {when} from './provenance.ts';
import {explorerUrl, isSignature, isSolanaAddress} from '../src/core/solana/network.ts';
import {TRANSFORMS_FOR, type DataMode, type MarketObject, type NormalizedData, type TransformOp} from '../src/core/market/object.ts';
import type {Dataset, MarketValue, SeriesPoint} from '../src/core/market/values.ts';
import {client, type Catalog, type CatalogItem, type CreatorSummary, type DatasetResult} from './api.ts';

const unitFmt = (unit: string) => unit === 'USD' ? 'USD' : unit === '%' ? '%' : '';
const show = (v: unknown, unit = ''): string => typeof v === 'number' && unit === 'rank' ? `#${v}` : typeof v === 'number' ? (unit === '×' || unit === 'σ' ? `${fmt(v)}${unit}` : fmt(v, unitFmt(unit))) + (unit && !['USD', '%', '×', 'σ'].includes(unit) ? ` ${esc(unit)}` : '') : v === null || v === undefined ? '—' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : esc(v);

const OP_LABEL: Record<TransformOp, string> = {
  none: 'As reported', percent_change: 'Percentage change (first → last)', moving_average: 'Simple moving average', ema: 'Exponential moving average', returns: 'Period returns',
  realized_volatility: 'Realized volatility (annualized)', drawdown: 'Drawdown from peak', max_drawdown: 'Maximum drawdown', rebase: 'Rebase to 100', relative_performance: 'Relative performance vs benchmark',
  correlation: 'Correlation with benchmark', weighted_index: 'Weighted index', ratio: 'Ratio of two fields', rank: 'Rank', zscore: 'z-score', minmax: 'Scale 0–1', aggregate: 'Aggregate',
};

/** Dependency-free SVG line chart with min/max labels. */
function lineChart(points: readonly SeriesPoint[], unit: string, label: string): string {
  const pts = points.filter((p): p is readonly [number, number] => p[1] !== null);
  if (pts.length < 2) return '<div class="empty">Not enough observations to chart</div>';
  const W = 640, H = 200, P = 36, PL = 70;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = (x: number) => PL + (x1 === x0 ? 0.5 : (x - x0) / (x1 - x0)) * (W - PL - P);
  const sy = (y: number) => H - P + (y1 === y0 ? -0.5 : -(y - y0) / (y1 - y0)) * (H - 2 * P);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p[0]).toFixed(1)} ${sy(p[1]).toFixed(1)}`).join('');
  const u = unitFmt(unit);
  return `<figure class="linechart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}: ${pts.length} observations from ${esc(new Date(x0).toISOString().slice(0, 16))} to ${esc(new Date(x1).toISOString().slice(0, 16))}"><path d="M${PL} ${P / 2}V${H - P}H${W - P / 2}" class="axis" fill="none"/><path d="${d}" class="line" fill="none"/><text x="${PL - 4}" y="${P / 2 + 8}" class="tick" text-anchor="end">${esc(fmt(y1, u))}</text><text x="${PL - 4}" y="${H - P}" class="tick" text-anchor="end">${esc(fmt(y0, u))}</text><text x="${PL}" y="${H - P + 16}" class="tick">${esc(new Date(x0).toISOString().slice(0, 10))}</text><text x="${W - P}" y="${H - P + 16}" class="tick" text-anchor="end">${esc(new Date(x1).toISOString().slice(0, 10))}</text></svg></figure>`;
}

/** Real on-chain identifiers link to Solana Explorer; synthetic fixture rows never do. */
const cellHtml = (v: unknown, unit: string, onchain: boolean) => {
  if (onchain && typeof v === 'string') { const url = isSolanaAddress(v) ? explorerUrl('address', v) : isSignature(v) ? explorerUrl('tx', v) : null; if (url) return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="Open in Solana Explorer"><code>${esc(v.slice(0, 4))}…${esc(v.slice(-4))}</code> ${icon('external')}</a>`; }
  return show(v, unit);
};

function tableOf(ds: Dataset, limit = 25, onchain = false): string {
  if (!ds.rows.length) return '<div class="empty">No records</div>';
  const fields = ds.fields.slice(0, 9);
  return `<div class="tablewrap"><table><thead><tr>${fields.map(f => `<th title="${esc(f.description)}">${esc(f.label)}</th>`).join('')}</tr></thead><tbody>${ds.rows.slice(0, limit).map(r => `<tr>${fields.map(f => `<td>${f.type === 'timestamp' ? esc(String(r[f.name] ?? '—').slice(0, 16).replace('T', ' ')) : cellHtml(r[f.name], f.unit, onchain)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${ds.rows.length > limit ? `<small class="muted">Showing ${limit} of ${ds.rows.length} rows</small>` : ''}`;
}

function dataHtml(data: NormalizedData, item: CatalogItem, onchain = false): string {
  if (data.kind === 'dataset') return tableOf(data.dataset, 25, onchain);
  if (data.kind === 'ohlcv') {
    const c = data.ohlcv.candles;
    return lineChart(c.map(x => [x.t, x.close] as const), 'USD', `${item.title} close`) + `<small class="muted">${c.length} candles · ${esc(data.ohlcv.interval)} · timestamps mark candle ${data.ohlcv.timestampMarks === 'close' ? 'close' : 'open (per provider)'}</small>`;
  }
  return Object.entries(data.series).map(([k, s]) => `<h4>${esc(item.seriesKeys.find(x => x.name === k)?.label ?? k)} <small class="muted">${s.points.length} points · ${esc(s.interval)}</small></h4>${lineChart(s.points, s.unit, k)}`).join('');
}

function valueHtml(v: MarketValue, unit: string, label: string): string {
  switch (v.type) {
    case 'timeseries': return lineChart(v.points, v.unit, label);
    case 'ohlcv': return lineChart(v.candles.map(c => [c.t, c.close] as const), 'USD', label);
    case 'dataset': return tableOf(v);
    case 'timestamp': return `<div class="metric">${esc(v.value ?? '—')}</div>`;
    case 'money': return `<div class="metric">${show(v.value, 'USD')}</div>`;
    case 'percentage': return `<div class="metric">${show(v.value, '%')}</div>`;
    case 'quantity': return `<div class="metric">${show(v.value, v.unit)}</div>`;
    case 'ratio': return `<div class="metric">${show(v.value, unit === '×' ? '×' : '')}</div>`;
    default: return `<div class="metric">${show(v.value)}</div>`;
  }
}

const freshnessTag = (d: Pick<DatasetResult, 'freshness' | 'mode'>) => d.freshness.status === 'synthetic' ? '<span class="tag demo">synthetic fixture</span>' : d.freshness.status === 'stale' ? '<span class="tag bad">stale</span>' : `<span class="tag live">${esc(d.mode)} · fresh</span>`;

export function objectCard(o: MarketObject): string {
  const facts: [string, string][] = [
    ['Object id', `<code>${esc(o.id)}</code> · schema v${o.schemaVersion}`],
    ['Provider', esc(o.provider)],
    ['Endpoint', `${o.source.docsUrl ? `<a href="${esc(o.source.docsUrl)}" target="_blank" rel="noreferrer"><code>${esc(o.source.path)}</code></a>` : `<code>${esc(o.source.path)}</code>`} <small class="muted">${esc(o.source.endpoint)} · ${esc(JSON.stringify(o.source.params))}</small>`],
    ['Asset / market', o.subject ? `${esc(o.subject.name ?? o.subject.id)} <small class="muted">${esc(o.subject.kind)} · ${esc(o.subject.id)}${o.subject.network ? ` · ${esc(o.subject.network)}` : ''}</small>` : 'All rows of the dataset'],
    ['Metric', esc(o.metric.label)],
    ['Unit', esc(o.unit || 'unitless')],
    ['Data type', esc(o.dataType)],
    ['Observation window', esc(o.window.description)],
    ['Refresh policy', `${esc(o.refresh.mode)}${o.refresh.ttlSeconds ? ` · every ${o.refresh.ttlSeconds} s at most` : ''}`],
    ['Timestamp', `observed ${esc(o.timestamp.observedAt ?? 'n/a')} · retrieved ${esc(o.timestamp.retrievedAt ?? 'n/a')}`],
    ['Freshness', `${freshnessTag({freshness: o.freshness, mode: o.mode})} ${esc(o.freshness.note)}`],
    ['Methodology', esc(o.methodology)],
    ['Missing values', esc(o.missingValuePolicy)],
    ['Provider failure', esc(o.failurePolicy.description)],
    ['Attribution', o.attribution.url ? `<a href="${esc(o.attribution.url)}" target="_blank" rel="noreferrer">${esc(o.attribution.text)}</a>` : esc(o.attribution.text)],
  ];
  return `<article class="panel stack market-object" data-testid="market-object"><div class="row between"><div><div class="kicker">MARKET OBJECT</div><h3>${esc(o.title)}</h3></div>${freshnessTag({freshness: o.freshness, mode: o.mode})}</div>${valueHtml(o.value, o.unit, o.metric.label)}<dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl></article>`;
}

export async function explorer(main: HTMLElement, me: CreatorSummary | null, toast: (m: string, kind?: 'error' | 'good') => void) {
  const catalog: Catalog = await client.marketCatalog();
  // With a key configured, open on live data (as app pages do); otherwise on the synthetic fixtures.
  let mode: DataMode = 'fixture';
  if (catalog.configured && catalog.modes.some(m => m.id === 'live' && m.available)) mode = 'live';
  let item: CatalogItem = catalog.entries.find(e => e.id === 'coins.markets')!;
  let preview: DatasetResult | null = null;
  const groups = [...new Set(catalog.entries.map(e => e.group))];

  main.innerHTML = `<div class="stack"><div class="section-head"><div><div class="kicker">MARKET EXPLORER</div><h1 style="font-size:clamp(30px,4vw,48px)">Explore market data</h1><p class="lede">Search assets, inspect what each dataset provides, preview it, and turn any metric into a reusable Market Object.</p></div><span class="tag ${catalog.configured ? 'live' : 'demo'}">${catalog.configured ? `CoinGecko ${esc(catalog.tier)} plan` : 'No API key: fixtures only'}</span></div>
<fieldset class="panel modes"><legend><b>Data mode</b></legend><div class="row">${catalog.modes.map(m => `<label class="check mode-option"><input type="radio" name="mode" value="${m.id}" ${m.id === mode ? 'checked' : ''} ${m.available ? '' : 'disabled'}> <span><b>${esc(m.label)}</b><br><small class="muted">${esc(m.description)}${m.available ? '' : ' Unavailable on this server.'}</small></span></label>`).join('')}</div></fieldset>
<form class="toolbar" id="search" role="search"><label>Search assets<input type="search" name="q" placeholder="Bitcoin, SOL, gold…" maxlength="50" required></label><button class="secondary" type="submit">Search</button><span id="search-status" role="status" class="muted"></span></form><div id="search-results" class="row"></div>
<div class="studio"><nav class="panel stack catalog" aria-label="Datasets">${groups.map(g => `<div><div class="kicker">${esc(g)}</div><ul class="datasets">${catalog.entries.filter(e => e.group === g).map(e => `<li><button class="link ${e.id === item.id ? 'active' : ''}" data-entry="${esc(e.id)}" aria-pressed="${e.id === item.id}">${esc(e.title)} <small class="muted">${e.mode}${e.requires !== 'demo' ? ` · ${esc(e.requires)}+` : ''}</small></button></li>`).join('')}</ul></div>`).join('')}
<details><summary><small>Not supported, and why</small></summary><ul class="steps">${catalog.unsupported.map(u => `<li><b>${esc(u.need)}</b>: ${esc(u.reason)}</li>`).join('')}</ul></details></nav>
<section class="stack"><div class="panel stack" id="dataset"></div><div id="builder"></div><div id="result"></div>${me ? '<section class="panel stack"><div class="kicker">MY MARKET OBJECTS</div><div id="saved"></div></section>' : '<div class="notice">Sign in with a Solana wallet to save Market Objects to your account.</div>'}</section></div></div>`;

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => main.querySelector<T>(sel)!;
  main.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach(r => r.addEventListener('change', () => { mode = r.value as DataMode; preview = null; renderDataset(); }));
  main.querySelectorAll<HTMLButtonElement>('[data-entry]').forEach(b => b.addEventListener('click', () => {
    item = catalog.entries.find(e => e.id === b.dataset.entry)!;
    main.querySelectorAll<HTMLButtonElement>('[data-entry]').forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    preview = null; renderDataset();
    // The list is sticky; if the page is scrolled past the panel's top, bring the new dataset into view.
    const panel = $('#dataset');
    if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  }));

  // Search: live CoinGecko search when available, otherwise the fixture universe (labelled).
  $('#search').addEventListener('submit', async e => {
    e.preventDefault();
    const query = String(new FormData(e.currentTarget as HTMLFormElement).get('q') ?? '').trim();
    const status = $('#search-status'), out = $('#search-results');
    const searchMode: DataMode = catalog.configured && mode !== 'fixture' ? 'live' : 'fixture';
    status.textContent = 'Searching…';
    try {
      const r = await client.marketDataset('search', searchMode, {query});
      const rows = r.data.kind === 'dataset' ? r.data.dataset.rows : [];
      status.textContent = `${rows.length} result(s)${searchMode === 'fixture' ? ' from synthetic fixtures' : ' from CoinGecko'}`;
      out.innerHTML = rows.slice(0, 20).map(x => `<button class="secondary small" data-asset="${esc(x.id)}" data-kind="${esc(x.kind)}">${esc(x.name)}${x.symbol ? ` <small>${esc(x.symbol)}</small>` : ''} <small class="muted">${esc(x.kind === 'rwa' ? `RWA · ${x.asset_type ?? ''}` : x.kind)}</small></button>`).join('');
      out.querySelectorAll<HTMLButtonElement>('[data-asset]').forEach(b => b.addEventListener('click', () => {
        const assetId = b.dataset.asset!, kind = b.dataset.kind;
        const target = kind === 'category' ? 'coins.markets' : kind === 'rwa' ? 'rwas.markets' : item.params.some(p => p.name === 'id') ? item.id : 'coins.market_chart';
        item = catalog.entries.find(x => x.id === target)!;
        const preset: Record<string, string> = kind === 'category' ? {category: assetId} : kind === 'coin' ? {id: assetId, ids: assetId} : {};
        if (target === 'coins.market_chart' && mode === 'live') toast('Price history is historical data: switch to historical mode to load it from CoinGecko.');
        preview = null; renderDataset(preset);
      }));
    } catch (err) { status.textContent = (err as Error).message; }
  });

  function paramInput(p: CatalogItem['params'][number], preset?: string): string {
    const value = preset ?? (p.default !== undefined ? String(p.default) : '');
    const id = `param-${p.name}`;
    const control = p.options
      ? `<select id="${id}" name="${esc(p.name)}">${p.required ? '' : '<option value="">—</option>'}${p.options.map(o => `<option ${o === value ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
      : `<input id="${id}" name="${esc(p.name)}" ${p.kind === 'int' ? `type="number" min="${p.min ?? ''}" max="${p.max ?? ''}"` : p.kind === 'date' ? 'type="date"' : 'type="text"'} value="${esc(value)}" ${p.required ? 'required' : ''} autocomplete="off">`;
    return `<label for="${id}">${esc(p.label)}${p.required ? ' *' : ''}${control}<small class="muted">${esc(p.description)}</small></label>`;
  }

  const currentParams = (): Record<string, string> => Object.fromEntries([...new FormData($<HTMLFormElement>('#params'))].map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v !== ''));

  function renderDataset(preset: Record<string, string> = {}) {
    const avail = item.availability, can = mode === 'fixture' ? avail.fixture : mode === item.mode ? !!avail[item.mode] : false;
    const why = mode === 'fixture' ? (avail.fixture ? null : 'This dataset has no fixture.') : mode !== item.mode ? `This dataset provides ${item.mode} data; switch to ${item.mode === 'historical' ? 'historical' : 'live'} mode.` : avail.reason;
    const schema = item.fields.length
      ? `<table><thead><tr><th>Field</th><th>Type</th><th>Unit</th><th>Source / definition</th></tr></thead><tbody>${item.fields.map(f => `<tr><td><code>${esc(f.name)}</code> ${esc(f.label)}</td><td>${esc(f.type)}</td><td>${esc(f.unit || '—')}</td><td>${esc(f.description)}</td></tr>`).join('')}</tbody></table>`
      : `<table><thead><tr><th>Series</th><th>Type</th><th>Definition</th></tr></thead><tbody>${item.seriesKeys.map(k => `<tr><td><code>${esc(k.name)}</code> ${esc(k.label)}</td><td>${esc(k.valueType)} time series</td><td>${esc(k.description)}</td></tr>`).join('')}</tbody></table>`;
    $('#dataset').innerHTML = `<div class="row between"><div><div class="kicker">${esc(item.group)} · ${esc(item.family === 'geckoterminal' ? 'GeckoTerminal' : item.family === 'solana' ? 'Solana JSON-RPC' : 'CoinGecko')}</div><h2>${esc(item.title)}</h2></div><span class="tag">${esc(item.requiresLabel)}</span></div><p>${esc(item.description)}</p>
<p><small>Endpoint <a href="${esc(item.docsUrl)}" target="_blank" rel="noreferrer"><code>${esc(item.path)}</code></a> · ${esc(item.mode)} data · ${esc(item.shape)}</small></p>${item.notes.length ? `<ul class="steps">${item.notes.map(n => `<li><small>${esc(n)}</small></li>`).join('')}</ul>` : ''}
<form id="params" class="fieldgrid">${item.params.map(p => paramInput(p, preset[p.name])).join('')}</form><div class="row"><button id="load" ${can ? '' : 'disabled'}>Preview data</button>${why ? `<span class="notice">${esc(why)}</span>` : ''}</div>
<div id="preview-out" aria-live="polite"></div><details><summary><b>Schema</b> <small>${item.fields.length || item.seriesKeys.length} fields, types and units</small></summary><div class="tablewrap">${schema}</div></details>`;
    $('#load').addEventListener('click', () => void load());
    $<HTMLFormElement>('#params').addEventListener('submit', e => { e.preventDefault(); void load(); });
    renderBuilder();
    // Show the data straight away when nothing is left to fill in (live previews go through the shared cache).
    const params = currentParams() as Record<string, unknown>;
    if (can && item.params.every(p => !p.required || (params[p.name] ?? '') !== '')) void load();
  }

  async function load() {
    const out = $('#preview-out');
    out.innerHTML = '<div class="empty">Loading…</div>';
    try {
      preview = await client.marketDataset(item.id, mode, currentParams());
      const p = preview;
      out.innerHTML = `<div class="stack"><div class="row">${freshnessTag(p)}<small class="muted">${esc(p.provenance.provider)} · ${p.provenance.retrievedAt ? `retrieved ${when(p.provenance.retrievedAt)}${p.provenance.cached ? ' (shared cache)' : ''}` : 'no retrieval time (synthetic)'} · ${esc(p.window.description)}</small></div>${p.warnings.map(w => `<div class="notice ${p.mode === 'fixture' ? '' : 'error'}">${esc(w)}</div>`).join('')}${dataHtml(p.data, item, item.family === 'solana' && p.mode !== 'fixture')}<p class="attribution">${p.provenance.attribution.url ? `<a href="${esc(p.provenance.attribution.url)}" target="_blank" rel="noreferrer">${esc(p.provenance.attribution.text)}</a>` : esc(p.provenance.attribution.text)}</p></div>`;
      renderBuilder();
    } catch (e) { preview = null; out.innerHTML = `<div class="notice error" role="alert">${esc((e as Error).message)}</div>`; }
  }

  // ── Market Object builder ────────────────────────────────────────────────
  // Values typed into the builder survive re-renders (e.g. when a preview finishes loading).
  let builderFor = '';
  function renderBuilder() {
    const old = main.querySelector<HTMLFormElement>('#object-form');
    const kept = old && builderFor === item.id ? [...new FormData(old)] : [];
    builderFor = item.id;
    const isSeries = item.shape !== 'dataset';
    const metrics = isSeries ? item.seriesKeys.map(k => [k.name, k.label] as const) : item.fields.filter(f => f.type !== 'text').map(f => [f.name, `${f.label}${f.unit ? ` (${f.unit})` : ''}`] as const);
    const rows = preview?.data.kind === 'dataset' ? preview.data.dataset.rows : [];
    const numeric = item.fields.filter(f => f.type === 'money' || f.type === 'quantity' || f.type === 'percentage' || f.type === 'ratio');
    $('#builder').innerHTML = `<form class="panel stack" id="object-form"><div class="kicker">CREATE A MARKET OBJECT</div><div class="fieldgrid">
<label>Title<input name="title" maxlength="80" required value="${esc(`${item.title}`)}"></label>
<label>Metric<select name="metric">${metrics.map(([n, l]) => `<option value="${esc(n)}">${esc(l)}</option>`).join('')}</select></label>
${isSeries ? '' : `<label>Asset<select name="subject"><option value="">All rows (column)</option>${rows.map(r => `<option value="${esc(r.id)}">${esc(r.name ?? r.id)}</option>`).join('')}</select><small class="muted">${rows.length ? '' : 'Preview data to pick an asset.'}</small></label>`}
<label>Transformation<select name="op"></select></label>
<label data-for="window">Window (observations)<input name="window" type="number" min="2" max="1000" value="7"></label>
<label data-for="fn">Aggregation<select name="fn">${['mean', 'median', 'sum', 'min', 'max', 'count'].map(f => `<option>${f}</option>`).join('')}</select></label>
<label data-for="ratio">Numerator<select name="numerator">${numeric.map(f => `<option value="${esc(f.name)}">${esc(f.label)}</option>`).join('')}</select></label>
<label data-for="ratio">Denominator<select name="denominator">${numeric.map(f => `<option value="${esc(f.name)}" ${f.name === 'liquidity' || f.name === 'market_cap' ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select></label>
<label data-for="direction">Rank order<select name="direction"><option value="desc">Largest first</option><option value="asc">Smallest first</option></select></label>
<label data-for="benchmark">Benchmark ${item.params.some(p => p.name === 'id') ? 'coin id' : 'pool address'}<input name="benchmark" placeholder="${item.params.some(p => p.name === 'id') ? 'bitcoin' : ''}"></label>
<label data-for="components">Components (id:weight, …)<input name="components" placeholder="bitcoin:0.6, ethereum:0.4"></label>
<label>If CoinGecko fails<select name="failurePolicy"><option value="fail">Show the error</option><option value="serve-stale-labelled">Show last data, labelled stale (≤ 24 h)</option></select></label>
</div><div class="row"><button type="submit">Resolve object</button>${me ? '<button type="button" class="secondary" id="save-object">Save to my objects</button>' : ''}<button type="button" class="secondary" id="copy-object">Copy definition</button></div></form>`;
    const form = $<HTMLFormElement>('#object-form');
    const opSelect = form.querySelector<HTMLSelectElement>('[name=op]')!;
    const refreshOps = () => {
      const subject = form.querySelector<HTMLSelectElement>('[name=subject]')?.value;
      const ops: readonly TransformOp[] = isSeries ? TRANSFORMS_FOR.series : subject ? TRANSFORMS_FOR.row : TRANSFORMS_FOR.column;
      const current = opSelect.value;
      opSelect.innerHTML = ops.map(o => `<option value="${o}" ${o === current ? 'selected' : ''}>${esc(OP_LABEL[o])}</option>`).join('');
      const op = opSelect.value as TransformOp;
      const need: Record<string, boolean> = {window: op === 'moving_average' || op === 'ema', fn: op === 'aggregate', ratio: op === 'ratio', direction: op === 'rank', benchmark: op === 'relative_performance' || op === 'correlation', components: op === 'weighted_index'};
      form.querySelectorAll<HTMLElement>('[data-for]').forEach(el => { el.hidden = !need[el.dataset.for!]; });
    };
    form.querySelector('[name=subject]')?.addEventListener('change', refreshOps);
    opSelect.addEventListener('change', refreshOps);
    refreshOps();
    const restore = () => { for (const [k, v] of kept) { const el = form.elements.namedItem(k) as HTMLInputElement | HTMLSelectElement | null; if (el && (el.tagName !== 'SELECT' || [...(el as HTMLSelectElement).options].some(o => o.value === v))) el.value = String(v); } };
    restore();
    refreshOps();
    restore();
    form.addEventListener('submit', e => { e.preventDefault(); void resolve(); });
    form.querySelector('#save-object')?.addEventListener('click', () => void save());
    form.querySelector('#copy-object')!.addEventListener('click', () => { void navigator.clipboard?.writeText(JSON.stringify(definition(), null, 2)).then(() => toast('Definition copied', 'good'), () => toast('Copy failed')); });
  }

  function definition() {
    const f = new FormData($<HTMLFormElement>('#object-form'));
    const get = (k: string) => String(f.get(k) ?? '').trim();
    const params = currentParams();
    const op = get('op') as TransformOp;
    const idParam = item.params.some(p => p.name === 'id') ? 'id' : item.params.some(p => p.name === 'pool') ? 'pool' : null;
    const transform: Record<string, unknown> = {op};
    if (op === 'moving_average' || op === 'ema') transform.window = Number(get('window'));
    if (op === 'aggregate') transform.fn = get('fn');
    if (op === 'ratio') { transform.numerator = get('numerator'); transform.denominator = get('denominator'); }
    if (op === 'rank') transform.direction = get('direction');
    if ((op === 'relative_performance' || op === 'correlation') && idParam) transform.benchmark = {params: {...params, [idParam]: get('benchmark')}, metric: get('metric')};
    if (op === 'weighted_index' && idParam) transform.components = get('components').split(',').map(s => s.trim()).filter(Boolean).map(s => { const [cid, w] = s.split(':'); return {params: {...params, [idParam]: (cid ?? '').trim()}, weight: Number(w ?? 1)}; });
    return {schemaVersion: 1, title: get('title'), dataset: item.id, params, metric: get('metric'), ...(get('subject') ? {subject: get('subject')} : {}), transform, failurePolicy: get('failurePolicy')};
  }

  async function resolve() {
    const out = $('#result');
    out.innerHTML = '<div class="empty">Resolving…</div>';
    try {
      const r = await client.resolveObject(definition(), mode);
      out.innerHTML = objectCard(r.object) + r.sources.flatMap(s => s.warnings).map(w => `<div class="notice">${esc(w)}</div>`).join('');
    } catch (e) { out.innerHTML = `<div class="notice error" role="alert">${esc((e as Error).message)}</div>`; }
  }

  async function save() {
    try { await client.saveMarketObject(definition()); toast('Market Object saved', 'good'); await renderSaved(); }
    catch (e) { toast((e as Error).message); }
  }

  async function renderSaved() {
    if (!me) return;
    const list = await client.marketObjects();
    const el = $('#saved');
    el.innerHTML = list.length ? `<ul class="drafts">${list.map(o => `<li class="row between"><span><b>${esc(o.title)}</b> <small class="muted">${esc((o.definition as {dataset?: string}).dataset ?? '')} · updated ${esc(o.updatedAt.slice(0, 16).replace('T', ' '))}</small></span><span class="row"><button class="secondary small" data-resolve="${esc(o.id)}">Resolve</button><button class="secondary small" data-remove="${esc(o.id)}">Delete</button></span></li>`).join('')}</ul>` : '<div class="empty">No saved objects yet.</div>';
    el.querySelectorAll<HTMLButtonElement>('[data-resolve]').forEach(b => b.addEventListener('click', async () => {
      const o = list.find(x => x.id === b.dataset.resolve)!;
      try { const r = await client.resolveObject(o.definition, mode); $('#result').innerHTML = objectCard(r.object); } catch (e) { $('#result').innerHTML = `<div class="notice error" role="alert">${esc((e as Error).message)}</div>`; }
    }));
    el.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Delete this Market Object?')) return;
      await client.deleteMarketObject(b.dataset.remove!); await renderSaved();
    }));
  }

  renderDataset();
  await renderSaved();
}
