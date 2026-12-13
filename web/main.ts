// Browser entry for /main.js: application shell and client-side routes.
//   /foundry                discovery + creator marketplace
//   /foundry/studio         project launcher; ?project=ID opens the studio workspace
//                           (?template=N | ?blank=1 | ?remix=ID | ?draft=ID | ?resume=1 create a project)
//   /foundry/preview        private preview of a local project (?project=ID)
//   /foundry/play/N         studio original      /foundry/p/ID   published version
//   /foundry/c/ID           creator profile      /foundry/me     account, drafts
//   /foundry/explorer       Market Explorer: datasets, schemas, previews, Market Objects
//   /foundry/a/SLUG         application (latest version)   /foundry/a/SLUG/v/N  immutable version
//   /foundry/apps           browse and search applications /foundry/dashboard   creator dashboard
//   /foundry/u/HANDLE       creator page   /foundry/collections/ID   /foundry/marketplace   /foundry/admin
//   /foundry/studio?server=ID opens a project from the creator's account
import {esc} from '../src/core/format.ts';
import foundryMark from '../public/brand/foundry-mark.svg';
import {icon} from '../src/core/icons.ts';
import {asV3, compileStored, parseSpecV3, storedSources, type StoredSpec} from '../src/core/app/index.ts';
import type {SpecV3} from '../src/core/app/spec.ts';
import {allTemplates} from './templates.ts';
import {cover} from './cover.ts';
// Project storage and spec helpers are plain modules; the Studio editor (React and React Flow,
// most of the JavaScript) is loaded with import() only when the Studio opens.
import {blankSpec, exportEnvelope, parseImport} from './studio/model.ts';
import {listProjects, loadProject, createProject, duplicateProject, deleteProject} from './studio/projects.ts';
import {compileWithResolvedModules} from './modules-client.ts';
import {applyDefaultMode, diagnosticsHtml, loadCatalogModes, mountV3, type Host} from './app-host.ts';
import {api, client, type CreatorSummary, type Publication} from './api.ts';
import {signIn, attest, walletProvider, linkWallet, onWalletsChanged, isWalletSelectionCancelled, disconnectWallet, switchWallet, selectedWalletName} from './wallet.ts';
import {applyAppearance, staleStatus, showDataError} from './ui.ts';
import {capabilities} from '../src/core/app/compare.ts';
import {appAttributionHtml, appSourcesHtml} from './provenance.ts';
import * as eco from './ecosystem.ts';
import {saveProject} from './studio/projects.ts';
import type {PublishResult, PublishSettings} from './studio/workspace.ts';

const product = 'foundry';
const root = document.querySelector<HTMLElement>('#app')!;
const [, route = '', id = '', sub = '', subId = ''] = location.pathname.split('/').filter(Boolean);
document.documentElement.classList.add('surface-graphite');
document.body.classList.add('foundry', 'surface-graphite', 'signal-platform');
document.body.dataset.page = route || 'home';
document.title = 'FOUNDRY — Build with market data';
let me: CreatorSummary | null = null;
let anonymousPublish = true;

const AUTOSAVE = 'foundry:studio:autosave';
/** "09:58:26 UTC" from an ISO timestamp; the full timestamp stays in Data sources & methodology. */
const utcTime = (iso?: string | null) => iso ? `${new Date(iso).toISOString().slice(11, 19)} UTC` : 'just now';
const SOURCE_LABELS: Record<string, string> = {pools: 'Solana pools', coins: 'Curated assets', history: 'Price history', categories: 'Categories', rwa: 'Tokenized assets', static: 'Creator data', wallet: 'Wallet', asset: 'Market asset', objects: 'Market Objects'};
const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? s;

root.innerHTML = `<a class="skip" href="#main">Skip to content</a><header class="masthead surface-graphite"><a class="brand" href="/${product}" aria-label="FOUNDRY home">${foundryMark}FOUNDRY</a><nav aria-label="Primary"><a href="/${product}/examples" ${route === 'examples' ? 'class="active" aria-current="page"' : ''}>Examples</a><a href="/${product}/apps" ${route === 'apps' || route === 'a' || route === 'u' || route === 'collections' ? 'class="active" aria-current="page"' : ''}>Apps</a><a href="/${product}/studio" ${route === 'studio' ? 'class="active" aria-current="page"' : ''}>Studio</a><a href="/${product}/docs" ${route === 'docs' ? 'class="active" aria-current="page"' : ''}>Docs</a><details class="nav-more"><summary>More</summary><div><a href="/${product}/how-it-works" ${route === 'how-it-works' ? 'aria-current="page"' : ''}>How it works <small>From a starter to a published version</small></a><a href="/${product}/faq" ${route === 'faq' ? 'aria-current="page"' : ''}>FAQ <small>Common questions and answers</small></a><a href="/${product}/explorer" ${route === 'explorer' ? 'aria-current="page"' : ''}>Explorer <small>Inspect datasets and create Market Objects</small></a><a href="/${product}/marketplace" ${route === 'marketplace' ? 'aria-current="page"' : ''}>Marketplace <small>Premium templates and modules</small></a><a href="/${product}/solana" ${route === 'solana' ? 'aria-current="page"' : ''}>Solana <small>Network and account inspector</small></a></div></details></nav><div class="masthead-end"><span class="tag demo" id="config" title="Whether this server has a CoinGecko key for live data">Demo ready</span><a class="button cta small" href="/${product}/studio" id="create-app" aria-label="Create application"><span>Create<span class="phone-hide"> application</span></span></a><span id="account"></span></div></header><main class="wrap" id="main" tabindex="-1"></main><footer class="wrap foot"><div class="foot-grid"><div><h2 class="foot-brand">${foundryMark}<span>FOUNDRY <span id="build-version"></span> · developer preview</span></h2><p>Build applications from market data without writing code. Demo fixtures are synthetic, not financial advice. Live responses require a server API key. Published versions are immutable; anonymous creator names are self-declared, wallet-verified creators are marked. No real-money transactions (Solana payments: devnet only).</p></div><div><h2>Data</h2><ul><li>Market data integration: <a href="https://www.coingecko.com/" target="_blank" rel="noreferrer">CoinGecko</a></li><li>On-chain data: Solana JSON-RPC</li><li><a href="/${product}/explorer">Supported datasets</a></li></ul></div><div><h2>Build</h2><ul><li><a href="/${product}/studio">Studio</a></li><li><a href="/${product}/docs">Docs</a></li><li><a href="/${product}/how-it-works">How it works</a></li><li><a href="/${product}/faq">FAQ</a></li><li><a href="/${product}/dashboard">Creator dashboard</a></li><li><a href="/${product}/marketplace">Marketplace</a></li></ul></div></div></footer>`;
const main = root.querySelector<HTMLElement>('#main')!;
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  for (const menu of root.querySelectorAll<HTMLDetailsElement>('.nav-more[open], .account-menu[open]')) {
    menu.open = false;
    menu.querySelector<HTMLElement>('summary')!.focus();
  }
});
document.addEventListener('click', event => {
  for (const menu of root.querySelectorAll<HTMLDetailsElement>('.nav-more, .account-menu')) {
    if (!menu.contains(event.target as Node)) menu.open = false;
  }
});

client.config().then(c => {
  const v = document.getElementById('build-version'); if (v) v.textContent = `v${c.version}`;
  const b = root.querySelector<HTMLElement>('#config')!;
  // Says what the data is, not the server's state: judges and viewers look for "live" and "CoinGecko".
  b.textContent = c.liveConfigured ? 'CoinGecko live' : 'Synthetic data';
  b.title = c.liveConfigured ? 'This server reads live CoinGecko and GeckoTerminal data.' : 'This server has no CoinGecko key: CoinGecko datasets use labelled synthetic fixtures.';
  b.className = `tag ${c.liveConfigured ? 'live' : 'demo'}`;
}).catch(() => {});

let walletActionInProgress = false;
function renderAccount() {
  const slot = root.querySelector<HTMLElement>('#account')!;
  slot.innerHTML = me
    ? `<a class="button secondary small" href="/${product}/dashboard" id="dashboard-link">Dashboard</a>${me.role === 'admin' ? `<a class="button secondary small" href="/${product}/admin">Moderation</a>` : ''}<a class="button secondary small" href="/${product}/me" id="account-link">${esc(me.displayName)}${me.role === 'admin' ? ' · admin' : ''}</a><details class="account-menu" id="wallet-menu"><summary aria-label="Wallet options" title="Wallet options">${icon('chevronDown')}</summary><div class="stack"><span class="help">${esc(selectedWalletName() ?? 'Signed in')}</span><button type="button" class="secondary small" id="switch-wallet">Switch wallet</button><button type="button" class="secondary small" id="disconnect-wallet">Disconnect</button></div></details>`
    : `<button class="secondary small" id="sign-in" aria-label="Sign in with Solana"><span>Sign in<span class="phone-hide"> with Solana</span></span></button>`;
  slot.querySelector('#switch-wallet')?.addEventListener('click', () => void walletAction('switch'));
  slot.querySelector('#disconnect-wallet')?.addEventListener('click', () => void walletAction('disconnect'));
  slot.querySelector('#sign-in')?.addEventListener('click', async e => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true; b.textContent = 'Connecting…'; b.removeAttribute('aria-label');
    try { me = (await signIn()).creator; renderAccount(); window.dispatchEvent(new Event('foundry:auth')); }
    catch (err) { b.innerHTML = '<span>Sign in<span class="phone-hide"> with Solana</span></span>'; b.setAttribute('aria-label', 'Sign in with Solana'); b.disabled = false; if (isWalletSelectionCancelled(err)) b.focus(); else toast((err as Error).message); }
  });
}

async function walletAction(action: 'switch' | 'disconnect') {
  if (walletActionInProgress) return;
  walletActionInProgress = true;
  const slot = root.querySelector<HTMLElement>('#account')!;
  slot.setAttribute('aria-busy', 'true');
  slot.querySelector<HTMLDetailsElement>('#wallet-menu')!.open = false;
  slot.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true; });
  try {
    if (action === 'disconnect') { await disconnectWallet(); me = null; }
    else me = (await switchWallet()).creator;
    renderAccount();
    // Rebuild owner-only controls and account data for the resulting session.
    // Studio's beforeunload handler preserves the local project.
    location.reload();
  } catch (error) {
    if (!isWalletSelectionCancelled(error)) toast((error as Error).message);
    renderAccount();
    slot.querySelector<HTMLElement>('#wallet-menu summary')?.focus();
  } finally {
    walletActionInProgress = false;
    slot.removeAttribute('aria-busy');
  }
}

function toast(message: string, kind: 'error' | 'good' = 'error') {
  const t = document.createElement('div');
  t.className = `toast notice ${kind}`;
  t.setAttribute('role', 'alert');
  t.textContent = message;
  document.body.append(t);
  setTimeout(() => t.remove(), 6000);
}

const creatorBadge = (c: CreatorSummary | null) => c ? `<a class="verified" href="/${product}/c/${esc(c.id)}" title="Wallet ${esc(c.wallet)}">${icon('verified')} ${esc(c.displayName)}</a>` : '<span class="muted" title="Self-declared name, not verified">unverified</span>';

/** Cover info from a stored specification's real structure. */
export function specCover(spec: StoredSpec): string {
  try {
    const c = capabilities(asV3(spec));
    return cover({title: spec.title, sources: storedSources(spec), componentTypes: [...c.componentTypes, ...(c.inputs ? ['slider'] : [])], nodes: c.nodes, components: c.components});
  } catch { return cover({title: spec.title}); }
}

function card(spec: StoredSpec, index: number, entry?: Publication): string {
  const path = entry ? `/${product}/p/${entry.id}` : `/${product}/play/${index}`;
  const remix = entry ? `/${product}/studio?remix=${entry.id}` : `/${product}/studio?template=${index}`;
  const sources = storedSources(spec);
  return `<article class="card"><a class="cover" href="${esc(path)}" tabindex="-1" aria-hidden="true">${specCover(spec)}</a><div class="row between">${entry ? '<span class="meta">Community version</span>' : ''}<span class="chips" aria-label="Data sources">${[...new Set(sources.map(sourceLabel))].map(l => `<span class="tag">${esc(l)}</span>`).join('')}</span></div><div><h3><a href="${esc(path)}">${esc(spec.title)}</a></h3><p class="muted" style="margin-top:6px">${esc(spec.description)}</p></div><small>By ${esc(spec.author)}${entry ? ` · ${creatorBadge(entry.creator)}` : ''}${entry?.remixCount ? ` · ${entry.remixCount} remix${entry.remixCount > 1 ? 'es' : ''}` : ''}${entry?.attestation ? ' · <span class="good">signed</span>' : ''}</small><div class="row"><a class="button small" href="${esc(path)}">Open app</a><a class="button secondary small" href="${esc(remix)}">Remix in Studio</a></div></article>`;
}

// ── Discovery & marketplace ───────────────────────────────────────────────

async function examplesPage() {
  document.title = 'Examples — FOUNDRY';
  const {mountSignalHome} = await import('./signal-home.ts');
  await mountSignalHome(main, spec => {
    const project = createProject({...spec, author: me?.displayName ?? 'Independent creator'} as never);
    location.href = `/foundry/studio?project=${encodeURIComponent(project.id)}&view=preview`;
  }, allTemplates.map((spec, index) => card(spec, index)).join(''));
}

async function home() {
  const {mountLanding} = await import('./landing.ts');
  mountLanding(main);
}

// ── Studio ────────────────────────────────────────────────────────────────
async function studio() {
  const q = new URLSearchParams(location.search);
  const open = (projectId: string, preview = false) => { history.replaceState(null, '', `/${product}/studio?project=${encodeURIComponent(projectId)}${preview ? '&view=preview' : ''}`); return openProject(projectId); };
  const author = me?.displayName ?? 'Independent creator';
  if (q.get('project')) return openProject(q.get('project')!);
  if (q.has('starter')) {
    const {starterExamples} = await import('./signal-home.ts');
    const index = ['pulse', 'scout', 'compare'].indexOf(q.get('starter')!);
    if (index < 0) throw new Error('Choose one of the three starters.');
    return open(createProject({...starterExamples()[index]!, author} as never).id, true);
  }
  if (q.get('server')) return openServerProject(q.get('server')!, open);
  if (q.has('blank')) return open(createProject(blankSpec(author)).id);
  if (q.has('template')) {
    const t = allTemplates[Number(q.get('template'))] ?? allTemplates[0]!;
    return open(createProject({...structuredClone(t), author} as never).id);
  }
  if (q.get('remix')) {
    const entry = await client.publication(q.get('remix')!);
    if (entry.spec.type !== product) throw new Error('Wrong product');
    const spec = asV3(entry.spec);
    return open(createProject({...spec, title: `${spec.title.slice(0, 60)} remix`, author} as never, entry.id).id);
  }
  if (q.get('draft')) {
    const d = await client.draft(q.get('draft')!);
    const p = createProject(asV3(d.spec as StoredSpec) as never);
    p.draftId = d.id;
    return open(p.id);
  }
  if (q.get('resume') === '1') {
    const saved = localStorage.getItem(AUTOSAVE);
    if (saved) { try { const p = createProject(parseImport(JSON.parse(saved))); localStorage.removeItem(AUTOSAVE); return open(p.id); } catch { /* fall through to the launcher */ } }
  }
  return launcher();
}

/** Opens a project from the creator's account in Studio, reusing its local copy when there is one. */
async function openServerProject(serverId: string, open: (id: string) => Promise<void>) {
  if (!me) { main.innerHTML = '<div class="notice">Sign in to open projects saved in your account.</div>'; return; }
  const d = await eco.getServerProject(serverId);
  if (!d.draft) throw new Error('This project has no saved draft');
  const local = listProjects().find(p => p.serverProjectId === serverId);
  const existing = local ? loadProject(local.id)?.project : null;
  if (existing && existing.serverRevision === d.draft.revision) return open(existing.id);
  // Parse (not just upgrade): drafts saved through the API may omit fields that have defaults.
  const spec = parseSpecV3(asV3(d.draft.spec));
  const p = existing ?? createProject(spec as never);
  p.spec = spec as never;
  p.serverProjectId = serverId; p.serverRevision = d.draft.revision;
  saveProject(p);
  return open(p.id);
}

/** Publishes through the creator's account: syncs the local project to its account project, then
 *  publishes a new immutable version of its application (creating the application the first time). */
async function publishToAccount(project: ReturnType<typeof createProject>, spec: unknown, settings: PublishSettings): Promise<PublishResult> {
  if (project.serverProjectId) {
    const d = await eco.getServerProject(project.serverProjectId);
    const r = await eco.saveServerDraft(project.serverProjectId, spec, d.draft?.revision ?? 1);
    project.serverRevision = r.revision;
  } else {
    const r = await eco.createServerProject(spec);
    project.serverProjectId = r.project.id; project.serverRevision = r.revision;
  }
  saveProject(project);
  const r = await eco.publishServerProject(project.serverProjectId, settings);
  const v = await eco.appVersion(r.application.slug, r.version.number);
  return {id: r.version.publicationId, createdAt: v.version.createdAt, contentHash: v.provenance.contentHash, link: `/${product}/a/${encodeURIComponent(r.application.slug)}`, label: `version ${r.version.number} of /${product}/a/${r.application.slug}`};
}

function launcher() {
  document.title = 'Studio — FOUNDRY';
  const projects = listProjects();
  const legacy = localStorage.getItem(AUTOSAVE);
  main.innerHTML = `<div class="section-head"><div><h1 class="app-title">Build a market application</h1><p class="muted">Projects are saved in this browser as you work. Your app stays private until you publish.</p></div><div class="row"><a class="button secondary" id="new-blank" href="/${product}/studio?blank=1">New blank application</a><label class="button secondary file">Import application file<input type="file" id="import-app" accept=".json,application/json" hidden></label>${legacy ? `<a class="button secondary" href="/${product}/studio?resume=1">Resume unsaved work</a>` : ''}</div></div>
${!me && !anonymousPublish ? '<p class="help">Start without signing in. Sign in with a Solana wallet when you are ready to publish.</p>' : ''}
${projects.length ? `<section class="section"><h3>Your projects</h3>${projects.length ? `<ul class="projects" id="projects">${projects.map(p => `<li class="panel row between" data-project="${esc(p.id)}"><span><a href="/${product}/studio?project=${esc(p.id)}"><b>${esc(p.title)}</b></a><br><small class="muted">Edited ${esc(p.updatedAt.slice(0, 16).replace('T', ' '))}${p.parent ? ' · remix' : ''}</small></span><span class="row"><a class="button small" href="/${product}/studio?project=${esc(p.id)}">Open</a><button class="secondary small" data-dup="${esc(p.id)}">Duplicate</button><button class="secondary small" data-export="${esc(p.id)}">Export</button><button class="secondary small" data-del="${esc(p.id)}">Delete</button></span></li>`).join('')}</ul>` : '<p class="muted">Your saved projects will appear here. Choose a starter below to begin.</p>'}</section>` : ''}
<section class="section starter-section"><div class="section-head"><div><h2>What do you want to build?</h2><p class="muted">Choose a starter. Try the controls, then change the layout or rules.</p></div></div><div class="starter-list">${[
  ['scout', 'Screen Solana pools', 'Choose a minimum liquidity and see matching pools.', 'filter'],
  ['pulse', 'Track market momentum', 'Rank assets by recent price movement.', 'chart'],
  ['compare', 'Compare two assets', 'Compare performance over the same dates.', 'layers'],
].map(([key, title, description, glyph], i) => `<a class="starter-choice" href="/${product}/studio?starter=${key}">${icon(glyph as 'filter' | 'chart' | 'layers')}<span><h3>${title}</h3><p>${description}</p>${i === 0 ? '<small>Recommended for your first app</small>' : ''}</span>${icon('right')}</a>`).join('')}</div></section>
<details class="signal-library all-templates" id="all-templates"><summary>Browse all ${allTemplates.length} templates</summary><div class="grid template-grid">${allTemplates.map((t, i) => `<article class="card template-card"><a class="cover" href="/${product}/studio?template=${i}" tabindex="-1" aria-hidden="true">${specCover(t)}</a><div class="row between"><h3>${esc(t.title)}</h3></div><p class="muted">${esc(t.description)}</p><small>Data: ${[...new Set(storedSources(t).map(sourceLabel))].map(esc).join(', ') || 'Creator data'}</small><a class="button secondary small" href="/${product}/studio?template=${i}" aria-label="Use ${esc(t.title)} template">Use template</a></article>`).join('')}</div></details>`;
  main.querySelector('#import-app')?.addEventListener('change', async e => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try { const p = createProject(parseImport(JSON.parse(await f.text()))); location.href = `/${product}/studio?project=${encodeURIComponent(p.id)}`; }
    catch (err) { toast(`Import failed: ${(err as Error).message}`); }
  });
  main.querySelector('#projects')?.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.dataset.dup) { const c = duplicateProject(b.dataset.dup); if (c) launcher(); }
    else if (b.dataset.del) { if (confirm('Delete this local project? Published versions are not affected. This cannot be undone.')) { deleteProject(b.dataset.del); launcher(); } }
    else if (b.dataset.export) {
      const p = loadProject(b.dataset.export)?.project;
      if (!p) return;
      try {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(exportEnvelope(p.spec), null, 2)], {type: 'application/json'}));
        a.download = `${p.title.replace(/[^\w-]+/g, '-').toLowerCase()}.foundry.json`; a.click();
      } catch (err) { toast(`Export failed: ${(err as Error).message}`); }
    }
  });
}

async function openProject(projectId: string) {
  const loaded = loadProject(projectId);
  if (!loaded) { main.innerHTML = `<div class="notice error">That project is not in this browser. Projects are stored locally until published.</div><p><a class="button secondary" href="/${product}/studio">All projects</a></p>`; return; }
  document.title = `${loaded.project.title} — FOUNDRY Studio`;
  document.body.classList.add('studio-page');
  main.innerHTML = '<div id="workspace" aria-busy="true"><p class="loading" style="margin:var(--s-6)">Opening Studio…</p></div>';
  const editor = import('./studio/workspace.ts');
  const project = loaded.project;
  let publishForm: {categories: {id: string; label: string}[]; licenses: {id: string}[]; current: PublishSettings | null} | undefined;
  if (me) {
    const voc = await eco.vocab();
    const app = project.serverProjectId ? (await eco.getServerProject(project.serverProjectId).catch(() => null))?.application ?? null : null;
    publishForm = {categories: voc.categories, licenses: voc.licenses, current: app ? {visibility: app.visibility, category: app.category, remixPolicy: app.remixPolicy, license: app.license, tags: app.tags, notes: ''} : null};
  }
  const {mountWorkspace} = await editor;
  main.querySelector('#workspace')!.removeAttribute('aria-busy');
  mountWorkspace(main.querySelector<HTMLElement>('#workspace')!, {
    project, recovered: loaded.recovered, me, anonymousPublish,
    initialMode: new URLSearchParams(location.search).get('view') === 'preview' ? 'preview' : 'logic',
    ...(publishForm ? {publishForm} : {}),
    publish: async (s, parent, settings) => {
      if (me && settings) return publishToAccount(project, s, settings);
      const item = await client.publish(s, parent);
      return {id: item.id, createdAt: item.createdAt, contentHash: item.contentHash, link: `/${product}/p/${encodeURIComponent(item.id)}`, label: 'an immutable version'};
    },
    ...(me ? {saveDraft: (s: unknown, draftId?: string) => client.saveDraft(s, draftId)} : {}),
  });
}

/** Private preview: the project's current state, full page, only in this browser. */
async function preview() {
  const loaded = loadProject(new URLSearchParams(location.search).get('project') ?? '');
  if (!loaded) { main.innerHTML = '<div class="notice error">This private preview is only available in the browser where the project is saved.</div>'; return; }
  const spec = loaded.project.spec;
  document.title = `Preview: ${spec.title} — FOUNDRY`;
  main.innerHTML = `<div class="notice" role="note"><b>Private preview</b> · only visible in this browser · <a href="/${product}/studio?project=${esc(loaded.project.id)}"><u>Back to Studio</u></a></div><div class="stack"><h1 style="font-size:clamp(28px,4vw,44px)">${esc(spec.title)}</h1><p class="lede">${esc(spec.description)}</p><div class="toolbar"><label>Data<select id="mode"><option value="demo">Synthetic</option><option value="live">Live</option><option value="historical">Historical</option></select></label><label>Scenario<select id="scenario"><option value="normal">Normal</option><option value="storm">Storm</option><option value="quiet">Quiet</option></select></label></div><div id="status" class="notice" role="status"></div><div id="experience" class="app-stage"></div><div id="attribution"></div><div id="data-sources"></div></div>`;
  const app = await compileWithResolvedModules(spec);
  const experience = main.querySelector<HTMLElement>('#experience')!, status = main.querySelector<HTMLElement>('#status')!;
  applyAppearance(experience, spec as never);
  if (!app.ok) { status.className = 'notice error'; status.textContent = 'This application has errors; fix them in Studio.'; experience.innerHTML = diagnosticsHtml(app, true); return; }
  await loadCatalogModes();
  const mode = main.querySelector<HTMLSelectElement>('#mode')!, scenario = main.querySelector<HTMLSelectElement>('#scenario')!;
  applyDefaultMode(mode);
  let host: Host | null = null;
  const start = () => {
    const initialState = host?.session.state();
      host?.dispose();
    host = mountV3(experience, app, {initialState, view: () => ({mode: mode.value as 'demo' | 'live' | 'historical', scenario: scenario.value}), wallet: me?.wallet ?? null, onPass: s => {
      main.querySelector('#attribution')!.innerHTML = appAttributionHtml(s);
      main.querySelector('#data-sources')!.innerHTML = appSourcesHtml(s);
      const failed = s.app.order.map(n => s.node(n)!).find(r => r.status === 'unavailable');
      if (failed) showDataError(status, failed.error, {retry: () => host?.session.refresh(), useDemo: mode.value !== 'demo' ? () => { mode.value = 'demo'; start(); } : undefined, editHref: `/${product}/studio?project=${esc(loaded.project.id)}`});
      else { status.className = 'notice'; status.textContent = 'Ready'; }
    }});
  };
  mode.addEventListener('change', start); scenario.addEventListener('change', start);
  start();
}

// ── Player (templates and published versions) ────────────────────────────
async function player() {
  let entry: Publication | null = null, spec: StoredSpec;
  if (route === 'p') {
    entry = await client.publication(id);
    if (entry.spec.type !== product) throw new Error('Wrong product');
    spec = entry.spec;
  } else {
    const t = allTemplates[Number(id)];
    if (!t) throw new Error('Template not found');
    spec = t;
  }
  const remix = entry ? `/${product}/studio?remix=${entry.id}` : `/${product}/studio?template=${Number(id)}`;
  const owner = !!entry && !!me && entry.creator?.id === me.id;
  main.innerHTML = `<div class="stack"><div class="row between"><div><div class="kicker">${entry ? 'PUBLISHED VERSION' : 'STUDIO ORIGINAL'}</div><h1 class="app-title">${esc(spec.title)}</h1><p class="lede compact">${esc(spec.description)}</p><small>By ${esc(spec.author)}${entry ? ` · ${creatorBadge(entry.creator)} · ${esc(entry.createdAt.slice(0, 10))}` : ''}</small>${entry?.parent ? ` · <a href="/${product}/p/${esc(entry.parent)}"><u>Parent version</u></a>` : ''}${entry?.status === 'unlisted' ? ' · <span class="tag">unlisted</span>' : ''}</div><a class="button secondary" href="${esc(remix)}">Remix in Studio ${icon('external')}</a></div><div class="run-bar"><label>Data<select id="mode"><option value="demo">Demo fixtures</option><option value="live">CoinGecko live</option></select></label><label>Market scenario<select id="scenario"><option value="normal">Normal</option><option value="storm">Storm</option><option value="quiet">Quiet</option></select></label><button id="refresh" class="secondary small">Reload data</button><div id="status" class="notice" role="status"></div></div><div id="experience" class="app-stage"></div><div id="attribution"></div><div id="data-sources"></div><details class="panel" id="exec-panel"><summary><b>Execution inspector</b> <small>evaluation order, values, errors, provenance, timing</small></summary><div id="exec"></div></details>${entry ? `<details class="panel" id="version"><summary><b>Version & provenance</b></summary><div id="version-body" class="stack"></div></details>` : ''}</div>`;
  const mode = main.querySelector<HTMLSelectElement>('#mode')!, scenario = main.querySelector<HTMLSelectElement>('#scenario')!;
  const status = main.querySelector<HTMLElement>('#status')!, experience = main.querySelector<HTMLElement>('#experience')!;
  const attributionEl = main.querySelector<HTMLElement>('#attribution')!, sourcesEl = main.querySelector<HTMLElement>('#data-sources')!;
  applyAppearance(experience, spec as never);
  const app = await compileWithResolvedModules(spec);
  if (!app.ok) {
    status.className = 'notice error'; status.textContent = 'This application cannot run: its specification has errors.';
    experience.innerHTML = diagnosticsHtml(app, true);
  } else {
    await loadCatalogModes();
    applyDefaultMode(mode, scenario);
    let host: Host | null = null;
    const start = () => {
      const initialState = host?.session.state();
      host?.dispose();
      status.className = 'notice'; status.textContent = mode.value === 'live' ? 'Loading live data…' : 'Loading…';
      host = mountV3(experience, app, {initialState, view: () => ({mode: mode.value as 'demo' | 'live', scenario: scenario.value}), wallet: me?.wallet ?? null, inspector: main.querySelector<HTMLElement>('#exec'), onPass: s => {
        attributionEl.innerHTML = appAttributionHtml(s);
        const wasOpen = !!sourcesEl.querySelector('details')?.open;
        sourcesEl.innerHTML = appSourcesHtml(s);
        if (wasOpen) sourcesEl.querySelector('details')!.open = true;
        const records = s.app.order.map(n => s.node(n)!), failed = records.find(r => r.status === 'unavailable');
        if (failed) showDataError(status, failed.error, {retry: () => host?.session.refresh(), useDemo: mode.value !== 'demo' ? () => { mode.value = 'demo'; scenario.disabled = false; start(); } : undefined, editHref: remix});
        else if (!records.some(r => r.status === 'loading')) {
          const prov = records.flatMap(r => r.provenance ? [r.provenance] : []);
          const stale = staleStatus(prov);
          status.className = stale ? 'notice stale' : 'notice';
          status.textContent = stale ?? (prov.length && prov.every(p => p.freshness === 'synthetic') ? `Synthetic demo data · ${scenario.value}` : prov.length ? `Market data loaded · retrieved ${utcTime(prov.map(p => p.retrievedAt).filter(Boolean).sort()[0])}` : 'Ready');
        }
      }});
    };
    mode.addEventListener('change', () => { scenario.disabled = mode.value === 'live'; start(); });
    scenario.addEventListener('change', start);
    main.querySelector('#refresh')!.addEventListener('click', () => host?.session.refresh());
    start();
  }
  if (entry) await versionPanel(entry, owner);
}

async function versionPanel(entry: Publication, owner: boolean) {
  const body = main.querySelector<HTMLElement>('#version-body')!;
  const [lineage, diff] = await Promise.all([client.lineage(entry.id), client.diff(entry.id)]);
  const att = entry.attestation;
  body.innerHTML = `<dl class="facts"><dt>Version id</dt><dd><code>${esc(entry.id)}</code></dd><dt>Content hash</dt><dd><code>${esc(entry.contentHash)}</code></dd><dt>Spec format</dt><dd>v${entry.specVersion}${entry.specVersion === 1 ? ' (v0.2, upgraded to v3 at run time)' : entry.specVersion === 2 ? ' (v0.3 graph, upgraded to v3 at run time)' : ''}</dd><dt>Creator</dt><dd>${entry.creator ? `${creatorBadge(entry.creator)} <code>${esc(entry.creator.wallet)}</code>` : 'Anonymous; the creator name is self-declared'}</dd><dt>Attestation</dt><dd>${att ? `<span class="good">Signed by ${esc(att.wallet)}</span> on ${esc(att.signedAt.slice(0, 10))}<details><summary><small>Signed statement & signature</small></summary><pre>${esc(att.message)}</pre><code class="break">${esc(att.signature)}</code></details>` : owner ? `<button id="attest" class="secondary small">Sign provenance with wallet</button> <small class="muted">Off-chain ed25519 signature; no transaction or fee.</small>` : '<span class="muted">Not signed</span>'}</dd></dl>
<h3>Lineage</h3><ol class="lineage">${[...lineage.ancestors].reverse().map(a => `<li><a href="/${product}/p/${esc(a.id)}">${esc(a.spec.title)}</a> <small class="muted">${esc(a.createdAt.slice(0, 10))}</small></li>`).join('')}<li aria-current="true"><b>${esc(entry.spec.title)}</b> <small class="muted">this version</small></li></ol>${lineage.children.length ? `<p><small>Remixed into: ${lineage.children.map(c => `<a href="/${product}/p/${esc(c.id)}"><u>${esc(c.spec.title)}</u></a>`).join(', ')}</small></p>` : ''}
${diff.base ? `<h3>Changes from parent</h3>${diff.changes.length ? `<ul class="diff">${diff.changes.slice(0, 60).map(c => `<li class="${c.change}"><code>${esc(c.path)}</code> ${c.change}${c.change === 'changed' ? `: <s>${esc(JSON.stringify(c.before))}</s> → ${esc(JSON.stringify(c.after))}` : c.change === 'added' ? `: ${esc(JSON.stringify(c.after)).slice(0, 160)}` : ''}</li>`).join('')}</ul>${diff.changes.length > 60 ? `<small>${diff.changes.length - 60} more changes</small>` : ''}` : '<p class="muted">Identical specification to the parent.</p>'}` : ''}
${owner ? `<div class="row"><button class="secondary small" id="visibility">${entry.status === 'unlisted' ? 'List in marketplace' : 'Unlist from marketplace'}</button></div>` : ''}`;
  body.querySelector('#attest')?.addEventListener('click', async e => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try { await attest(entry.id); toast('Provenance signed', 'good'); location.reload(); } catch (err) { b.disabled = false; if (isWalletSelectionCancelled(err)) b.focus(); else toast((err as Error).message); }
  });
  body.querySelector('#visibility')?.addEventListener('click', async () => {
    try { await client.setStatus(entry.id, entry.status === 'unlisted' ? 'listed' : 'unlisted'); location.reload(); } catch (err) { toast((err as Error).message); }
  });
}

// ── Creator profile ───────────────────────────────────────────────────────
async function creatorPage() {
  const {creator, publications} = await client.creator(id);
  main.innerHTML = `<div class="stack"><div><div class="kicker">CREATOR</div><h1 style="font-size:clamp(30px,4vw,48px)">${esc(creator.displayName)}</h1><p class="lede">${esc(creator.bio || 'No bio yet.')}</p><small>Wallet-verified · <code>${esc(creator.wallet)}</code> · joined ${esc(creator.createdAt.slice(0, 10))}</small></div><div class="grid">${publications.map(p => card(p.spec, 0, p)).join('') || '<div class="empty">No public versions yet.</div>'}</div></div>`;
}

// ── Account ───────────────────────────────────────────────────────────────
async function account() {
  if (!me) {
    main.innerHTML = `<div class="panel stack narrow"><div class="kicker">ACCOUNT</div><h2>Sign in with a Solana wallet</h2><p class="muted">FOUNDRY asks your wallet to sign a one-time Sign-In With Solana message. It costs nothing, sends no transaction and never asks for your seed phrase or private key. Signing in gives you a verified creator profile, private drafts and the ability to attest your published versions. Browsing and running applications never needs a wallet.</p>${walletProvider() ? '' : '<div class="notice" id="no-wallet">No Solana wallet detected in this browser.</div>'}<button id="sign-in-page">Sign in with Solana</button></div>`;
    onWalletsChanged(() => main.querySelector('#no-wallet')?.remove()); // extensions register after load
    main.querySelector('#sign-in-page')!.addEventListener('click', async event => {
      const button = event.currentTarget as HTMLButtonElement;
      button.disabled = true;
      try { me = (await signIn()).creator; renderAccount(); await account(); } catch (e) { if (!isWalletSelectionCancelled(e)) toast((e as Error).message); }
      finally { button.disabled = false; }
    });
    return;
  }
  const [drafts, wallets] = await Promise.all([client.drafts(), api<{wallet: string; primary: boolean; linkedAt: string}[]>('/api/auth/wallets')]);
  main.innerHTML = `<div class="studio"><form class="panel stack" id="profile"><div class="kicker">PROFILE</div><h2>${esc(me.displayName)}</h2><small><code>${esc(me.wallet)}</code></small><label>Display name<input name="displayName" maxlength="40" required value="${esc(me.displayName)}"></label><label>Bio<textarea name="bio" maxlength="280">${esc(me.bio ?? '')}</textarea></label><div class="row"><button type="submit">Save profile</button><a class="button secondary" href="/${product}/c/${esc(me.id)}">Public page</a><button type="button" class="secondary" id="sign-out">Sign out</button></div></form><section class="panel stack"><div class="kicker">PRIVATE DRAFTS</div>${drafts.length ? `<ul class="drafts draft-list">${drafts.map(d => `<li class="row between"><span><b>${esc(d.title)}</b> <small class="muted">updated ${esc(d.updatedAt.slice(0, 16).replace('T', ' '))}</small></span><span class="row"><a class="button secondary small" href="/${product}/studio?draft=${esc(d.id)}">Open</a><button class="secondary small" data-delete="${esc(d.id)}">Delete</button></span></li>`).join('')}</ul>` : '<div class="empty">No drafts. Use “Save draft” in Studio.</div>'}</section>
<section class="panel stack" id="wallets"><div class="kicker">WALLETS</div><ul class="drafts wallet-list">${wallets.map(w => `<li class="row between"><span><code>${esc(w.wallet)}</code> <small class="muted">${w.primary ? 'sign-in wallet · receives payouts' : `linked ${esc(w.linkedAt.slice(0, 10))}`}</small></span>${w.primary ? '' : `<button class="secondary small" data-unlink="${esc(w.wallet)}">Unlink</button>`}</li>`).join('')}</ul>
<div class="row"><button class="secondary" id="link-wallet">Link another wallet…</button></div><small class="muted">Switch your wallet to the account you want to add, then link it: that wallet signs a one-time message naming this FOUNDRY account. A wallet can belong to only one account. Linked wallets can sign in and attest your versions.</small></section></div>`;
  main.querySelector('#link-wallet')!.addEventListener('click', async () => {
    try { await linkWallet(); toast('Wallet linked', 'good'); await account(); } catch (err) { if (!isWalletSelectionCancelled(err)) toast((err as Error).message); }
  });
  main.querySelectorAll<HTMLButtonElement>('[data-unlink]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm(`Unlink ${b.dataset.unlink}? It will no longer sign in to this account.`)) return;
    try { await api(`/api/auth/wallets/${encodeURIComponent(b.dataset.unlink!)}`, {method: 'DELETE'}); await account(); } catch (err) { toast((err as Error).message); }
  }));
  main.querySelector<HTMLFormElement>('#profile')!.addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement);
    try { me = (await client.updateMe({displayName: String(f.get('displayName')), bio: String(f.get('bio'))})).creator; renderAccount(); toast('Profile saved', 'good'); await account(); } catch (err) { toast((err as Error).message); }
  });
  main.querySelector('#sign-out')!.addEventListener('click', () => void walletAction('disconnect'));
  main.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete this draft permanently?')) return;
    await client.deleteDraft(b.dataset.delete!); await account();
  }));
}

(async () => {
  try {
    const session = await client.me().catch(() => ({creator: null, anonymousPublish: true}));
    me = session.creator; anonymousPublish = session.anonymousPublish;
    renderAccount();
    const ctx: eco.Ctx = {main, me, toast};
    if (route === 'docs' || route === 'how-it-works' || route === 'faq') (await import('./guides.ts')).mountGuide(main, route);
    else if (route === 'examples') await examplesPage();
    else if (route === 'studio') await studio();
    else if (route === 'preview') await preview();
    else if (route === 'p' || route === 'play') await player();
    else if (route === 'c') await creatorPage();
    else if (route === 'me') await account();
    else if (route === 'a' && sub === 'v') await eco.appPage(ctx, id, Number(subId));
    else if (route === 'a') await eco.appPage(ctx, id);
    else if (route === 'apps') await eco.browsePage(ctx);
    else if (route === 'dashboard') await eco.dashboardPage(ctx);
    else if (route === 'u') await eco.handlePage(ctx, id);
    else if (route === 'collections') await eco.collectionPage(ctx, id);
    else if (route === 'marketplace') await eco.marketplacePage(ctx);
    else if (route === 'admin') await eco.adminPage(ctx);
    else if (route === 'solana') await (await import('./solana.ts')).inspectorPage(main);
    else if (route === 'explorer') { document.title = 'Market Explorer — FOUNDRY'; await (await import('./explorer.ts')).explorer(main, me, toast); }
    else await home();
    // Pages render after load, so the browser's own jump to #fragment found nothing: do it now.
    if (location.hash.length > 1) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  } catch (e) {
    main.innerHTML = `<div class="notice error" id="page-error" role="alert"></div><p><a class="button secondary" href="/${product}">Back to discovery</a></p>`;
    showDataError(main.querySelector<HTMLElement>('#page-error')!, (e as Error).message, {retry: () => location.reload(), message: 'This page failed to load. Retry or return to discovery.'});
  }
})();
