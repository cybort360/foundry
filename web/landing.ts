import {faqHtml, openLinkedFaq} from './guides.ts';
import {icon} from '../src/core/icons.ts';
import {compileStored, parseSpecV3} from '../src/core/app/index.ts';
import {signalScout} from './signal-home.ts';
import {mountV3, type Host} from './app-host.ts';
import {applyAppearance, showDataError} from './ui.ts';

/** Public introduction. The proof is a real editable application, not a screenshot. */
export function mountLanding(main: HTMLElement): void {
  document.body.classList.add('landing-page');
  document.title = 'FOUNDRY — Build your own market tools';
  main.innerHTML = `<section class="landing-hero" aria-labelledby="landing-title">
    <div class="landing-intro"><h1 id="landing-title">Build your own<br>market tools.</h1><p class="landing-lede">Turn market data into interactive screens, charts and comparisons. No code required.</p>
      <div class="landing-actions"><a class="button cta" href="/foundry/studio">Start building</a><a class="landing-secondary" href="/foundry/examples">Try an example ${icon('right')}</a></div><p class="landing-access">No wallet needed to explore or build.</p>
    </div>
    <div class="landing-proof"><div class="landing-proof-head"><span>Scout <small>Solana pool screen</small></span><span class="tag demo">Synthetic demo</span></div>
      <div id="landing-demo-status" class="landing-demo-status" role="status">Loading the example…</div><div id="landing-demo"></div>
      <div class="landing-proof-foot"><span>Change the threshold to update the results.</span><a href="/foundry/examples?app=scout">Open full example ${icon('external')}</a></div>
    </div>
  </section>
  <section class="landing-process" aria-labelledby="landing-process-title"><div class="landing-section-head"><h2 id="landing-process-title">From a market question<br>to a working app.</h2><p>Start with an example, shape the result, then share your version.</p></div>
    <ol class="landing-steps"><li>${icon('database')}<h3>Choose your data</h3><p>Start with market assets, Solana pools or price history. Inspect the source before building.</p></li><li>${icon('filter')}<h3>Make the rules yours</h3><p>Change a threshold, rearrange the layout or edit the calculations in Studio.</p></li><li>${icon('chart')}<h3>Publish a version</h3><p>Share a working app with its sources and methodology. Your local project stays editable.</p></li></ol><a class="landing-secondary landing-guide-link" href="/foundry/how-it-works">See how it works ${icon('right')}</a>
  </section>
  <section class="landing-outcomes" id="originals" aria-labelledby="landing-outcomes-title"><div class="landing-section-head"><h2 id="landing-outcomes-title">What are you looking for?</h2><p>Three starting points for your next market question.</p></div>
    <div class="landing-outcome-list"><a href="/foundry/examples?app=scout"><span><h3>Screen Solana pools</h3><p>Set a liquidity threshold and inspect matching pools.</p></span>${icon('right')}</a><a href="/foundry/examples?app=compare"><span><h3>Compare two assets</h3><p>Compare returns over a shared observation window.</p></span>${icon('right')}</a><a href="/foundry/examples?app=pulse"><span><h3>Track market momentum</h3><p>Rank assets by recent price movement.</p></span>${icon('right')}</a></div>
  </section>
  <section class="landing-method" aria-labelledby="landing-method-title"><div><h2 id="landing-method-title">See the result.<br>Inspect the logic.</h2><p>Follow the data from source to calculation to output. Foundry keeps provider details and data modes visible as you work.</p><a class="landing-secondary" href="/foundry/explorer">Explore supported datasets ${icon('right')}</a></div><dl><div><dt>Data with context</dt><dd>Live, historical or synthetic data, depending on the dataset. Examples use labelled synthetic fixtures.</dd></div><div><dt>Your own workspace</dt><dd>Try controls in Preview. Change the layout in Design. Edit calculations in Logic.</dd></div><div><dt>Share when ready</dt><dd>Build without an account. Sign in to publish where required. Published versions keep their configuration.</dd></div></dl></section>
  <section class="landing-faq" aria-labelledby="landing-faq-title"><div class="landing-section-head"><h2 id="landing-faq-title">Questions before you start?</h2><a class="landing-secondary" href="/foundry/faq">Read all FAQs ${icon('right')}</a></div>${faqHtml(['coding','wallet','saving','data','publishing'])}</section>
  <section class="landing-close"><h2>Build your first market tool.</h2><a class="button cta" href="/foundry/studio">Open Studio ${icon('right')}</a></section>`;

  openLinkedFaq();
  const scout = signalScout();
  // Keep the introduction compact. The full graph and plot live on Examples and in Studio.
  scout.ui = {type:'grid',id:'root',columns:1,children:[
    {type:'slider',id:'liquiditySlider',var:'minLiquidity'},
    {type:'table',id:'results',title:'Matching pools',rows:'ranked',columns:['name','liquidity','volume_24h'],limit:5},
    {type:'text',id:'matchingText',text:'{{@matching}} pools match your threshold.'},
  ]};
  const spec = parseSpecV3(scout), app = compileStored(spec);
  const experience = main.querySelector<HTMLElement>('#landing-demo')!;
  const status = main.querySelector<HTMLElement>('#landing-demo-status')!;
  applyAppearance(experience,spec);
  if (!app.ok) { status.textContent = 'Open Examples to try a working application.'; return; }
  let host: Host | null = null;
  host = mountV3(experience,app,{view:()=>({mode:'demo',scenario:'normal'}),onPass:session=>{
    const records = session.app.order.map(id=>session.node(id)!);
    const failed = records.find(record=>record.status==='unavailable');
    if(failed) showDataError(status,failed.error,{retry:()=>host?.session.refresh()});
    else if(!records.some(record=>record.status==='loading')) status.textContent = 'Synthetic pool data. Adjust the control below.';
  }});
}
