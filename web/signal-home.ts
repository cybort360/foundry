import {esc} from '../src/core/format.ts';
import {icon} from '../src/core/icons.ts';
import {compileStored} from '../src/core/app/index.ts';
import {parseSpecV3, type SpecV3} from '../src/core/app/spec.ts';
import {allTemplates} from './templates.ts';
import {mountV3, type Host} from './app-host.ts';
import {applyAppearance, showDataError} from './ui.ts';
import {client} from './api.ts';
import {appSourcesHtml} from './provenance.ts';

/** A small, fully editable Scout application, using the ordinary compiler and runtime. */
export function signalScout(): SpecV3 {
  return parseSpecV3({type: 'foundry', version: 3, title: 'Scout', author: 'Foundry Studio', theme: 'amber', layout: {surface: 'graphite'},
    description: 'Screen Solana pools by liquidity, then rank the results by 24h volume.',
    inputs: [{id: 'minLiquidity', label: 'Minimum liquidity (USD)', kind: 'number', unit: 'USD', initial: 100000, min: 0, max: 1000000, step: 10000}],
    sources: [{id: 'pools', label: 'Solana pools', type: 'data.pools', config: {source: 'trending'}}],
    graph: [
      {id: 'filtered', label: 'Filter pools', type: 'filter_compare', inputs: {rows: 'pools', threshold: '$minLiquidity'}, config: {field: 'liquidity', op: '>='}},
      {id: 'ranked', label: 'Rank by volume', type: 'sort', inputs: {rows: 'filtered'}, config: {by: 'volume_24h', dir: 'desc'}},
      {id: 'matching', label: 'Matching pools', type: 'aggregate', inputs: {rows: 'ranked'}, config: {fn: 'count', field: 'id'}},
    ],
    ui: {type: 'grid', id: 'root', columns: 2, children: [
      {type: 'scatter', id: 'liquidityPlot', title: '24h volume vs. liquidity', rows: 'ranked', x: 'liquidity', y: 'volume_24h', label: 'name'},
      {type: 'container', id: 'poolResults', children: [
        {type: 'slider', id: 'liquiditySlider', var: 'minLiquidity'},
        {type: 'table', id: 'results', title: 'Ranked pools', rows: 'ranked', columns: ['name', 'liquidity', 'volume_24h', 'change_24h'], sortable: true, limit: 8},
        {type: 'text', id: 'matchingText', text: '{{@matching}} pools match your threshold.'},
      ]},
    ]},
  });
}

export function starterExamples(): SpecV3[] {
  const pulse = structuredClone(allTemplates[0]!);
  pulse.layout = {...pulse.layout, surface: 'graphite'};
  pulse.ui = {type: 'grid', id: 'root', columns: 2, children: [
    {type: 'bar', id: 'momentumBars', title: 'Blended momentum · 24h and 7d', rows: 'ranked', value: 'momentum', label: 'name'},
    {type: 'container', id: 'momentumResults', children: [
      {type: 'slider', id: 'momentumSlider', var: 'minMomentum'},
      {type: 'table', id: 'overview', title: 'Ranked assets', rows: 'ranked', columns: ['name', 'price', 'momentum', 'volume_24h'], limit: 8, sortable: true},
    ]},
  ]};
  const compare = structuredClone(allTemplates[2]!);
  compare.layout = {...compare.layout, surface: 'graphite'};
  compare.ui = {type: 'grid', id: 'root', columns: 2, children: [
    {type: 'line', id: 'valueChart', title: 'Starting value · shared daily observations', series: ['valueA', 'valueB', 'valueBench'], labels: 'Asset A, Asset B, Benchmark'},
    {type: 'container', id: 'comparisonInputs', children: [
      {type: 'select', id: 'aSelect', var: 'assetA'}, {type: 'select', id: 'bSelect', var: 'assetB'}, {type: 'select', id: 'daysSelect', var: 'days'},
      {type: 'metric', id: 'returnACard', title: 'Asset A return', value: 'returnA'},
    ]},
  ]};
  const specs = [parseSpecV3(pulse), signalScout(), parseSpecV3(compare)];
  for (const spec of specs) {
    if (Array.isArray(spec.ui.children)) for (const child of spec.ui.children) child.style = {...child.style, colSpan: 1};
  }
  return specs.map(spec => parseSpecV3(spec));
}

export async function mountSignalHome(main: HTMLElement, open: (spec: SpecV3) => void, cards: string): Promise<void> {
  document.body.classList.add('surface-graphite', 'signal-home-page');
  const specs = starterExamples();
  main.innerHTML = `<section class="signal-intro"><h1>Build your own<br>market tools.</h1><p>Turn market data into interactive analysis, screens and comparisons.</p></section>
    <div class="signal-tabs" role="tablist" aria-label="Example application">${specs.map((s, i) => `<button type="button" role="tab" id="example-${i}" data-example="${i}" aria-selected="${i === 1}" aria-controls="signal-stage">${esc(s.title)}</button>`).join('')}</div>
    <section class="signal-stage" id="signal-stage" role="tabpanel" aria-labelledby="example-1">
      <div class="signal-stage-head"><div><h2 id="signal-title">Scout · Solana pool screening</h2><p id="signal-description">Find pools matching your liquidity threshold.</p></div>
      <div class="signal-source"><span id="signal-provider">CoinGecko / Solana</span><span class="tag demo">Synthetic demo data</span></div>
      <button type="button" class="cta" id="signal-edit">${icon('external')} Open this in Studio</button></div>
      <div id="signal-status" class="signal-status" role="status">Loading the example…</div><div id="signal-experience" class="signal-demo"></div>
    </section>
    <ol class="signal-pipeline" aria-label="How this application works"><li>${icon('database')}<div><h3 id="signal-source-title">Solana pools</h3><p id="signal-source-description">Pool data from CoinGecko.</p></div></li><li>${icon('filter')}<div><h3 id="signal-calculation-title">Liquidity filter</h3><p id="signal-calculation-description">Keep pools above your threshold.</p></div></li><li>${icon('chart')}<div><h3 id="signal-output-title">Ranked results</h3><p id="signal-output-description">Sort by 24h trading volume.</p></div></li></ol>
    <section class="signal-outcomes" id="originals"><div class="signal-section-head"><h2>Built for your market questions.</h2><p>Analyze on-chain activity, compare assets and build custom screens with market data.</p></div><div class="signal-usecases">${specs.map((s, i) => `<button type="button" class="signal-usecase" data-open-example="${i}"><span>${icon(i === 0 ? 'chart' : i === 1 ? 'filter' : 'layers')}</span><h3>${i === 0 ? 'Read market momentum' : i === 1 ? 'Screen Solana pools' : 'Compare performance'}</h3><p>${i === 0 ? 'Rank assets by their recent price movement.' : i === 1 ? 'Set your own liquidity threshold and inspect matching pools.' : 'Compare asset returns over a shared observation window.'}</p><span class="signal-text-link">Explore ${esc(s.title)} ${icon('right')}</span></button>`).join('')}</div></section>
    <div id="signal-sources"></div>
    <details class="signal-library" id="template-library"><summary>Explore all ${allTemplates.length} applications and templates</summary><div class="grid">${cards}</div></details>
    <section class="community-invite signal-community"><div><h2>Build. Inspect. Make your version.</h2><p>Start with a working application, change the logic, then publish a version anyone can open.</p></div><a class="button cta" href="/foundry/studio">Start building ${icon('right')}</a><a href="/foundry/apps">Explore creator applications</a></section>
    <details class="signal-library" id="marketplace"><summary>Published version archive</summary><div id="community" class="grid"><div class="loading">Loading published versions…</div></div><a class="signal-text-link" href="/foundry/apps">Browse creator applications ${icon('right')}</a></details>`;
  let selected = 1, host: Host | null = null;
  const experience = main.querySelector<HTMLElement>('#signal-experience')!;
  const status = main.querySelector<HTMLElement>('#signal-status')!;
  const captions = [
    ['Market momentum', 'Rank assets by their blended price movement.', 'Asset collection', 'Market data from CoinGecko.', 'Momentum filter', 'Choose the minimum movement to include.', 'Ranked assets', 'Compare momentum and trading activity.'],
    ['Solana pool screening', 'Find pools matching your liquidity threshold.', 'Solana pools', 'Pool data from CoinGecko.', 'Liquidity filter', 'Keep pools above your threshold.', 'Ranked results', 'Sort by 24h trading volume.'],
    ['Relative performance', 'Compare assets over shared daily observations.', 'Price history', 'Historical observations from CoinGecko.', 'Shared window', 'Align the observation dates before comparing.', 'Relative returns', 'Inspect the result and its calculation.'],
  ];
  function choose(index: number) {
    selected = index; host?.dispose();
    const spec = specs[index]!, text = captions[index]!;
    main.querySelectorAll<HTMLElement>('[data-example]').forEach(b => { b.setAttribute('aria-selected', String(Number(b.dataset.example) === index)); b.tabIndex = Number(b.dataset.example) === index ? 0 : -1; });
    main.querySelector('#signal-stage')!.setAttribute('aria-labelledby', `example-${index}`);
    main.querySelector('#signal-title')!.textContent = `${spec.title} · ${text[0]}`;
    main.querySelector('#signal-description')!.textContent = text[1]!;
    main.querySelector('#signal-provider')!.textContent = index === 1 ? 'CoinGecko / Solana' : 'CoinGecko / Assets';
    ['source-title', 'source-description', 'calculation-title', 'calculation-description', 'output-title', 'output-description'].forEach((key, j) => { main.querySelector(`#signal-${key}`)!.textContent = text[j + 2]!; });
    applyAppearance(experience, spec);
    const compiled = compileStored(spec);
    if (!compiled.ok) { status.textContent = 'This example has a configuration problem. Open another example.'; return; }
    status.className = 'signal-status'; status.textContent = 'Loading synthetic demo data…';
    host = mountV3(experience, compiled, {view: () => ({mode: 'demo', scenario: 'normal'}), onPass: s => {
      const records = s.app.order.map(id => s.node(id)!);
      const failed = records.find(r => r.status === 'unavailable');
      if (failed) showDataError(status, failed.error, {retry: () => host?.session.refresh()});
      else if (!records.some(r => r.status === 'loading')) {
        status.className = 'signal-status';
        status.textContent = 'Synthetic demo data · change a control to explore the result';
      }
      main.querySelector('#signal-sources')!.innerHTML = appSourcesHtml(s);
      experience.querySelectorAll<HTMLElement>('.scatter').forEach(figure => { figure.tabIndex = 0; figure.setAttribute('aria-label', 'Liquidity and volume chart. Scroll horizontally on small screens. Exact values appear in the ranked table.'); });
    }});
  }
  main.querySelectorAll<HTMLElement>('[data-example], [data-open-example]').forEach(b => b.addEventListener('click', () => {
    choose(Number(b.dataset.example ?? b.dataset.openExample));
    if (b.dataset.openExample) main.querySelector('#signal-stage')!.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start'});
  }));
  main.querySelector('.signal-tabs')!.addEventListener('keydown', e => {
    const key = e as KeyboardEvent;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key.key)) return;
    key.preventDefault();
    choose(key.key === 'Home' ? 0 : key.key === 'End' ? 2 : (selected + (key.key === 'ArrowRight' ? 1 : 2)) % 3);
    main.querySelector<HTMLElement>(`#example-${selected}`)!.focus();
  });
  main.querySelector('#signal-edit')!.addEventListener('click', () => {
    const spec = structuredClone(specs[selected]!);
    const state = host?.session.state();
    if (state) spec.inputs.forEach(input => { if (input.id in state) input.initial = state[input.id]!; });
    open(parseSpecV3(spec));
  });
  const requested = ['pulse', 'scout', 'compare'].indexOf(new URLSearchParams(location.search).get('app') ?? 'scout');
  choose(requested < 0 ? 1 : requested);
  try {
    const versions = await client.marketplace({limit: '24', sort: 'recent'});
    const archive = main.querySelector<HTMLElement>('#marketplace')!;
    archive.hidden = !versions.items.length;
    main.querySelector('#community')!.innerHTML = versions.items.map(v => `<article class="panel"><h3><a href="/foundry/p/${esc(v.id)}">${esc(v.spec.title)}</a></h3><p class="muted">${esc(v.spec.description)}</p><a class="signal-text-link" href="/foundry/p/${esc(v.id)}">Open application ${icon('right')}</a></article>`).join('');
  } catch { main.querySelector('#community')!.textContent = 'The archive is unavailable. Browse applications or try again later.'; }
}
