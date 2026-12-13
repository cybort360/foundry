// Creator ecosystem pages: application details (stable /a/:slug and immutable /a/:slug/v/:n URLs),
// discovery, the creator dashboard, creator and collection pages, the devnet-demo marketplace and
// the moderation queue. Every number shown comes from the server's recorded data.
import {esc} from '../src/core/format.ts';
import {icon} from '../src/core/icons.ts';

const favLabel = (saved: boolean) => saved ? `${icon('heart', {filled: true})} Saved` : `${icon('heart')} Favourite`;
import type {StoredSpec} from '../src/core/app/index.ts';
import {api, type CreatorSummary} from './api.ts';
import {cover} from './cover.ts';
import {compileWithResolvedModules} from './modules-client.ts';
import {applyDefaultMode, diagnosticsHtml, loadCatalogModes, mountV3, type Host} from './app-host.ts';
import {appAttributionHtml, appSourcesHtml} from './provenance.ts';
import {applyAppearance, staleStatus, showDataError} from './ui.ts';
import {attest, connectedAddress} from './wallet.ts';
import {pay, provenancePanel} from './solana.ts';

export interface Ctx { main: HTMLElement; me: CreatorSummary | null; toast(message: string, kind?: 'error' | 'good'): void }
const P = '/foundry';
const post = <T>(path: string, body: unknown = {}, method = 'POST') => api<T>(path, {method, body: JSON.stringify(body)});
const del = <T>(path: string) => api<T>(path, {method: 'DELETE'});
const enc = encodeURIComponent;

// ── Types (as returned by the server) ─────────────────────────────────────
export interface Owner { id: string; displayName: string; handle: string | null; walletShort: string; role: string; deleted: boolean }
export interface AppCard {
  id: string; slug: string; title: string; description: string; category: string; tags: string[]; sources: string[]; remixPolicy: string; license: string;
  latestVersion: number; publishedAt: string; featured: boolean; owner: Owner | null;
  stats: {favourites: number; remixes: number; rating: {average: number | null; count: number}; runs7d: number; trending: number};
  /** Structure of the latest version (from its publish-time summary). */
  blueprint?: {componentTypes: string[]; nodes: number; components: number; inputs: number};
}
interface Vocabulary {
  categories: {id: string; label: string}[]; licenses: {id: string; text: string}[]; sorts: string[]; reportReasons: string[];
  marketplace: {mode: 'off' | 'devnet-demo' | 'devnet'; itemTypes: string[]; splits: {purchase: number; tip: number}; price: {min: number; max: number}; tip: {min: number; max: number}; currency: string; unit: 'cents' | 'lamports'; network: string};
}
interface AppView {
  application: {id: string; slug: string; title: string; description: string; category: string; tags: string[]; sources: string[]; visibility: string; status: string; remixPolicy: string; license: string; licenseText: string; latestVersion: number; featured: boolean; createdAt: string; publishedAt: string; owner: Owner | null};
  version: {number: number; latest: boolean; createdAt: string; notes: string; summary: {contentHash?: string; dataTypes?: string[]; nodes?: number; components?: number; componentTypes?: string[]; inputs?: number; interactive?: boolean; charts?: boolean; walletAddress?: boolean; modules?: unknown[]}; rolledBackFrom: number | null; spec: StoredSpec};
  versions: {number: number; createdAt: string; notes: string; rolledBackFrom: number | null; contentHash: string | null; publicationId: string}[];
  provenance: {publicationId: string; contentHash: string; specVersion: number; attestation: {wallet: string; signedAt: string} | null; publishedAt: string};
  stats: {favourites: number; rating: {average: number | null; count: number}; remixes: number; publishedRemixes: number; views30d: number; runs30d: number};
  remix: {allowed: boolean; reason: string | null; license: string; premium: {listingId: string; priceMinor: number; currency: string; network: string; owned: boolean} | null};
  origin: {slug: string | null; title: string; version: number; owner: Owner | null; license: string} | null;
  viewer: {isOwner: boolean; isAdmin: boolean; favourite: boolean; review: {rating: number; body: string} | null; canReview: boolean};
}
interface FamilyNode { slug: string; title: string; latestVersion: number; owner: Owner | null }
interface Tree extends FamilyNode { fromVersion: number; children: Tree[] }
interface Change<T = unknown> { added: T[]; removed: T[]; changed: T[] }
interface Comparison {
  from: number; to: number; sameContent: boolean;
  changes: {nodes: Change<string>; connections: {added: {from: string; to: string; port: string}[]; removed: {from: string; to: string; port: string}[]}; calculations: {node: string; key: string; before: unknown; after: unknown}[];
    sources: Change<string>; components: Change<string>; inputs: Change<string>; settings: {path: string; change: string; before?: unknown; after?: unknown}[]; total: number};
}

let vocabulary: Promise<Vocabulary> | null = null;
export const vocab = () => (vocabulary ??= api<Vocabulary>('/api/ecosystem/vocabulary'));

// ── Shared rendering ──────────────────────────────────────────────────────
const SOURCE: Record<string, string> = {pools: 'Solana pools', coins: 'Curated assets', history: 'Price history', categories: 'Categories', rwa: 'Tokenized assets', static: 'Creator data', wallet: 'Wallet', asset: 'Market asset', objects: 'Market Objects'};
const sourceLabel = (s: string) => SOURCE[s] ?? s;
const date = (s: string | null | undefined) => s ? esc(s.slice(0, 10)) : '';
const money = (minor: number, currency = 'USDC') => currency === 'SOL' ? `${(minor / 1e9).toLocaleString(undefined, {maximumFractionDigits: 9})} devnet SOL` : `${(minor / 100).toFixed(2)} ${esc(currency)}`;
let solanaInfo: Promise<{attestations: {mode: 'off' | 'devnet'}}> | null = null;
export const ownerLink = (o: Owner | null) => !o ? '<span class="muted">Unknown creator</span>' : o.deleted ? '<span class="muted">Deleted creator</span>'
  : `<a class="verified" href="${o.handle ? `${P}/u/${esc(o.handle)}` : `${P}/c/${esc(o.id)}`}" title="Wallet ${esc(o.walletShort)}">${icon('verified')} ${esc(o.displayName)}</a>`;
const stars = (avg: number | null, count: number) => count ? `<span title="${avg} out of 5 from ${count} review${count > 1 ? 's' : ''}">${icon('star', {filled: true})} ${avg} <small class="muted">(${count})</small></span>` : '<span class="muted">No ratings yet</span>';

export function appCard(c: AppCard): string {
  const href = `${P}/a/${esc(c.slug)}`;
  const facts = [c.stats.rating.count ? `${icon('star', {filled: true})} ${c.stats.rating.average} (${c.stats.rating.count})` : '', c.stats.remixes ? `${c.stats.remixes} remix${c.stats.remixes > 1 ? 'es' : ''}` : '', c.stats.favourites ? `${icon('heart', {filled: true})} ${c.stats.favourites}` : '', c.stats.runs7d ? `${c.stats.runs7d} run${c.stats.runs7d > 1 ? 's' : ''} this week` : ''].filter(Boolean);
  const bp = c.blueprint;
  const art = cover(bp ? {title: c.title, sources: c.sources, componentTypes: [...bp.componentTypes, ...(bp.inputs ? ['slider'] : [])], nodes: bp.nodes, components: bp.components} : {title: c.title, sources: c.sources});
  return `<article class="card app-card" data-slug="${esc(c.slug)}"><a class="cover" href="${href}" tabindex="-1" aria-hidden="true">${art}</a><div class="row between"><span class="meta">${c.featured ? 'Featured · ' : ''}${esc(c.category)} · v${c.latestVersion}</span><span class="chips" aria-label="Data sources">${c.sources.length ? [...new Set(c.sources.map(sourceLabel))].map(l => `<span class="tag">${esc(l)}</span>`).join('') : '<span class="tag">No data source</span>'}</span></div><div><h3><a href="${href}">${esc(c.title)}</a></h3><p class="muted" style="margin-top:6px">${esc(c.description)}</p></div><small>By ${ownerLink(c.owner)}${facts.length ? ` · ${esc(facts.join(' · '))}` : ''}</small><div class="row"><a class="button small" href="${href}">Open app</a>${c.remixPolicy === 'open' && c.license !== 'ALL-RIGHTS-RESERVED' ? `<a class="button secondary small" href="${href}#remix">Remix</a>` : '<span class="tag">No remixes</span>'}</div></article>`;
}
/** `emptyHtml` is a fixed message written by FOUNDRY (never user input), so it may contain links. */
const grid = (cards: AppCard[], emptyHtml: string) => cards.length ? `<div class="grid">${cards.map(appCard).join('')}</div>` : `<div class="empty">${emptyHtml}</div>`;

async function guard(ctx: Ctx, fn: () => Promise<unknown>, okMessage?: string) {
  try { await fn(); if (okMessage) ctx.toast(okMessage, 'good'); return true; } catch (e) { ctx.toast((e as Error).message); return false; }
}

// ── Home: discovery sections ──────────────────────────────────────────────
interface Discover { total: number; featured: AppCard[]; trending: AppCard[]; recent: AppCard[]; topRated: AppCard[]; staff: {id: string; title: string; description: string; applications: AppCard[]}[]; categories: {id: string; label: string; count: number}[]; collections: {id: string; title: string; description: string; owner: Owner | null}[]; recentlyViewed: AppCard[]; favourites: AppCard[] }

/** Discovery sections for the home page, rendered into `el`. */
export async function discoverySections(el: HTMLElement) {
  const d = await api<Discover>('/api/discover');
  if (!d.total) { el.innerHTML = '<section class="section community-invite"><h2>Share your first application</h2><p class="muted">Start from a working template, make a change, then publish from Studio.</p><a href="/foundry/studio">Choose a template</a></section>'; return; }
  const section = (id: string, kicker: string, title: string, cards: AppCard[], note = '') => cards.length ? `<section class="section" id="${id}"><div class="section-head"><div><div class="kicker">${kicker}</div><h2>${title}</h2></div>${note ? `<span class="muted">${note}</span>` : ''}</div>${grid(cards, '')}</section>` : '';
  el.innerHTML = `<section class="section" id="community-apps"><div class="section-head"><div><div class="kicker">COMMUNITY APPLICATIONS</div><h2>Published by creators</h2></div><a class="button secondary" href="${P}/apps">Browse all ${d.total} ${icon('external')}</a></div>
<nav class="row wrap categories" aria-label="Categories">${d.categories.filter(c => c.count > 0).map(c => `<a class="tag" href="${P}/apps?category=${esc(c.id)}">${esc(c.label)} <b>${c.count}</b></a>`).join('')}</nav>
${d.total ? '' : '<div class="empty">Nothing published yet. Build something in Studio and publish it with your account.</div>'}</section>
${section('favourites', 'YOUR FAVOURITES', 'Saved applications', d.favourites)}
${section('recently-viewed', 'RECENTLY VIEWED', 'Pick up where you left off', d.recentlyViewed)}
${section('featured', 'FEATURED', 'Featured by staff', d.featured)}
${d.staff.filter(s => s.applications.length).map(s => `<section class="section staff-pick"><div class="section-head"><div><div class="kicker">STAFF SELECTION</div><h2><a href="${P}/collections/${esc(s.id)}">${esc(s.title)}</a></h2>${s.description ? `<p class="muted">${esc(s.description)}</p>` : ''}</div></div>${grid(s.applications, '')}</section>`).join('')}
${section('trending', 'TRENDING', 'Most used this week', d.trending, 'Ranked by recorded views, runs, remixes and favourites over 7 days')}
${section('recent', 'RECENTLY PUBLISHED', 'New applications', d.recent)}
${section('top-rated', 'TOP RATED', 'Highest rated', d.topRated, 'Average of visible reviews')}
${d.collections.length ? `<section class="section"><div class="section-head"><div><div class="kicker">CREATOR COLLECTIONS</div><h2>Curated by creators</h2></div></div><ul class="collections">${d.collections.map(c => `<li class="panel"><a href="${P}/collections/${esc(c.id)}"><b>${esc(c.title)}</b></a> <small>by ${ownerLink(c.owner)}</small>${c.description ? `<p class="muted">${esc(c.description)}</p>` : ''}</li>`).join('')}</ul></section>` : ''}`;
}

// ── Browse with search and filters ────────────────────────────────────────
export async function browsePage(ctx: Ctx) {
  document.title = 'Applications — FOUNDRY';
  const v = await vocab();
  const q = new URLSearchParams(location.search);
  const sel = (name: string, opts: [string, string][]) => `<select name="${name}">${opts.map(([val, label]) => `<option value="${esc(val)}" ${q.get(name) === val ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  const SORT_LABEL: Record<string, string> = {recent: 'Recently published', trending: 'Trending', rating: 'Top rated', remixed: 'Most remixed', favourites: 'Most favourited'};
  const counts = await api<Discover>('/api/discover').then(d => new Map(d.categories.map(c => [c.id, c.count]))).catch(() => new Map<string, number>());
  const cat = q.get('category') ?? '';
  const catHref = (id: string) => { const p = new URLSearchParams(q); if (id) p.set('category', id); else p.delete('category'); return `${P}/apps${p.size ? `?${p}` : ''}`; };
  ctx.main.innerHTML = `<div class="discover"><aside class="filter-rail" aria-label="Filters">
<nav aria-labelledby="cat-h"><h2 id="cat-h">Categories</h2><ul><li><a href="${catHref('')}" data-category="" ${cat ? '' : 'aria-current="true"'}><span>All applications</span><span>${[...counts.values()].reduce((x, y) => x + y, 0) || ''}</span></a></li>${v.categories.map(c => `<li><a href="${catHref(c.id)}" data-category="${esc(c.id)}" ${cat === c.id ? 'aria-current="true"' : ''}><span>${esc(c.label)}</span><span>${counts.get(c.id) ?? 0}</span></a></li>`).join('')}</ul></nav>
<form id="filters" role="search" aria-labelledby="filter-h"><h2 id="filter-h">Refine</h2><label>Search<input type="search" name="q" maxlength="80" placeholder="Title, tag or creator" value="${esc(q.get('q') ?? '')}"></label>
<label>Category${sel('category', [['', 'All categories'], ...v.categories.map(c => [c.id, c.label] as [string, string])])}</label>
<label>Data source${sel('source', [['', 'All sources'], ...Object.entries(SOURCE)])}</label>
<label>Sort by${sel('sort', ['recent', ...v.sorts.filter(s => s !== 'recent')].map(s => [s, SORT_LABEL[s] ?? s] as [string, string]))}</label>
<label class="check"><input type="checkbox" name="remixable" value="1" ${q.get('remixable') === '1' ? 'checked' : ''}> Remixable only</label><button class="secondary" type="submit">Apply filters</button></form>
<p class="help">Trending, rating and favourite rankings use recorded activity only. Applications nobody has used yet do not appear in activity-ranked lists.</p></aside>
<section aria-labelledby="apps-h"><div class="results-head"><h1 id="apps-h">Applications</h1><p id="count" class="muted" role="status" aria-live="polite"></p></div><div id="results"><div class="loading">Loading applications…</div></div><div class="row" style="margin-top:var(--s-5)"><button class="secondary" id="more" hidden>Load more</button></div></section></div>`;
  // Keep optional filters out of the first phone screen while retaining native disclosure behavior.
  const rail = ctx.main.querySelector<HTMLElement>('.filter-rail')!;
  const filterMedia = matchMedia('(max-width: 860px)');
  const countFilters = (params: URLSearchParams) => ['q', 'category', 'source', 'remixable'].filter(key => params.get(key)).length + Number(!!params.get('sort') && params.get('sort') !== 'recent');
  const activeFilters = countFilters(q);
  const disclosure = document.createElement('details');
  disclosure.className = 'filter-disclosure';
  disclosure.open = !filterMedia.matches;
  disclosure.innerHTML = `<summary>Filter applications${activeFilters ? ` · ${activeFilters} active` : ''}</summary><div class="filter-fields">${rail.innerHTML}</div>`;
  rail.replaceChildren(disclosure);
  filterMedia.addEventListener('change', event => { disclosure.open = !event.matches; });
  // Category links filter in place (keeping the other filters) instead of reloading the page.
  ctx.main.querySelectorAll<HTMLAnchorElement>('[data-category]').forEach(link => link.addEventListener('click', e => {
    e.preventDefault();
    ctx.main.querySelector<HTMLSelectElement>('select[name="category"]')!.value = link.dataset.category!;
    void load(true);
  }));
  const form = ctx.main.querySelector<HTMLFormElement>('#filters')!, results = ctx.main.querySelector<HTMLElement>('#results')!, more = ctx.main.querySelector<HTMLButtonElement>('#more')!;
  let offset = 0, items: AppCard[] = [];
  const load = async (reset: boolean) => {
    const params = new URLSearchParams([...new FormData(form)].filter(([, val]) => val !== '').map(([k, val]) => [k, String(val)]));
    const active = countFilters(params);
    disclosure.querySelector('summary')!.textContent = `Filter applications${active ? ` · ${active} active` : ''}`;
    if (reset) {
      offset = 0; items = []; history.replaceState(null, '', `${P}/apps${params.size ? `?${params}` : ''}`);
      const current = params.get('category') ?? '';
      ctx.main.querySelectorAll<HTMLElement>('[data-category]').forEach(x => { if (x.dataset.category === current) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); });
    }
    params.set('offset', String(offset)); params.set('limit', '24');
    let page: {items: AppCard[]; total: number; hasMore: boolean};
    try { page = await api<{items: AppCard[]; total: number; hasMore: boolean}>(`/api/apps?${params}`); }
    catch (e) { results.innerHTML = `<div class="notice error" role="alert">Applications could not be loaded: ${esc((e as Error).message)} <button type="button" class="secondary small" id="retry">Try again</button></div>`; results.querySelector('#retry')!.addEventListener('click', () => void load(reset)); return; }
    items.push(...page.items); offset += page.items.length;
    const filtered = [...params.keys()].some(k => !['offset', 'limit', 'sort'].includes(k));
    // Community apps are never seeded: on a new deployment, point to FOUNDRY's own first-party applications instead.
    results.innerHTML = grid(items, filtered ? 'No published applications match these filters. Clear a filter, or build one in Studio.'
      : `No community applications are published yet. <a href="${P}/#originals"><u>Open FOUNDRY's first-party applications</u></a>, or <a href="${P}/studio?blank=1"><u>build one in Studio</u></a>.`);
    ctx.main.querySelector('#count')!.textContent = `${page.total} application${page.total === 1 ? '' : 's'}`;
    more.hidden = !page.hasMore;
  };
  form.addEventListener('submit', e => { e.preventDefault(); void load(true); });
  form.querySelectorAll('select, input[type=checkbox]').forEach(s => s.addEventListener('change', () => void load(true)));
  more.addEventListener('click', () => void load(false));
  await load(true);
}

// ── Application details ───────────────────────────────────────────────────
/** Activity figures, shown only once there is activity: a new app shows no row of zeros. */
function statRow(st: AppView['stats']): string {
  const items: [string, string][] = [];
  if (st.rating.count) items.push(['Rating', stars(st.rating.average, st.rating.count)]);
  if (st.remixes) items.push(['Remixes', `${st.remixes}${st.publishedRemixes ? ` <small class="muted">(${st.publishedRemixes} published)</small>` : ''}`]);
  if (st.views30d) items.push(['Views · 30 days', String(st.views30d)]);
  if (st.runs30d) items.push(['Runs · 30 days', String(st.runs30d)]);
  return items.length ? `<dl class="facts stat-row">${items.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : '';
}

export async function appPage(ctx: Ctx, slug: string, n?: number) {
  const {main, me} = ctx;
  const d = await api<AppView>(n ? `/api/apps/${enc(slug)}/versions/${n}` : `/api/apps/${enc(slug)}`);
  const a = d.application, v = d.version, s = v.summary;
  document.title = `${a.title}${n ? ` v${n}` : ''} — FOUNDRY`;
  const stable = `${P}/a/${esc(a.slug)}`;
  const premium = d.remix.premium;
  const banner = a.status === 'removed' ? '<div class="notice error">Removed by moderation. Only you and staff can see this page.</div>'
    : a.status === 'unpublished' ? '<div class="notice">Unpublished. Only you can see this page; republish to make it available again.</div>'
    : a.visibility === 'unlisted' ? '<div class="notice">Unlisted: available to anyone with the link, but not shown in discovery.</div>' : '';
  main.innerHTML = `${banner}<div class="app-detail stack">
<div class="row between app-head"><div class="stack" style="gap:6px"><div class="kicker">${esc(a.category)}${a.featured ? ' · FEATURED' : ''} · ${v.latest ? 'LATEST VERSION' : `VERSION ${v.number} OF ${a.latestVersion}`}</div><h1 class="app-title">${esc(a.title)}</h1><p class="lede compact">${esc(a.description)}</p>
<small>By ${ownerLink(a.owner)} · v${v.number} published ${date(v.createdAt)}${v.rolledBackFrom ? ` · restores v${v.rolledBackFrom}` : ''} · ${esc(a.license)}${d.origin ? ` · remix of ${d.origin.slug ? `<a href="${P}/a/${esc(d.origin.slug)}/v/${d.origin.version}"><u>${esc(d.origin.title)} v${d.origin.version}</u></a>` : esc(d.origin.title)} by ${ownerLink(d.origin.owner)}` : ''}</small>
${a.tags.length ? `<div class="row wrap">${a.tags.map(t => `<a class="tag" href="${P}/apps?q=${enc(t)}">${esc(t)}</a>`).join('')}</div>` : ''}</div>
<div class="stack actions" style="min-width:220px"><button id="remix" ${d.remix.allowed ? '' : 'disabled'}>Remix in Studio ${icon('external')}</button>${d.remix.reason ? `<small class="muted" id="remix-reason">${esc(d.remix.reason)}</small>` : ''}
${premium && !d.viewer.isOwner ? `<div class="notice small" id="premium">Premium template · ${money(premium.priceMinor, premium.currency)} <span class="tag demo">${premium.currency === 'SOL' ? 'devnet' : 'devnet demo'}</span>${premium.owned ? '<br><b>Purchased</b>' : `<br><button class="secondary small" id="buy">${premium.currency === 'SOL' ? 'Buy with devnet SOL…' : 'Simulate purchase'}</button>`}</div>` : ''}
<div class="row"><button class="secondary small" id="fav" aria-pressed="${d.viewer.favourite}">${favLabel(d.viewer.favourite)}</button><span id="fav-count" class="muted">${d.stats.favourites}</span>${!d.viewer.isOwner ? '<button class="secondary small" id="tip">Tip</button><button class="secondary small" id="report">Report</button>' : ''}</div></div></div>
${statRow(d.stats)}
<div class="panel stack" id="preview-panel"><div class="run-bar" id="run-controls"><label>Data<select id="mode"><option value="demo">Demo fixtures</option><option value="live">CoinGecko live</option></select></label><label>Scenario<select id="scenario"><option value="normal">Normal</option><option value="storm">Storm</option><option value="quiet">Quiet</option></select></label><div id="status" class="notice" role="status">Loading…</div></div><div id="experience" class="app-stage"></div><div id="attribution"></div><div id="data-sources"></div></div>
<div class="studio detail-cols"><section class="panel stack"><h2>About this application</h2><dl class="facts"><dt>Data sources</dt><dd>${(s.dataTypes ?? a.sources).map(x => `<span class="tag">${esc(sourceLabel(x.replace(/^data\./, '')))}</span>`).join(' ') || 'None'}</dd><dt>Capabilities</dt><dd>${esc([`${s.nodes ?? 0} calculations`, `${s.components ?? 0} interface components`, s.inputs ? `${s.inputs} controls` : '', s.interactive ? 'interactive' : '', s.charts ? 'charts' : '', s.walletAddress ? 'reads a wallet address you provide' : '', s.modules?.length ? `${s.modules.length} module${s.modules.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · '))}</dd>
<dt>Interface</dt><dd>${esc((s.componentTypes ?? []).join(', ') || '—')}</dd><dt>License</dt><dd><b>${esc(a.license)}</b> <small class="muted">${esc(a.licenseText)}</small></dd><dt>Remixing</dt><dd>${a.remixPolicy === 'open' && a.license !== 'ALL-RIGHTS-RESERVED' ? 'Allowed, with attribution to this version' : 'Not allowed'}</dd>
<dt>Stable link</dt><dd><a href="${stable}"><code>${stable}</code></a> <small class="muted">always the latest version</small></dd><dt>This version</dt><dd><a href="${stable}/v/${v.number}"><code>${stable}/v/${v.number}</code></a> <small class="muted">immutable</small></dd>
<dt>Version record</dt><dd><a href="${P}/p/${esc(d.provenance.publicationId)}"><code>${esc(d.provenance.publicationId.slice(0, 8))}…</code></a>${d.provenance.attestation ? ` · <span class="good" id="attested">statement signed by ${esc(d.provenance.attestation.wallet)}</span>` : d.viewer.isOwner ? ' · <button class="secondary small" id="attest">Sign statement with wallet</button> <small class="muted">off-chain, no fee</small>' : ''}</dd></dl>${v.notes ? `<p><b>Release notes:</b> ${esc(v.notes)}</p>` : ''}</section>
<section class="panel stack" id="versions"><h2>Version history</h2><ol class="versions" reversed>${d.versions.map(x => `<li${x.number === v.number ? ' aria-current="true"' : ''}><a href="${stable}/v/${x.number}"><b>v${x.number}</b></a> <small class="muted">${date(x.createdAt)}${x.rolledBackFrom ? ` · rollback to v${x.rolledBackFrom}` : ''}</small>${x.notes ? ` — ${esc(x.notes)}` : ''}${d.viewer.isOwner && x.number !== a.latestVersion ? ` <button class="secondary small" data-rollback="${x.number}">Roll back to v${x.number}</button>` : ''}</li>`).join('')}</ol>
${d.versions.length > 1 ? `<form class="row wrap" id="compare-form"><label>Compare<select name="from">${d.versions.map(x => `<option ${x.number === Math.max(1, v.number - 1) ? 'selected' : ''}>${x.number}</option>`).join('')}</select></label><label>with<select name="to">${d.versions.map(x => `<option ${x.number === v.number ? 'selected' : ''}>${x.number}</option>`).join('')}</select></label><button class="secondary small" type="submit">Show changes</button></form><div id="comparison"></div>` : ''}</section></div>
<section class="panel stack" id="provenance"><h2>Provenance</h2><p class="muted">Loading…</p></section>
<section class="panel stack" id="family"><h2>Remix family</h2><div id="family-body" class="muted">Loading…</div></section>
${d.viewer.isOwner || d.viewer.isAdmin ? '<section class="panel stack" id="manage"></section>' : ''}
<div class="studio detail-cols"><section class="panel stack" id="reviews"><h2>Ratings & reviews</h2><div id="review-form"></div><div id="review-list" class="muted">Loading…</div></section>
<section class="panel stack" id="comments"><h2>Feedback</h2><div id="comment-list" class="muted">Loading…</div>${me ? '<form id="comment-form" class="stack"><label>Add a comment<textarea name="body" maxlength="2000" required></textarea></label><button class="secondary" type="submit">Post comment</button></form>' : '<p class="muted">Sign in to leave feedback.</p>'}</section></div></div>`;

  const record = (kind: 'view' | 'run') => post(`/api/apps/${enc(a.slug)}/events`, {kind, version: v.number}).catch(() => {});
  if (a.status === 'published') void record('view');

  // Live preview runs on load. A "view" is recorded when the page opens; a "run" when the visitor
  // first interacts with the running application (changes an input, switches a tab, clicks).
  const experience = main.querySelector<HTMLElement>('#experience')!, status = main.querySelector<HTMLElement>('#status')!;
  const mode = main.querySelector<HTMLSelectElement>('#mode')!, scenario = main.querySelector<HTMLSelectElement>('#scenario')!;
  let host: Host | null = null, ran = false;
  const engaged = () => { if (!ran && a.status === 'published') { ran = true; void record('run'); } };
  for (const ev of ['input', 'change', 'click']) experience.addEventListener(ev, engaged);
  applyAppearance(experience, v.spec as never);
  const app = await compileWithResolvedModules(v.spec);
  if (!app.ok) { status.className = 'notice error'; status.textContent = 'This version cannot run: its specification has errors.'; experience.innerHTML = diagnosticsHtml(app, true); }
  else {
    await loadCatalogModes();
    applyDefaultMode(mode, scenario);
    // Apps with the wallet permission see an address only after the viewer chooses to share one.
    // Reading is public on-chain data: no signature is requested and nothing can be moved.
    let sharedWallet: string | null = null;
    if (app.spec.permissions.wallet === 'address') {
      const controls = main.querySelector<HTMLElement>('#run-controls')!;
      controls.insertAdjacentHTML('beforeend', `<div class="row wallet-consent" id="wallet-consent"><span class="muted small">This app can read a wallet address you choose to share (public data, read-only).</span><button type="button" class="secondary small" id="share-wallet">Share my wallet address</button></div>`);
      const consent = controls.querySelector<HTMLElement>('#wallet-consent')!;
      const render = () => {
        consent.innerHTML = sharedWallet ? `<span class="small">Sharing <code>${esc(sharedWallet.slice(0, 4))}…${esc(sharedWallet.slice(-4))}</code> with this app (read-only).</span><button type="button" class="secondary small" id="stop-sharing">Stop sharing</button>`
          : `<span class="muted small">This app can read a wallet address you choose to share (public data, read-only).</span><button type="button" class="secondary small" id="share-wallet">Share my wallet address</button>`;
        consent.querySelector('#share-wallet')?.addEventListener('click', () => void guard(ctx, async () => { sharedWallet = me?.wallet ?? await connectedAddress(); render(); start(); }));
        consent.querySelector('#stop-sharing')?.addEventListener('click', () => { sharedWallet = null; render(); start(); });
      };
      render();
    }
    const start = () => {
      const initialState = host?.session.state();
      host?.dispose();
      host = mountV3(experience, app, {initialState, view: () => ({mode: mode.value as 'demo' | 'live', scenario: scenario.value}), wallet: sharedWallet, onPass: sess => {
        main.querySelector('#attribution')!.innerHTML = appAttributionHtml(sess);
        main.querySelector('#data-sources')!.innerHTML = appSourcesHtml(sess);
        const records = sess.app.order.map(id => sess.node(id)!), failed = records.find(r => r.status === 'unavailable');
        const stale = failed ? null : staleStatus(records.flatMap(r => r.provenance ? [r.provenance] : []));
        if (failed) showDataError(status, failed.error, {retry: () => host?.session.refresh(), useDemo: mode.value !== 'demo' ? () => { mode.value = 'demo'; scenario.disabled = false; start(); } : undefined});
        else { status.className = stale ? 'notice stale' : 'notice'; status.textContent = records.some(r => r.status === 'loading') ? 'Loading…' : stale ?? 'Ready'; }
      }});
    };
    mode.addEventListener('change', () => { scenario.disabled = mode.value === 'live'; start(); });
    scenario.addEventListener('change', start);
    start();
  }
  main.querySelector('#attest')?.addEventListener('click', () => void guard(ctx, async () => { await attest(d.provenance.publicationId); await appPage(ctx, slug, n); }, 'Statement signed'));

  const needAccount = () => { if (!me) { ctx.toast('Sign in with a Solana wallet first'); return true; } return false; };
  const remix = async () => {
    if (needAccount() || !d.remix.allowed) return;
    const r = await post<{project: {id: string}}>(`/api/apps/${enc(a.slug)}/remix`, n ? {version: n} : {});
    location.href = `${P}/studio?server=${enc(r.project.id)}`;
  };
  main.querySelector('#remix')!.addEventListener('click', () => void guard(ctx, remix));
  if (location.hash === '#remix') main.querySelector<HTMLElement>('#remix')!.focus();
  main.querySelector('#buy')?.addEventListener('click', () => void guard(ctx, async () => {
    if (needAccount() || !premium) return;
    if (premium.currency === 'SOL') { if (await pay({kind: 'purchase', listingId: premium.listingId})) { ctx.toast('Payment verified on devnet. The template is yours.', 'good'); await appPage(ctx, slug, n); } return; }
    if (!confirm(`Record a simulated devnet purchase of this template for ${(premium.priceMinor / 100).toFixed(2)} ${premium.currency}? No wallet is charged and no funds move.`)) return;
    await post(`/api/marketplace/listings/${enc(premium.listingId)}/purchase`);
    await appPage(ctx, slug, n);
  }, 'Simulated purchase recorded'));
  main.querySelector('#fav')!.addEventListener('click', e => void guard(ctx, async () => {
    if (needAccount()) return;
    const b = e.currentTarget as HTMLButtonElement, on = b.getAttribute('aria-pressed') !== 'true';
    const r = on ? await post<{count: number}>(`/api/apps/${enc(a.slug)}/favourite`) : await del<{count: number}>(`/api/apps/${enc(a.slug)}/favourite`);
    b.setAttribute('aria-pressed', String(on)); b.innerHTML = favLabel(on);
    main.querySelector('#fav-count')!.textContent = String(r.count);
  }));
  main.querySelector('#tip')?.addEventListener('click', () => void guard(ctx, async () => {
    if (needAccount()) return;
    const voc = await vocab();
    if (voc.marketplace.mode === 'devnet') {
      const sol = prompt(`Tip amount in devnet SOL (${voc.marketplace.tip.min / 1e9}–${voc.marketplace.tip.max / 1e9}). ${voc.marketplace.splits.tip}% goes to the creator. You will see the exact transfers before your wallet signs.`, '0.01');
      if (!sol) return;
      if (await pay({kind: 'tip', slug: a.slug, lamports: Math.round(Number(sol) * 1e9)})) ctx.toast('Tip verified on devnet', 'good');
      return;
    }
    if (voc.marketplace.mode !== 'devnet-demo') throw new Error('Tips are disabled on this server');
    const amount = prompt(`Tip amount in ${voc.marketplace.currency} (devnet demonstration; ${voc.marketplace.splits.tip}% goes to the creator, nothing is charged)`, '1.00');
    if (!amount) return;
    await post(`/api/apps/${enc(a.slug)}/tip`, {amountMinor: Math.round(Number(amount) * 100)});
  }, 'Simulated devnet tip recorded'));
  main.querySelector('#report')?.addEventListener('click', () => reportDialog(ctx, 'application', a.id));

  main.querySelectorAll<HTMLButtonElement>('[data-rollback]').forEach(b => b.addEventListener('click', () => void guard(ctx, async () => {
    if (!confirm(`Publish a new version with the content of v${b.dataset.rollback}? Existing versions stay unchanged.`)) return;
    const r = await post<{number: number}>(`/api/apps/${enc(a.slug)}/rollback`, {to: Number(b.dataset.rollback)});
    location.href = `${stable}/v/${r.number}`;
  })));
  main.querySelector<HTMLFormElement>('#compare-form')?.addEventListener('submit', e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement);
    void guard(ctx, async () => { main.querySelector('#comparison')!.innerHTML = comparisonHtml(await api<Comparison>(`/api/apps/${enc(a.slug)}/compare?from=${f.get('from')}&to=${f.get('to')}`)); });
  });

  void api<{ancestors: (FamilyNode & {version: number})[]; children: Tree[]}>(`/api/apps/${enc(a.slug)}/family`).then(f => {
    const tree = (t: Tree[]): string => t.length ? `<ul class="family">${t.map(c => `<li><span class="family-node"><a href="${P}/a/${esc(c.slug)}">${esc(c.title)}</a> <small>by ${ownerLink(c.owner)}, from v${c.fromVersion}</small></span>${tree(c.children)}</li>`).join('')}</ul>` : '';
    // One drawn tree: the oldest ancestor at the top, each remix nested under its source, this
    // application marked, and its own published remixes nested beneath it.
    const self = `<span class="family-node current" aria-current="true"><b>${esc(a.title)}</b> <small>this application</small></span>${tree(f.children)}`;
    const chain = [...f.ancestors].reverse().reduceRight((inner, x) => `<ul class="family"><li><span class="family-node">${x.slug ? `<a href="${P}/a/${esc(x.slug)}/v/${x.version}">${esc(x.title)} v${x.version}</a>` : esc(x.title)} <small>by ${ownerLink(x.owner)}</small></span>${inner}</li></ul>`, `<ul class="family"><li>${self}</li></ul>`);
    const remixes = f.children.length ? `${f.children.length} published remix${f.children.length === 1 ? '' : 'es'}` : 'No published remixes yet';
    main.querySelector('#family-body')!.outerHTML = `<div id="family-body"><p class="muted small">${f.ancestors.length ? `A remix, ${f.ancestors.length} generation${f.ancestors.length === 1 ? '' : 's'} from the original.` : 'An original application (not a remix).'} ${remixes}.</p><nav aria-label="Remix lineage">${chain}</nav></div>`;
  }).catch(() => {});

  solanaInfo ??= api('/api/solana/info');
  void solanaInfo.then(info => provenancePanel(main.querySelector<HTMLElement>('#provenance')!, d.provenance.publicationId, {owner: d.viewer.isOwner, attestations: info.attestations.mode, toast: ctx.toast}))
    .catch(e => { main.querySelector('#provenance')!.innerHTML = `<h2>Provenance</h2><div class="notice error">${esc((e as Error).message)}</div>`; });
  void loadReviews(ctx, d);
  void loadComments(ctx, d);
  if (d.viewer.isOwner || d.viewer.isAdmin) await manage(ctx, d);
}

function comparisonHtml(c: Comparison): string {
  const x = c.changes;
  if (c.sameContent) return `<p class="notice">v${c.from} and v${c.to} have identical content.</p>`;
  const list = (title: string, ch: Change<string>) => ch.added.length + ch.removed.length + ch.changed.length ? `<li><b>${title}</b>: ${[...ch.added.map(i => `<span class="added">+ ${esc(i)}</span>`), ...ch.removed.map(i => `<span class="removed">− ${esc(i)}</span>`), ...ch.changed.map(i => `<span class="changed">~ ${esc(i)}</span>`)].join(' ')}</li>` : '';
  const edge = (e: {from: string; to: string; port: string}) => `${esc(e.from)} → ${esc(e.to)}.${esc(e.port)}`;
  const j = (val: unknown) => esc(typeof val === 'string' ? val : JSON.stringify(val));
  // A changed value reads as two labelled lines; <del>/<ins> carry the meaning for screen readers too.
  const ba = (before: unknown, after: unknown) => `<div class="before-after"><del><span class="ba-label">Before</span>${j(before)}</del><ins><span class="ba-label">After</span>${j(after)}</ins></div>`;
  return `<div class="comparison"><p class="comparison-head"><b>${x.total}</b> change${x.total === 1 ? '' : 's'} from v${c.from} to v${c.to}</p><ul class="diff">
${list('Nodes', x.nodes)}${x.connections.added.length + x.connections.removed.length ? `<li><b>Connections</b>: ${[...x.connections.added.map(e => `<span class="added">+ ${edge(e)}</span>`), ...x.connections.removed.map(e => `<span class="removed">− ${edge(e)}</span>`)].join(' ')}</li>` : ''}
${x.calculations.map(k => `<li><b>Calculation</b> <code>${esc(k.node)}.${esc(k.key)}</code>: ${ba(k.before, k.after)}</li>`).join('')}
${list('Data sources', x.sources)}${list('Interface components', x.components)}${list('Inputs', x.inputs)}
${x.settings.slice(0, 20).map(s => `<li><b>Setting</b> <code>${esc(s.path)}</code> ${esc(s.change)}${s.change === 'changed' ? ba(s.before, s.after) : ''}</li>`).join('')}</ul></div>`;
}

async function loadReviews(ctx: Ctx, d: AppView) {
  const {main} = ctx, slug = d.application.slug;
  const list = await api<{id: string; rating: number; body: string; version: number; updatedAt: string; author: Owner | null}[]>(`/api/apps/${enc(slug)}/reviews`).catch(() => []);
  main.querySelector('#review-list')!.outerHTML = `<div id="review-list">${list.length ? `<ul class="reviews">${list.map(r => `<li><b class="stars" role="img" aria-label="${r.rating} out of 5">${icon('star', {filled: true}).repeat(r.rating)}${icon('star').repeat(5 - r.rating)}</b> <small>${ownerLink(r.author)} · v${r.version} · ${date(r.updatedAt)}</small>${r.body ? `<p>${esc(r.body)}</p>` : ''}${ctx.me ? ` <button class="link small" data-report-review="${esc(r.id)}">Report</button>` : ''}</li>`).join('')}</ul>` : '<p class="muted">No reviews yet.</p>'}</div>`;
  main.querySelectorAll<HTMLButtonElement>('[data-report-review]').forEach(b => b.addEventListener('click', () => reportDialog(ctx, 'review', b.dataset.reportReview!)));
  const formEl = main.querySelector<HTMLElement>('#review-form')!;
  if (!d.viewer.canReview) { formEl.innerHTML = d.viewer.isOwner ? '' : ctx.me ? '' : '<p class="muted">Sign in to rate this application.</p>'; return; }
  const mine = d.viewer.review;
  formEl.innerHTML = `<form class="stack" id="rate"><fieldset class="row rating"><legend>Your rating</legend>${[1, 2, 3, 4, 5].map(i => `<label><input type="radio" name="rating" value="${i}" ${mine?.rating === i ? 'checked' : ''} required> ${i} ${icon('star')}<span class="sr-only"> star${i > 1 ? 's' : ''}</span></label>`).join('')}</fieldset><label>Review <small class="muted">optional</small><textarea name="body" maxlength="2000">${esc(mine?.body ?? '')}</textarea></label><div class="row"><button class="secondary" type="submit">${mine ? 'Update review' : 'Submit review'}</button>${mine ? '<button class="secondary" type="button" id="delete-review">Delete</button>' : ''}</div></form>`;
  formEl.querySelector<HTMLFormElement>('#rate')!.addEventListener('submit', e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement);
    void guard(ctx, async () => { await post(`/api/apps/${enc(slug)}/reviews`, {rating: Number(f.get('rating')), body: String(f.get('body') ?? '')}); d.viewer.review = {rating: Number(f.get('rating')), body: String(f.get('body') ?? '')}; await loadReviews(ctx, d); }, 'Review saved');
  });
  formEl.querySelector('#delete-review')?.addEventListener('click', () => void guard(ctx, async () => { await del(`/api/apps/${enc(slug)}/reviews`); d.viewer.review = null; await loadReviews(ctx, d); }));
}

async function loadComments(ctx: Ctx, d: AppView) {
  const {main} = ctx, slug = d.application.slug;
  const list = await api<{id: string; parentId: string | null; body: string; createdAt: string; author: Owner | null; canDelete: boolean}[]>(`/api/apps/${enc(slug)}/comments`).catch(() => []);
  main.querySelector('#comment-list')!.outerHTML = `<div id="comment-list">${list.length ? `<ul class="comments">${list.map(c => `<li data-comment="${esc(c.id)}"><small>${ownerLink(c.author)} · ${date(c.createdAt)}</small><p>${esc(c.body)}</p>${c.canDelete ? `<button class="link small" data-del-comment="${esc(c.id)}">Delete</button>` : ''}${ctx.me ? ` <button class="link small" data-report-comment="${esc(c.id)}">Report</button>` : ''}</li>`).join('')}</ul>` : '<p class="muted">No feedback yet.</p>'}</div>`;
  main.querySelectorAll<HTMLButtonElement>('[data-del-comment]').forEach(b => b.addEventListener('click', () => void guard(ctx, async () => { await del(`/api/comments/${enc(b.dataset.delComment!)}`); await loadComments(ctx, d); })));
  main.querySelectorAll<HTMLButtonElement>('[data-report-comment]').forEach(b => b.addEventListener('click', () => reportDialog(ctx, 'comment', b.dataset.reportComment!)));
  const form = main.querySelector<HTMLFormElement>('#comment-form');
  if (form && !form.dataset.wired) {
    form.dataset.wired = '1';
    form.addEventListener('submit', e => {
      e.preventDefault();
      const body = String(new FormData(form).get('body') ?? '');
      void guard(ctx, async () => { await post(`/api/apps/${enc(slug)}/comments`, {body}); form.reset(); await loadComments(ctx, d); });
    });
  }
}

/** Owner and staff controls on the details page. */
async function manage(ctx: Ctx, d: AppView) {
  const el = ctx.main.querySelector<HTMLElement>('#manage')!, a = d.application, voc = await vocab();
  const slug = enc(a.slug);
  const opt = (list: [string, string][], v: string) => list.map(([id, label]) => `<option value="${esc(id)}" ${id === v ? 'selected' : ''}>${esc(label)}</option>`).join('');
  el.innerHTML = `<h2>${d.viewer.isOwner ? 'Manage your application' : 'Staff controls'}</h2>
${d.viewer.isOwner ? `<form class="row wrap" id="settings"><label>Visibility<select name="visibility">${opt([['public', 'Public'], ['unlisted', 'Unlisted']], a.visibility)}</select></label><label>Category<select name="category">${opt(voc.categories.map(c => [c.id, c.label]), a.category)}</select></label><label>Remixing<select name="remixPolicy">${opt([['open', 'Allow remixes'], ['closed', 'No remixes']], a.remixPolicy)}</select></label><label>License<select name="license">${opt(voc.licenses.map(l => [l.id, l.id]), a.license)}</select></label><button class="secondary" type="submit">Save settings</button></form>
<div class="row wrap"><a class="button secondary" id="edit" href="#">Edit in Studio</a>${a.status === 'published' ? '<button class="secondary" id="unpublish">Unpublish</button>' : a.status === 'unpublished' ? '<button class="secondary" id="republish">Republish</button>' : ''}<small class="muted">Unpublishing hides the application and every version link; nothing is deleted.</small></div>` : ''}
${d.viewer.isAdmin ? `<div class="row wrap"><button class="secondary" id="feature">${a.featured ? 'Remove from featured' : 'Feature'}</button><button class="secondary" id="remove">${a.status === 'removed' ? 'Restore' : 'Remove (moderation)'}</button></div>` : ''}`;
  el.querySelector<HTMLFormElement>('#settings')?.addEventListener('submit', e => {
    e.preventDefault();
    void guard(ctx, () => post(`/api/apps/${slug}`, Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement)), 'PATCH'), 'Settings saved');
  });
  el.querySelector('#edit')?.addEventListener('click', e => {
    e.preventDefault();
    void guard(ctx, async () => {
      const projects = await api<{id: string; application: {slug: string} | null}[]>('/api/projects');
      const p = projects.find(x => x.application?.slug === a.slug);
      if (!p) throw new Error('The project behind this application was deleted');
      location.href = `${P}/studio?server=${enc(p.id)}`;
    });
  });
  const reload = () => appPage(ctx, a.slug);
  el.querySelector('#unpublish')?.addEventListener('click', () => void guard(ctx, async () => { if (confirm('Unpublish? Visitors will no longer be able to open it or any of its versions.')) { await post(`/api/apps/${slug}/unpublish`); await reload(); } }));
  el.querySelector('#republish')?.addEventListener('click', () => void guard(ctx, async () => { await post(`/api/apps/${slug}/republish`); await reload(); }));
  el.querySelector('#feature')?.addEventListener('click', () => void guard(ctx, async () => { await post(`/api/admin/apps/${slug}/feature`, {featured: !a.featured}); await reload(); }));
  el.querySelector('#remove')?.addEventListener('click', () => void guard(ctx, async () => {
    if (a.status !== 'removed' && !confirm('Remove this application for policy reasons?')) return;
    await post(`/api/admin/apps/${slug}/${a.status === 'removed' ? 'restore' : 'remove'}`); await reload();
  }));
}

function reportDialog(ctx: Ctx, targetType: string, targetId: string) {
  if (!ctx.me) { ctx.toast('Sign in to report content'); return; }
  void vocab().then(voc => {
    const dlg = document.createElement('dialog');
    dlg.setAttribute('aria-labelledby', 'report-title');
    dlg.innerHTML = `<form method="dialog" class="stack"><h2 id="report-title">Report ${esc(targetType)}</h2><label>Reason<select name="reason">${voc.reportReasons.map(r => `<option>${esc(r)}</option>`).join('')}</select></label><label>Details <small class="muted">optional</small><textarea name="details" maxlength="1000"></textarea></label><div class="row"><button value="send" id="send-report">Send report</button><button value="cancel" class="secondary">Cancel</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      const f = new FormData(dlg.querySelector('form')!);
      if (dlg.returnValue === 'send') void guard(ctx, () => post('/api/reports', {targetType, targetId, reason: f.get('reason'), details: f.get('details')}), 'Report sent to moderators');
      dlg.remove();
    });
    dlg.showModal();
  });
}

// ── Creator dashboard ─────────────────────────────────────────────────────
interface Dashboard {
  applications: {slug: string; title: string; status: string; visibility: string; latestVersion: number; publishedAt: string; featured: boolean; views30d: number; runs30d: number; visitors30d: number; favourites: number; remixes: number; rating: {average: number | null; count: number}; daily: {day: string; views: number; runs: number}[]}[];
  history: {slug?: string; title?: string; number: number; createdAt: string; notes: string; rolledBackFrom: number | null}[];
  remixes: {source?: string; sourceVersion: number; by: Owner | null; createdAt: string; published: {slug: string; title: string} | null}[];
  totals: {applications: number; published: number; views30d: number; runs30d: number; favourites: number; remixes: number};
  earnings: {records: {kind: string; amountMinor: number; creatorShareMinor: number; currency: string; createdAt: string}[]; creatorShareMinor: number; currency: string; simulated: boolean};
}
interface ServerProject { id: string; title: string; updatedAt: string; archived: boolean; owner: boolean; role: string; workspaceId: string; application: {slug: string; status: string; visibility: string; latestVersion: number} | null }
interface Profile { handle: string; headline: string; website: string; acceptsTips: boolean; defaultLicense: string }

function sparkline(daily: {views: number; runs: number}[]): string {
  const max = Math.max(1, ...daily.map(d => d.views + d.runs));
  return `<svg class="spark" viewBox="0 0 ${daily.length * 4} 24" width="${daily.length * 4}" height="24" role="img" aria-label="Daily views and runs, last 30 days">${daily.map((d, i) => { const h = Math.round((d.views + d.runs) / max * 22); return `<rect x="${i * 4}" y="${24 - h}" width="3" height="${h}"><title>${d.views} views, ${d.runs} runs</title></rect>`; }).join('')}</svg>`;
}

export async function dashboardPage(ctx: Ctx) {
  const {main, me} = ctx;
  document.title = 'Dashboard — FOUNDRY';
  if (!me) { main.innerHTML = `<div class="panel stack narrow"><h2>Creator dashboard</h2><p class="muted">Sign in with a Solana wallet to publish applications and see their recorded usage.</p></div>`; return; }
  const [dash, projects, profile, workspaces, voc, collections] = await Promise.all([
    api<Dashboard>('/api/dashboard'), api<ServerProject[]>('/api/projects'), api<Profile>('/api/me/profile'),
    api<{id: string; name: string; personal: boolean; role: string}[]>('/api/workspaces'), vocab(), api<{id: string; title: string; kind: string; visibility: string}[]>('/api/collections?mine=1'),
  ]);
  const t = dash.totals;
  main.innerHTML = `<div class="section-head"><div><div class="kicker">CREATOR DASHBOARD</div><h2>${esc(me.displayName)}</h2><p class="muted">Usage counts are recorded views and runs by other people (your own use is not counted), deduplicated per visitor every 30 minutes.</p></div><div class="row"><a class="button" href="${P}/studio?blank=1">New application</a><a class="button secondary" href="${P}/u/${esc(profile.handle)}">Public profile</a></div></div>
<dl class="facts stat-row" id="totals"><div><dt>Applications</dt><dd>${t.applications} <small class="muted">(${t.published} published)</small></dd></div><div><dt>Views · 30d</dt><dd>${t.views30d}</dd></div><div><dt>Runs · 30d</dt><dd>${t.runs30d}</dd></div><div><dt>Favourites</dt><dd>${t.favourites}</dd></div><div><dt>Remixes</dt><dd>${t.remixes}</dd></div></dl>
<section class="section"><h3>Applications</h3>${dash.applications.length ? `<div class="table-wrap"><table class="data" id="app-table"><thead><tr><th>Application</th><th>Status</th><th>Version</th><th>Views</th><th>Runs</th><th>Visitors</th><th aria-label="Favourites">${icon('heart')}</th><th>Remixes</th><th>Rating</th><th>Last 30 days</th></tr></thead><tbody>${dash.applications.map(x => `<tr><td><a href="${P}/a/${esc(x.slug)}">${esc(x.title)}</a></td><td>${esc(x.status)}${x.status === 'published' && x.visibility === 'unlisted' ? ' · unlisted' : ''}${x.featured ? ' · featured' : ''}</td><td>v${x.latestVersion}</td><td>${x.views30d}</td><td>${x.runs30d}</td><td>${x.visitors30d}</td><td>${x.favourites}</td><td>${x.remixes}</td><td>${x.rating.count ? `${x.rating.average} (${x.rating.count})` : '—'}</td><td>${sparkline(x.daily)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nothing published yet. Publish from Studio while signed in.</div>'}</section>
<div class="studio detail-cols"><section class="panel stack"><h3>Projects in your account</h3>${projects.length ? `<ul class="projects" id="server-projects">${projects.map(p => `<li class="row between"><span><a href="${P}/studio?server=${esc(p.id)}"><b>${esc(p.title)}</b></a><br><small class="muted">${p.application ? `${esc(p.application.status)} as <a href="${P}/a/${esc(p.application.slug)}">${esc(p.application.slug)}</a> v${p.application.latestVersion}` : 'Draft · not published'} · ${p.owner ? 'owner' : esc(p.role)} · edited ${date(p.updatedAt)}</small></span><span class="row"><a class="button small secondary" href="${P}/studio?server=${esc(p.id)}">Open</a>${p.owner ? `<button class="secondary small" data-del-project="${esc(p.id)}">Delete</button>` : ''}</span></li>`).join('')}</ul>` : '<div class="empty">No account projects. Studio projects are linked to your account when you publish them.</div>'}</section>
<section class="panel stack"><h3>Publication history</h3>${dash.history.length ? `<ul class="history">${dash.history.slice(0, 25).map(h => `<li><a href="${P}/a/${esc(h.slug ?? '')}/v/${h.number}">${esc(h.title ?? '')} v${h.number}</a> <small class="muted">${date(h.createdAt)}${h.rolledBackFrom ? ` · rollback to v${h.rolledBackFrom}` : ''}${h.notes ? ` · ${esc(h.notes)}` : ''}</small></li>`).join('')}</ul>` : '<p class="muted">No versions yet.</p>'}</section></div>
<div class="studio detail-cols"><section class="panel stack"><h3>Remixes of your work</h3>${dash.remixes.length ? `<ul>${dash.remixes.map(r => `<li>${r.published ? `<a href="${P}/a/${esc(r.published.slug)}">${esc(r.published.title)}</a>` : '<span class="muted">Unpublished remix</span>'} <small>from ${esc(r.source ?? '')} v${r.sourceVersion} by ${ownerLink(r.by)} · ${date(r.createdAt)}</small></li>`).join('')}</ul>` : '<p class="muted">No remixes yet.</p>'}</section>
<section class="panel stack" id="earnings"><h3>Earnings <span class="tag demo">devnet demonstration</span></h3>${voc.marketplace.mode === 'off' ? '<p class="muted">Monetization is disabled on this server.</p>' : ''}<p><b>${money(dash.earnings.creatorShareMinor, dash.earnings.currency)}</b> creator share recorded <small class="muted">(simulated; no funds were transferred)</small></p>${dash.earnings.records.length ? `<ul>${dash.earnings.records.slice(0, 10).map(r => `<li>${esc(r.kind)} · ${money(r.amountMinor, r.currency)} → you ${money(r.creatorShareMinor, r.currency)} <small class="muted">${date(r.createdAt)}</small></li>`).join('')}</ul>` : ''}</section></div>
<div class="studio detail-cols"><form class="panel stack" id="profile-form"><h3>Creator profile</h3><label>Handle <small class="muted">your profile URL: ${P}/u/handle</small><input name="handle" required pattern="[a-z0-9][a-z0-9\\-]{2,29}" value="${esc(profile.handle)}"></label><label>Headline<input name="headline" maxlength="120" value="${esc(profile.headline)}"></label><label>Website<input name="website" type="url" placeholder="https://" value="${esc(profile.website)}"></label><label>Default license<select name="defaultLicense">${voc.licenses.map(l => `<option ${l.id === profile.defaultLicense ? 'selected' : ''}>${esc(l.id)}</option>`).join('')}</select></label><label class="check"><input type="checkbox" name="acceptsTips" ${profile.acceptsTips ? 'checked' : ''}> Accept tips (devnet demonstration)</label><button type="submit">Save profile</button></form>
<section class="panel stack"><h3>Workspaces & collections</h3><ul>${workspaces.map(w => `<li><b>${esc(w.name)}</b> <small class="muted">${w.personal ? 'personal' : esc(w.role)}</small></li>`).join('')}</ul><form class="row" id="new-workspace"><input name="name" maxlength="60" required placeholder="Team workspace name" aria-label="Team workspace name"><button class="secondary small">Create workspace</button></form>
<ul>${collections.map(c => `<li><a href="${P}/collections/${esc(c.id)}">${esc(c.title)}</a> <small class="muted">${esc(c.kind)} · ${esc(c.visibility)}</small></li>`).join('') || '<li class="muted">No collections.</li>'}</ul><form class="row" id="new-collection"><input name="title" maxlength="80" required placeholder="Collection title" aria-label="Collection title"><button class="secondary small">Create collection</button></form></section></div>
<section class="panel stack danger" id="delete-account"><h3>Delete account</h3><p class="muted">Unpublishes all your applications, deletes your projects, drafts, reviews, comments, collections, listings and profile, and signs you out everywhere. Immutable version records stay but are no longer linked to you. This cannot be undone.</p><form class="row" id="delete-form"><input name="confirm" required placeholder="Type your wallet address to confirm" aria-label="Wallet address confirmation" size="46"><button class="danger">Delete my account</button></form></section>`;
  main.querySelectorAll<HTMLButtonElement>('[data-del-project]').forEach(b => b.addEventListener('click', () => void guard(ctx, async () => {
    if (!confirm('Delete this project? Its application is unpublished; immutable version records remain hidden.')) return;
    await del(`/api/projects/${enc(b.dataset.delProject!)}`); await dashboardPage(ctx);
  })));
  main.querySelector<HTMLFormElement>('#profile-form')!.addEventListener('submit', e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement);
    void guard(ctx, () => post('/api/me/profile', {handle: f.get('handle'), headline: f.get('headline'), website: f.get('website'), defaultLicense: f.get('defaultLicense'), acceptsTips: f.get('acceptsTips') === 'on'}, 'PATCH'), 'Profile saved');
  });
  main.querySelector<HTMLFormElement>('#new-workspace')!.addEventListener('submit', e => { e.preventDefault(); void guard(ctx, async () => { await post('/api/workspaces', {name: new FormData(e.currentTarget as HTMLFormElement).get('name')}); await dashboardPage(ctx); }); });
  main.querySelector<HTMLFormElement>('#new-collection')!.addEventListener('submit', e => { e.preventDefault(); void guard(ctx, async () => { await post('/api/collections', {title: new FormData(e.currentTarget as HTMLFormElement).get('title')}); await dashboardPage(ctx); }); });
  main.querySelector<HTMLFormElement>('#delete-form')!.addEventListener('submit', e => {
    e.preventDefault();
    const confirmText = String(new FormData(e.currentTarget as HTMLFormElement).get('confirm') ?? '');
    if (!confirm('Permanently delete your FOUNDRY account?')) return;
    void guard(ctx, async () => { await post('/api/me/delete', {confirm: confirmText}); location.href = P; });
  });
}

// ── Creator page by handle ────────────────────────────────────────────────
export async function handlePage(ctx: Ctx, handle: string) {
  const d = await api<{creator: {id: string; displayName: string; bio: string; handle: string; headline: string; website: string; createdAt: string}; applications: AppCard[]; collections: {id: string; title: string; description: string}[]}>(`/api/u/${enc(handle)}`);
  const c = d.creator;
  document.title = `${c.displayName} — FOUNDRY`;
  ctx.main.innerHTML = `<div class="stack"><div><div class="kicker">CREATOR · @${esc(c.handle)}</div><h1 style="font-size:clamp(30px,4vw,48px)">${esc(c.displayName)}</h1>${c.headline ? `<p class="lede">${esc(c.headline)}</p>` : ''}${c.bio ? `<p>${esc(c.bio)}</p>` : ''}<small>Wallet-verified · joined ${date(c.createdAt)}${c.website ? ` · <a href="${esc(c.website)}" rel="noopener nofollow ugc" target="_blank">${esc(c.website.replace(/^https:\/\//, ''))}</a>` : ''}</small></div>
<h2>Applications</h2>${grid(d.applications, 'No public applications yet.')}${d.collections.length ? `<h2>Collections</h2><ul class="collections">${d.collections.map(x => `<li class="panel"><a href="${P}/collections/${esc(x.id)}"><b>${esc(x.title)}</b></a>${x.description ? `<p class="muted">${esc(x.description)}</p>` : ''}</li>`).join('')}</ul>` : ''}</div>`;
}

// ── Collections ───────────────────────────────────────────────────────────
export async function collectionPage(ctx: Ctx, id: string) {
  const d = await api<{collection: {id: string; title: string; description: string; kind: string; ownerId: string; owner: Owner | null}; applications: AppCard[]}>(`/api/collections/${enc(id)}`);
  const c = d.collection, mine = ctx.me?.id === c.ownerId;
  document.title = `${c.title} — FOUNDRY`;
  ctx.main.innerHTML = `<div class="stack"><div><div class="kicker">${c.kind === 'staff' ? 'STAFF SELECTION' : 'COLLECTION'}</div><h1 style="font-size:clamp(28px,4vw,44px)">${esc(c.title)}</h1>${c.description ? `<p class="lede">${esc(c.description)}</p>` : ''}<small>Curated by ${ownerLink(c.owner)}</small></div>
${mine ? '<form class="row" id="add-item"><input name="slug" required placeholder="Application slug, e.g. pool-radar" aria-label="Application slug"><button class="secondary small">Add application</button><button type="button" class="secondary small" id="delete-collection">Delete collection</button></form>' : ''}${grid(d.applications, 'This collection is empty.')}</div>`;
  ctx.main.querySelector<HTMLFormElement>('#add-item')?.addEventListener('submit', e => {
    e.preventDefault();
    void guard(ctx, async () => { await post(`/api/collections/${enc(id)}/items`, {slug: String(new FormData(e.currentTarget as HTMLFormElement).get('slug')).trim()}); await collectionPage(ctx, id); });
  });
  ctx.main.querySelector('#delete-collection')?.addEventListener('click', () => void guard(ctx, async () => { if (confirm('Delete this collection?')) { await del(`/api/collections/${enc(id)}`); location.href = `${P}/dashboard`; } }));
}

// ── Marketplace (devnet demonstration) ────────────────────────────────────
interface Listing { id: string; itemType: string; itemId: string; title: string; priceMinor: number; currency: string; network: string; seller: Owner | null; slug: string | null; sellerId: string }

export async function marketplacePage(ctx: Ctx) {
  document.title = 'Marketplace — FOUNDRY';
  const voc = await vocab();
  const m = voc.marketplace;
  const {items} = await api<{mode: string; items: Listing[]}>('/api/marketplace/listings');
  const LABEL: Record<string, string> = {template: 'Premium template', component: 'Reusable component', market_object: 'Market Object definition', module: 'Module'};
  const PLURAL: Record<string, string> = {template: 'Templates', component: 'Components', market_object: 'Market Objects', module: 'Modules'};
  const typeCount = (t: string) => items.filter(l => l.itemType === t).length;
  ctx.main.innerHTML = `<div class="section-head"><div><h1 style="font-size:var(--t-3xl)">Marketplace</h1><p class="muted">Templates, reusable components, Market Object definitions and modules from creators. Free, remixable applications are in <a href="${P}/apps?remixable=1">Apps</a>.</p></div><div class="modes" role="group" aria-label="Show listings of type" id="type-filter"${items.length ? '' : ' hidden'}><button type="button" data-type="" aria-pressed="true">All <span class="meta">${items.length}</span></button>${m.itemTypes.map(t => `<button type="button" data-type="${esc(t)}" aria-pressed="false">${esc(PLURAL[t] ?? LABEL[t] ?? t)} <span class="meta">${typeCount(t)}</span></button>`).join('')}</div></div>
<div class="notice ${m.mode === 'off' ? '' : 'demo'}" id="market-mode" role="note">${m.mode === 'off' ? '<b>Monetization is disabled.</b> Purchases, tips and new listings stay off until payment security, legal and data-licensing requirements are verified.' : m.mode === 'devnet' ? `<b>Solana devnet payments.</b> Purchases and tips are real transfers of devnet SOL (test tokens with no monetary value), signed by your wallet after a preview of every recipient and amount, and verified on chain before anything is granted. Proposed splits: ${m.splits.purchase}% to the creator for purchases, ${m.splits.tip}% for tips. Mainnet payments are disabled.` : `<b>Devnet demonstration.</b> Purchases and tips create simulated records in ${esc(m.currency)} on ${esc(m.network)}. No wallet is charged and no funds move. Proposed splits: ${m.splits.purchase}% to the creator for purchases, ${m.splits.tip}% for tips.`} Listings contain creator-authored configuration only, never provider data or API access.</div>
<div class="grid" id="listings" style="margin-top:var(--s-5)">${items.map(l => `<article class="card" data-type="${esc(l.itemType)}"><div class="row between"><span class="meta">${esc(LABEL[l.itemType] ?? l.itemType)}</span><span class="tag demo">${esc(l.network)}</span></div><h3>${l.slug ? `<a href="${P}/a/${esc(l.slug)}">${esc(l.title)}</a>` : esc(l.title)}</h3><small>By ${ownerLink(l.seller)}</small><p class="metric" style="font-size:var(--t-xl)">${money(l.priceMinor, l.currency)}</p>${m.mode !== 'off' && ctx.me && ctx.me.id !== l.sellerId ? `<button class="secondary" data-buy="${esc(l.id)}" data-currency="${esc(l.currency)}">${l.currency === 'SOL' ? 'Buy with devnet SOL…' : 'Simulate purchase'}</button>` : ''}</article>`).join('') || `<div class="empty market-empty"><h2>No active listings</h2><p>Creators can sell premium templates, reusable components, Market Object definitions and modules here. ${m.mode === 'off' ? 'Selling is switched off on this server, so nothing is listed.' : ctx.me ? 'List one of your published applications, components or Market Objects below.' : 'Sign in with a Solana wallet to list one of your own.'}</p><div class="row"><a class="button" href="${P}/apps?remixable=1">Browse free applications</a><a class="button secondary" href="${P}/studio">Open Studio</a></div></div>`}</div><p class="empty" id="no-type" hidden>No listings of this type yet.</p>
${m.mode !== 'off' && ctx.me ? `<section class="panel stack" id="sell"><h3>List one of your items</h3><form class="row wrap" id="sell-form"><label>Type<select name="itemType">${m.itemTypes.map(t => `<option value="${esc(t)}">${esc(LABEL[t] ?? t)}</option>`).join('')}</select></label><label>Item<select name="itemId" id="item-select" required></select></label>${m.unit === 'lamports' ? `<label>Price (devnet SOL)<input name="price" type="number" step="0.001" min="${m.price.min / 1e9}" max="${m.price.max / 1e9}" required value="0.05"></label>` : `<label>Price (${esc(m.currency)})<input name="price" type="number" step="0.01" min="${m.price.min / 100}" max="${m.price.max / 100}" required value="5.00"></label>`}<button class="secondary">Create listing</button></form><small class="muted">Templates must be your own published, public, remixable applications.</small></section>` : ''}`;
  ctx.main.querySelectorAll<HTMLButtonElement>('#type-filter button').forEach(b => b.addEventListener('click', () => {
    const type = b.dataset.type!;
    ctx.main.querySelectorAll<HTMLButtonElement>('#type-filter button').forEach(x => { x.setAttribute('aria-pressed', String(x === b)); });
    const cards = [...ctx.main.querySelectorAll<HTMLElement>('#listings [data-type]')];
    cards.forEach(c => { c.hidden = !!type && c.dataset.type !== type; });
    ctx.main.querySelector<HTMLElement>('#no-type')!.hidden = !cards.length || cards.some(c => !c.hidden);
  }));
  ctx.main.querySelectorAll<HTMLButtonElement>('[data-buy]').forEach(b => b.addEventListener('click', () => void guard(ctx, async () => {
    if (b.dataset.currency === 'SOL') { if (await pay({kind: 'purchase', listingId: b.dataset.buy})) { b.textContent = 'Purchased'; b.disabled = true; ctx.toast('Payment verified on devnet', 'good'); } return; }
    if (!confirm('Record a simulated devnet purchase? No wallet is charged.')) return;
    await post(`/api/marketplace/listings/${enc(b.dataset.buy!)}/purchase`); b.textContent = 'Purchased (simulated)'; b.disabled = true;
  }, 'Simulated purchase recorded')));
  const form = ctx.main.querySelector<HTMLFormElement>('#sell-form');
  if (!form) return;
  const itemSelect = form.querySelector<HTMLSelectElement>('#item-select')!;
  const fill = async () => {
    const type = (form.elements.namedItem('itemType') as HTMLSelectElement).value;
    let options: [string, string][] = [];
    if (type === 'template') options = (await api<{items: AppCard[]}>(`/api/apps?creator=${enc(ctx.me!.id)}&limit=60`)).items.filter(x => x.remixPolicy === 'open' && x.license !== 'ALL-RIGHTS-RESERVED').map(x => [x.id, x.title]);
    else if (type === 'component') options = (await api<{id: string; title: string}[]>('/api/components?mine=1')).map(x => [x.id, x.title]);
    else if (type === 'market_object') options = (await api<{id: string; title: string}[]>('/api/market/objects')).map(x => [x.id, x.title]);
    else options = (await api<{id: string; title: string; creatorId?: string}[]>('/api/modules').catch(() => [])).filter(x => !x.creatorId || x.creatorId === ctx.me!.id).map(x => [x.id, x.title]);
    itemSelect.innerHTML = options.map(([id, t]) => `<option value="${esc(id)}">${esc(t)}</option>`).join('') || '<option value="">No eligible items</option>';
  };
  form.querySelector('[name=itemType]')!.addEventListener('change', () => void fill());
  await fill();
  form.addEventListener('submit', e => {
    e.preventDefault();
    const f = new FormData(form);
    void guard(ctx, async () => { await post('/api/marketplace/listings', {itemType: f.get('itemType'), itemId: f.get('itemId'), priceMinor: Math.round(Number(f.get('price')) * (m.unit === 'lamports' ? 1e9 : 100))}); await marketplacePage(ctx); }, 'Listing created');
  });
}

// ── Moderation queue (staff) ──────────────────────────────────────────────
export async function adminPage(ctx: Ctx) {
  document.title = 'Moderation — FOUNDRY';
  if (ctx.me?.role !== 'admin') { ctx.main.innerHTML = '<div class="notice error">Staff only.</div>'; return; }
  const status = new URLSearchParams(location.search).get('status') ?? 'open';
  const reports = await api<{id: string; targetType: string; targetId: string; reason: string; details: string; status: string; createdAt: string; resolution: string; target: {label: string; slug?: string}}[]>(`/api/admin/reports?status=${enc(status)}`);
  ctx.main.innerHTML = `<div class="section-head"><div><div class="kicker">MODERATION</div><h2>Reports</h2></div><nav class="row">${['open', 'actioned', 'dismissed'].map(s => `<a class="button small ${s === status ? '' : 'secondary'}" href="${P}/admin?status=${s}">${s}</a>`).join('')}</nav></div>
${reports.length ? `<ul class="reports" id="reports">${reports.map(r => `<li class="panel stack"><div class="row between"><span><b>${esc(r.targetType)}</b> · ${esc(r.reason)} · <small class="muted">${date(r.createdAt)}</small></span>${r.target.slug ? `<a href="${P}/a/${esc(r.target.slug)}">Open</a>` : ''}</div><p>${esc(r.target.label)}</p>${r.details ? `<p class="muted">“${esc(r.details)}”</p>` : ''}${r.status === 'open' ? `<div class="row"><button class="secondary small" data-resolve="${esc(r.id)}" data-action="dismiss">Dismiss</button><button class="danger small" data-resolve="${esc(r.id)}" data-action="remove">${r.targetType === 'user' ? 'Suspend account' : 'Remove content'}</button></div>` : `<small class="muted">${esc(r.status)}${r.resolution ? ` · ${esc(r.resolution)}` : ''}</small>`}</li>`).join('')}</ul>` : '<div class="empty">No reports.</div>'}`;
  ctx.main.querySelectorAll<HTMLButtonElement>('[data-resolve]').forEach(b => b.addEventListener('click', () => void guard(ctx, async () => {
    const resolution = prompt('Resolution note (optional)') ?? '';
    await post(`/api/admin/reports/${enc(b.dataset.resolve!)}/resolve`, {action: b.dataset.action, resolution}); await adminPage(ctx);
  })));
}

// ── Studio: account projects ──────────────────────────────────────────────
export interface ProjectDetail { project: {id: string; title: string}; role: string; owner: boolean; draft: {spec: StoredSpec; revision: number} | null; application: {slug: string; status: string; visibility: string; latestVersion: number; category: string; tags: string[]; remixPolicy: string; license: string} | null; remixOf: {slug: string; title: string; version: number} | null }
export const getServerProject = (id: string) => api<ProjectDetail>(`/api/projects/${enc(id)}`);
export const createServerProject = (spec: unknown) => post<{project: {id: string}; revision: number}>('/api/projects', {spec});
export const saveServerDraft = (id: string, spec: unknown, revision: number) => post<{revision: number}>(`/api/projects/${enc(id)}/draft`, {spec, revision});
export const publishServerProject = (id: string, options: unknown) => post<{application: {slug: string; latestVersion: number}; version: {number: number; publicationId: string}}>(`/api/projects/${enc(id)}/publish`, options);
export const appVersion = (slug: string, n: number) => api<AppView>(`/api/apps/${enc(slug)}/versions/${n}`);
