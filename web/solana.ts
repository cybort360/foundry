// Solana in the browser: transparent devnet payment previews, on-chain provenance (record and
// independently verify), and a read-only inspector for public addresses and transactions.
// Every transaction is built by the server, previewed here with its recipients, amounts, fee and
// network, and only then handed to the wallet. Applications never reach any of this.
import {esc} from '../src/core/format.ts';
import {icon} from '../src/core/icons.ts';

/** Real, public mainnet accounts anyone can look up: one click shows what the inspector reads. */
const EXAMPLES: readonly (readonly [string, string])[] = [
  ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC mint'],
  ['So11111111111111111111111111111111111111112', 'Wrapped SOL mint'],
  ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'SPL Token program'],
];
import {api, ApiError} from './api.ts';
import {signAndSend, connectedAddress, availableWallets} from './wallet.ts';

const SOL = (lamports: number) => `${(lamports / 1e9).toLocaleString(undefined, {maximumFractionDigits: 9})} SOL`;
const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const post = <T>(path: string, body: unknown = {}) => api<T>(path, {method: 'POST', body: JSON.stringify(body)});
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface Check { name: string; ok: boolean; detail: string }
export const checksHtml = (checks: Check[]) => `<ul class="checks">${checks.map(c => `<li class="${c.ok ? 'good' : 'bad'}"><b>${esc(c.name)}</b> <small>${esc(c.detail)}</small></li>`).join('')}</ul>`;

/** Opens a modal and resolves true when the user presses the confirm button. */
function confirmDialog(title: string, body: string, confirmLabel: string): Promise<boolean> {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.setAttribute('aria-labelledby', 'sol-dialog-title');
    dlg.className = 'sol-dialog';
    dlg.innerHTML = `<form method="dialog" class="stack"><h2 id="sol-dialog-title">${esc(title)}</h2>${body}<div class="row"><button value="ok" id="sol-confirm">${esc(confirmLabel)}</button><button value="cancel" class="secondary">Cancel</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', () => { resolve(dlg.returnValue === 'ok'); dlg.remove(); });
    dlg.showModal();
  });
}

/** Retries while the network has not confirmed the transaction yet (409 / 422 "not found"). */
async function untilConfirmed<T>(fn: () => Promise<T>, tries = 15): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const pending = e instanceof ApiError && (e.status === 409 && /not confirmed yet/.test(e.message) || e.status === 422 && Array.isArray(e.details) && (e.details as Check[]).some(c => c.name === 'Transaction' && !c.ok));
      if (!pending || i >= tries) throw e;
      await wait(2000);
    }
  }
}

// ── Payments ────────────────────────────────────────────────────────────────

export interface Intent { id: string; kind: string; status: string; network: string; chain: 'solana:devnet'; payer: string; recipients: {role: string; wallet: string; lamports: number}[]; totalLamports: number; platformFeeBps: number; estimatedNetworkFeeLamports: number; memo: string; expiresAt: string; signature: string | null; explorerUrl: string | null }

export const intentPreviewHtml = (i: Intent) => `<div class="notice demo"><b>Solana devnet</b> · test SOL with no monetary value. Mainnet payments are disabled.</div>
<table class="txpreview" id="payment-preview"><tbody>
<tr><th scope="row">From (your wallet)</th><td><code>${esc(i.payer)}</code></td></tr>
${i.recipients.map(r => `<tr><th scope="row">To ${r.role === 'creator' ? 'the creator' : 'FOUNDRY (platform fee)'}</th><td><b>${SOL(r.lamports)}</b> → <code title="${esc(r.wallet)}">${esc(short(r.wallet))}</code></td></tr>`).join('')}
<tr><th scope="row">Total</th><td><b>${SOL(i.totalLamports)}</b> <small class="muted">platform fee ${(i.platformFeeBps / 100).toFixed(2)}%</small></td></tr>
<tr><th scope="row">Network fee</th><td>≈ ${SOL(i.estimatedNetworkFeeLamports)} <small class="muted">paid to the network, set by your wallet</small></td></tr>
<tr><th scope="row">Network</th><td>${esc(i.chain)}</td></tr>
<tr><th scope="row">Reference</th><td><code class="break">${esc(i.memo)}</code></td></tr>
</tbody></table><p class="muted small">Your wallet will show the same transaction before you approve it. FOUNDRY grants nothing until it has read the confirmed transaction from devnet and checked every transfer.</p>`;

/**
 * The whole devnet payment flow: create an intent, preview it, have the wallet sign and send the
 * server-built transaction, then ask the server to verify it. A rejected wallet request cancels
 * the intent; a payment that lands later is still found by reconciliation.
 */
export async function pay(body: Record<string, unknown>): Promise<Intent | null> {
  if (!availableWallets().some(w => w.canSend)) throw new Error('Devnet payments need a Wallet Standard wallet that can send transactions (for example Phantom, Solflare or Backpack set to devnet).');
  const wallet = await connectedAddress();
  const intent = await post<Intent>('/api/payments/intents', {...body, wallet, idempotencyKey: crypto.randomUUID().replace(/-/g, '')});
  const ok = await confirmDialog(intent.kind === 'tip' ? 'Send a devnet tip' : 'Buy with devnet SOL', intentPreviewHtml(intent), 'Approve in wallet');
  if (!ok) { await post(`/api/payments/intents/${intent.id}/cancel`); return null; }
  const {transaction} = await post<{transaction: string}>(`/api/payments/intents/${intent.id}/transaction`);
  let signature: string;
  try { signature = await signAndSend(transaction, 'solana:devnet'); }
  catch (e) { await post(`/api/payments/intents/${intent.id}/cancel`).catch(() => {}); throw new Error(`Payment cancelled: ${(e as Error).message}. Nothing was charged.`); }
  return untilConfirmed(() => post<Intent>(`/api/payments/intents/${intent.id}/confirm`, {signature}));
}

// ── Provenance ──────────────────────────────────────────────────────────────

interface OnchainRecord { network: string; signature: string; wallet: string; slot: number; blockTime: string | null; memo: string; explorerUrl: string }
interface Provenance { publicationId: string; contentHash: string; recomputedHash: string; hashMatches: boolean; canonicalization: string; specUrl: string; onchain: OnchainRecord[]; disclaimer: string }
interface Prepared { network: string; chain: 'solana:devnet'; memo: string; transaction: string; estimatedNetworkFeeLamports: number; disclaimer: string }

/** Renders the provenance panel into `el`: hash, on-chain records, independent verification and (for the owner) recording. */
export async function provenancePanel(el: HTMLElement, publicationId: string, opts: {owner: boolean; attestations: string | null; toast(m: string, k?: 'error' | 'good'): void}) {
  const p = await api<Provenance>(`/api/publications/${encodeURIComponent(publicationId)}/provenance`);
  const canRecord = opts.owner && opts.attestations === 'devnet' && !p.onchain.length;
  el.innerHTML = `<h2>Provenance</h2>
<dl class="facts"><dt>Specification hash</dt><dd><code class="break">${esc(p.contentHash)}</code> ${p.hashMatches ? `<span class="good">recomputed ${icon('check')}</span>` : `<span class="bad">does not match ${icon('cross')}</span>`}</dd>
<dt>How it is computed</dt><dd><small>${esc(p.canonicalization)} of <a href="${esc(p.specUrl)}">the published specification</a>.</small></dd>
<dt>On Solana</dt><dd id="onchain">${p.onchain.length ? p.onchain.map(a => `<div><span class="good">Recorded on ${esc(a.network)}</span> by <code>${esc(short(a.wallet))}</code> in slot ${a.slot}${a.blockTime ? ` (${esc(a.blockTime.slice(0, 16).replace('T', ' '))} UTC)` : ''} · <a href="${esc(a.explorerUrl)}" target="_blank" rel="noopener noreferrer">Solana Explorer ${icon('external')}</a></div>`).join('') : '<span class="muted">Not recorded on chain.</span>'}</dd></dl>
<div class="row wrap">${p.onchain.length ? '<button class="secondary small" id="verify-onchain">Verify on Solana</button>' : ''}${canRecord ? '<button class="secondary small" id="record-onchain">Record on Solana devnet…</button>' : ''}</div>
<div id="verification"></div><p class="muted small">${esc(p.disclaimer)}</p>`;
  el.querySelector('#verify-onchain')?.addEventListener('click', async e => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true; b.textContent = 'Reading devnet…';
    try {
      const r = await api<{attestations: (OnchainRecord & {valid: boolean; checks: Check[]})[]}>(`/api/publications/${encodeURIComponent(publicationId)}/provenance/verify`);
      el.querySelector('#verification')!.innerHTML = r.attestations.map(a => `<div class="notice ${a.valid ? '' : 'error'}" role="status"><b>${a.valid ? 'Verified' : 'Verification failed'}</b> — transaction <code>${esc(short(a.signature))}</code>${checksHtml(a.checks)}</div>`).join('');
    } catch (err) { opts.toast((err as Error).message); }
    b.disabled = false; b.textContent = 'Verify on Solana';
  });
  el.querySelector('#record-onchain')?.addEventListener('click', async e => {
    const b = e.currentTarget as HTMLButtonElement;
    try {
      if (!availableWallets().some(w => w.canSend)) throw new Error('Recording on chain needs a Wallet Standard wallet that can send transactions, set to devnet.');
      b.disabled = true;
      const wallet = await connectedAddress();
      const prep = await post<Prepared>(`/api/publications/${encodeURIComponent(publicationId)}/onchain-attestation/prepare`, {wallet});
      const ok = await confirmDialog('Record provenance on Solana devnet', `<p>Your wallet will sign and send one SPL Memo transaction. It moves no funds; the network fee (≈ ${SOL(prep.estimatedNetworkFeeLamports)} devnet SOL) is paid by your wallet.</p>
<table class="txpreview"><tbody><tr><th scope="row">Network</th><td>${esc(prep.chain)}</td></tr><tr><th scope="row">Signer</th><td><code>${esc(wallet)}</code></td></tr><tr><th scope="row">Public memo</th><td><code class="break">${esc(prep.memo)}</code></td></tr></tbody></table>
<p class="muted small">The memo is public and permanent. It contains identifiers and a hash only: no market data. ${esc(prep.disclaimer)}</p>`, 'Approve in wallet');
      if (!ok) { b.disabled = false; return; }
      const signature = await signAndSend(prep.transaction, prep.chain);
      await untilConfirmed(() => post(`/api/publications/${encodeURIComponent(publicationId)}/onchain-attestation`, {signature}));
      opts.toast('Provenance recorded on Solana devnet', 'good');
      await provenancePanel(el, publicationId, opts);
    } catch (err) {
      b.disabled = false;
      const details = err instanceof ApiError && Array.isArray(err.details) ? checksHtml(err.details as Check[]) : '';
      el.querySelector('#verification')!.innerHTML = `<div class="notice error" role="alert">${esc((err as Error).message)}${details}</div>`;
    }
  });
}

// ── Inspector ───────────────────────────────────────────────────────────────

type Inspected = Record<string, unknown> & {type: 'address' | 'transaction'; network: string; id: string; explorerUrl: string | null};

function inspectedHtml(r: Inspected): string {
  const row = (k: string, v: string) => `<dt>${esc(k)}</dt><dd>${v}</dd>`;
  const code = (s: unknown) => s ? `<code class="break">${esc(String(s))}</code>` : '<span class="muted">none</span>';
  if (r.type === 'address') {
    const t = r.token as Record<string, unknown> | null, known = r.known as {symbol: string; name: string} | null;
    return `<dl class="facts">${row('Kind', esc(String(r.kind)))}${row('Address', code(r.id))}${known ? row('Known mint', `${esc(known.name)} (${esc(known.symbol)})`) : ''}${row('SOL balance', esc(String(r.sol)))}${row('Owner', `${code(r.owner)} ${r.ownerLabel ? `<small>${esc(String(r.ownerLabel))}</small>` : ''}`)}${row('Executable', r.executable ? 'yes' : 'no')}
${t && 'decimals' in t ? row('Mint', `${t.verified ? `<span class="good">initialized mint owned by a token program ${icon('check')}</span>` : '<span class="bad">not a valid mint</span>'} · decimals ${esc(String(t.decimals))} · raw supply ${esc(String(t.supply))}`) + row('Mint authority', code(t.mintAuthority)) + row('Freeze authority', code(t.freezeAuthority)) : ''}
${t && 'mint' in t ? row('Token account', `mint ${code(t.mint)} · owner ${code(t.owner)} · balance ${esc(String(t.amount))}`) : ''}</dl>`;
  }
  const transfers = r.transfers as {source: string; destination: string; sol: number}[], att = r.attestation as {publication: string; contentHash: string} | null;
  return `<dl class="facts">${row('Status', r.status === 'ok' ? '<span class="good">succeeded</span>' : `<span class="bad">failed</span> ${code(JSON.stringify(r.error))}`)}${row('Slot', esc(String(r.slot)))}${row('Block time', esc(String(r.blockTime ?? '—')))}${row('Fee', `${esc(String(r.feeLamports))} lamports`)}
${row('Signers', (r.signers as string[]).map(code).join(' '))}${row('Programs', (r.programs as {id: string; label: string | null}[]).map(p => `${esc(p.label ?? short(p.id))}`).join(', '))}
${row('SOL transfers', transfers.length ? transfers.map(t => `${esc(String(t.sol))} SOL ${code(short(t.source))} → ${code(short(t.destination))}`).join('<br>') : '<span class="muted">none</span>')}
${row('Memos', (r.memos as string[]).map(code).join('<br>') || '<span class="muted">none</span>')}
${att ? row('FOUNDRY attestation', `publication <a href="/foundry/p/${esc(att.publication)}"><code>${esc(att.publication)}</code></a> · ${code(att.contentHash)}`) : ''}</dl>`;
}

export async function inspectorPage(main: HTMLElement) {
  document.title = 'Solana inspector — FOUNDRY';
  const q = new URLSearchParams(location.search);
  main.innerHTML = `<div class="stack narrow-wide"><div><div class="kicker">SOLANA</div><h1 style="font-size:clamp(30px,4vw,48px)">On-chain inspector</h1><p class="lede">Look up any public Solana address or transaction. Read-only: FOUNDRY queries public RPC data and never signs anything here.</p></div>
<form class="panel row wrap" id="inspect-form"><label class="grow">Address or transaction signature<input name="id" required maxlength="100" value="${esc(q.get('id') ?? '')}" placeholder="e.g. EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" autocomplete="off" spellcheck="false"></label><label>Network<select name="network"><option value="mainnet">Mainnet</option><option value="devnet" ${q.get('network') === 'devnet' ? 'selected' : ''}>Devnet</option></select></label><button type="submit">Inspect</button></form>
<section class="panel stack" id="inspect-result" aria-live="polite"><p class="muted">Results appear here, with a link to Solana Explorer for independent checking.</p><div class="row wrap examples"><span class="muted">Try a well-known mainnet account:</span>${EXAMPLES.map(([id, name]) => `<button type="button" class="secondary small" data-example="${id}" title="${id}">${esc(name)}</button>`).join('')}</div></section></div>`;
  const form = main.querySelector<HTMLFormElement>('#inspect-form')!, out = main.querySelector<HTMLElement>('#inspect-result')!;
  const run = async () => {
    const f = new FormData(form), id = String(f.get('id')).trim(), network = String(f.get('network'));
    if (!id) return;
    history.replaceState(null, '', `?id=${encodeURIComponent(id)}&network=${network}`);
    out.innerHTML = '<p class="muted">Reading the chain…</p>';
    try {
      const r = await api<Inspected>(`/api/solana/inspect/${encodeURIComponent(id)}?network=${network}`);
      out.innerHTML = `<div class="row between"><h2>${r.type === 'address' ? 'Address' : 'Transaction'} on ${esc(r.network)}</h2>${r.explorerUrl ? `<a class="button secondary small" href="${esc(r.explorerUrl)}" target="_blank" rel="noopener noreferrer">Solana Explorer ${icon('external')}</a>` : ''}</div>${inspectedHtml(r)}`;
    } catch (e) { out.innerHTML = `<div class="notice error" role="alert">${esc((e as Error).message)}</div>`; }
  };
  form.addEventListener('submit', e => { e.preventDefault(); void run(); });
  out.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-example]');
    if (!b) return;
    form.querySelector<HTMLInputElement>('[name=id]')!.value = b.dataset.example!;
    form.querySelector<HTMLSelectElement>('[name=network]')!.value = 'mainnet';
    void run();
  });
  if (q.get('id')) void run();
}
