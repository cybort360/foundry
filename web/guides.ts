import {esc} from '../src/core/format.ts';
import {icon} from '../src/core/icons.ts';

export const faqItems = [
  {id:'what-is-foundry', question:'What is Foundry?', answer:'<p>Foundry helps you build interactive market-data apps with charts, tables and controls. Start with a working example, change the layout or rules, then publish your version.</p>'},
  {id:'coding', question:'Do I need to write code?', answer:'<p>No code is required for the starters. Try the controls in Preview, arrange components in Design, and connect data and calculations in Logic. Advanced tools stay available when you need them.</p>'},
  {id:'wallet', question:'Do I need a wallet to get started?', answer:'<p>No wallet is needed to explore examples or build locally. Sign in when the publishing screen requests a creator account, or when you want account features such as saved drafts.</p>'},
  {id:'saving', question:'Where is my project saved?', answer:'<p>Projects autosave in the browser you use. Local projects do not automatically appear on another device. Use Save to account when signed in, or export an application file from Studio. Saved drafts appear on your Account page. Export a copy before clearing browser storage.</p><p><a href="/foundry/docs#saving">Read about saving and export</a>.</p>'},
  {id:'data', question:'Is the demo data live?', answer:'<p>No. The landing page and examples use labelled synthetic fixtures. In Studio or Explorer, choose a supported Live or Historical mode when available. Availability depends on the dataset, server configuration and provider access.</p>'},
  {id:'unavailable', question:'Why is a dataset unavailable?', answer:'<p>A dataset might require a provider key, a different plan or another data mode. A provider or network error also prevents loading. Read the displayed error and Data sources &amp; methodology, then retry. Choose synthetic data explicitly when you want to continue with fixtures.</p>'},
  {id:'publishing', question:'How do I update a published app?', answer:'<p>Edit the working project and publish a new version. Published versions keep their configuration, so earlier versions stay available according to the app’s visibility and access settings. Publishing does not store a snapshot of provider data.</p>'},
  {id:'supported-wallets', question:'Which Solana wallets work?', answer:'<p>The wallet chooser lists compatible providers detected by your browser. Unlock your wallet extension or open Foundry in your wallet’s browser if the wallet is missing, then refresh the list. With one detected provider, sign-in connects directly.</p>'},
  {id:'switch-wallet', question:'How do I switch wallets or disconnect?', answer:'<p>Open Wallet options beside your account name. Choose Switch wallet and sign a fresh message with the selected provider. Cancelling or rejecting the switch keeps the current session. Disconnect signs you out and clears the saved wallet choice.</p>'},
  {id:'signing', question:'Does signing in send a transaction?', answer:'<p>No. Sign-in asks for a message signature, without a transaction or network fee. Enabled payment and on-chain recording actions have separate confirmation steps. Read the request in your wallet before approving.</p>'},
] as const;

export function faqHtml(ids?: readonly string[]): string {
  return `<div class="faq-list">${faqItems.filter(item=>!ids || ids.includes(item.id)).map(item=>`<details class="faq-item" id="faq-${item.id}"><summary><span>${esc(item.question)}</span>${icon('chevronDown')}</summary><div class="faq-answer">${item.answer}</div></details>`).join('')}</div>`;
}

export function openLinkedFaq(): void {
  const open = () => {
    let id: string;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
    const target = document.getElementById(id);
    if(target instanceof HTMLDetailsElement && target.classList.contains('faq-item')) target.open = true;
  };
  open();
  window.addEventListener('hashchange', open);
}

const links = `<nav class="guide-links" aria-label="Learning resources"><a href="/foundry/docs">Docs</a><a href="/foundry/how-it-works">How it works</a><a href="/foundry/faq">FAQ</a></nav>`;
const article = (id: string, title: string, body: string) => `<section id="${id}"><h2>${title}</h2>${body}</section>`;

export function mountGuide(main: HTMLElement, page: 'docs' | 'how-it-works' | 'faq'): void {
  document.body.classList.add('guide-page');
  const title = page==='docs' ? 'Docs' : page==='how-it-works' ? 'How it works' : 'Frequently asked questions';
  document.title = `${title} | FOUNDRY`;
  if(page==='faq') {
    main.innerHTML = `<div class="guide-heading"><h1>Frequently asked questions</h1><p>Answers about building, data, saving and wallets.</p>${links}</div><div class="guide-faq">${faqHtml()}<p class="guide-next">Looking for the full walkthrough? <a href="/foundry/how-it-works">See how Foundry works ${icon('right')}</a></p></div>`;
    openLinkedFaq();
    return;
  }
  if(page==='how-it-works') {
    main.innerHTML = `<div class="guide-heading"><h1>From a question<br>to a working app.</h1><p>Try an example, make your changes, then share a version.</p>${links}</div><div class="how-layout"><ol class="how-steps">
      <li><h2>Choose a starting point</h2><p>Open Studio and choose Screen Solana pools, Track market momentum or Compare two assets. Each starter opens as a local project in Preview.</p><a href="/foundry/studio">Choose a starter ${icon('right')}</a></li>
      <li><h2>Try the controls</h2><p>Change a slider or selection and inspect the result. In the synthetic Scout example, Minimum liquidity filters the matching pools. The calculations update as inputs change.</p><a href="/foundry/examples?app=scout">Try Scout ${icon('right')}</a></li>
      <li><h2>Make your changes</h2><p>Use Design to arrange the interface and adjust appearance. Use Logic to change sources, calculations and connections. Switch back to Preview to check the working app.</p><p>Changes autosave locally. Export a copy or save to your account when available.</p></li>
      <li><h2>Review and publish</h2><p>Open Publish, resolve any reported problems and review the settings. Sign in if requested, choose visibility and remix permissions, then confirm publication.</p><p>A published version keeps its configuration. Later edits become another version when you publish again.</p></li>
    </ol><aside class="how-context"><h2>Data comes with context</h2><p>Examples use synthetic data. Live and historical datasets depend on available provider access.</p><p>Read Data sources &amp; methodology for the provider, observation window, freshness and calculation details. Unavailable values stay explicit.</p><a href="/foundry/docs#data">Read the data guide ${icon('right')}</a></aside></div><div class="guide-end"><h2>Ready to try?</h2><a class="button cta" href="/foundry/studio">Open Studio</a><a href="/foundry/faq">Read the FAQ</a></div>`;
    return;
  }
  const sections = [
    ['quick-start','Quick start'],['studio','Studio modes'],['saving','Saving and export'],['data','Data modes'],['publishing','Publishing'],['wallets','Wallets'],
  ];
  main.innerHTML = `<div class="guide-heading"><h1>Build your first<br>market tool.</h1><p>A practical guide to Studio, data and publishing.</p>${links}</div><div class="docs-layout"><nav class="docs-contents" aria-label="On this page"><h2>On this page</h2>${sections.map(([id,label])=>`<a href="#${id}">${label}</a>`).join('')}</nav><article class="docs-article" aria-label="Foundry user guide">
    ${article('quick-start','Quick start',`<ol><li><a href="/foundry/studio">Open Studio</a> and choose a starter.</li><li>Try a control in Preview and inspect the result.</li><li>Use Design for layout changes or Logic for calculation changes.</li><li>Check Preview again before publishing.</li></ol><p>No wallet is needed for local building. <a href="/foundry/studio?starter=scout">Start with Scout ${icon('right')}</a>.</p>`)}
    ${article('studio','One project, three views',`<dl class="guide-definitions"><div><dt>Preview</dt><dd>Run the app, adjust inputs and inspect outputs. Use viewport controls to check smaller screens.</dd></div><div><dt>Design</dt><dd>Select components, change their settings and arrange the interface. Application accents and surfaces follow the project.</dd></div><div><dt>Logic</dt><dd>Inspect sources, input variables and calculations. Select a node to change its settings or bindings. Connections determine where values flow.</dd></div></dl><p>Undo and Redo work across edits. The tool rail opens the library, inspector and results. Problems lists errors which block publication.</p>`)}
    ${article('saving','Keep a copy of your work',`<p>Local projects autosave in the current browser. Use the same browser to return to them. Clearing browser storage removes local copies.</p><ul><li><b>Save to account:</b> open Project actions in Studio and choose Save to account. This stores a private draft under <a href="/foundry/me">Account</a>, separate from the local browser copy.</li><li><b>Export:</b> use the project’s Export action in the Studio launcher.</li><li><b>Import:</b> choose Import application file in the Studio launcher to create a local project from a file.</li><li><b>Save version:</b> keeps a local checkpoint. Use Versions to compare or restore a checkpoint.</li></ul><p>Application files hold configuration and references. They do not include provider data or provider credentials.</p>`)}
    ${article('data','Read the mode before reading the numbers',`<dl class="guide-definitions"><div><dt>Synthetic</dt><dd>Made-up fixtures for building and testing. Landing-page and example previews use this mode.</dd></div><div><dt>Live</dt><dd>Current data from supported providers. Availability depends on server configuration, provider access and the dataset.</dd></div><div><dt>Historical</dt><dd>Past observations from supported endpoints. Available windows and fields depend on provider access.</dd></div></dl><p>Use <a href="/foundry/explorer">Explorer</a> to inspect supported datasets and their fields. Check Data sources &amp; methodology for timestamps, windows, formulas and missing values.</p><p>If loading fails, read the error and retry. Switch to synthetic mode explicitly if you want fixtures. A failed live request does not become live-looking demo data.</p>`)}
    ${article('publishing','Review before sharing',`<p>Choose Publish in Studio. Fix any reported problems, review the publication settings and sign in when requested. Visibility, license and remix permissions control how an application is listed and reused.</p><p>Publishing creates a version of the configuration. Later edits to the working project leave earlier published configurations intact. Publish again to share the changes. Viewers load provider data through the app, so published numbers are not a frozen data snapshot.</p><p>Remix is available only where the creator’s settings and license allow reuse.</p>`)}
    ${article('wallets','Sign in, switch or disconnect',`<p>Choose Sign in with Solana. With multiple compatible wallets, select a provider from the chooser and sign the message. With one detected provider, connection starts directly.</p><p>Open Wallet options beside your account name to switch or disconnect. Switching requests a fresh signature. A cancelled or rejected switch keeps the current session. Disconnect ends the app session and clears the saved provider choice.</p><p>If a wallet is missing, unlock the extension or use a wallet browser, then refresh the list. Sign-in sends no transaction. Enabled transaction actions have their own confirmation steps.</p>`)}
    <div class="guide-next"><a href="/foundry/how-it-works">Follow the walkthrough ${icon('right')}</a><a href="/foundry/faq">Read the FAQ ${icon('right')}</a></div>
  </article></div>`;
}
