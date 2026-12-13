// Data sources, timestamps, methodology and attribution for any running application.
// Shown on every published app and in the studio preview, so viewers can always see where each
// number comes from and how it was calculated.
import {esc} from '../src/core/format.ts';
import {metrics} from '../src/core/metrics.ts';
import {toGraphSpec, type AnySpec} from '../src/core/spec/index.ts';
import type {RunResult} from '../src/core/runtime/index.ts';
import type {Session} from '../src/core/app/session.ts';

const ENDPOINTS: Record<string, {provider: string; path: string; docs: string; attribution: {text: string; url: string}}> = {
  coins: {provider: 'CoinGecko', path: '/coins/markets', docs: 'https://docs.coingecko.com/reference/coins-markets', attribution: {text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/en/api'}},
  pools: {provider: 'GeckoTerminal (CoinGecko API)', path: '/onchain/networks/solana/trending_pools', docs: 'https://docs.coingecko.com/reference/trending-pools-network', attribution: {text: 'On-chain data provided by GeckoTerminal', url: 'https://www.geckoterminal.com'}},
};

const FIELD_NOTES: Record<string, string> = {
  change: 'Percent change in USD over the trailing 24 hours.',
  range: '(24h high − 24h low) ÷ price × 100. A one-day range proxy; it is not realized volatility.',
  volume: 'Traded volume over the trailing 24 hours, USD.',
  liquidity: 'Pool reserves in USD (reserve_in_usd); pools only.',
  price: 'Latest price in USD (base token price for pools).',
  marketCap: 'Market capitalization in USD; often unavailable for on-chain pools.',
};

/** "11:51:43 UTC · 11 Dec 2026 (3 s ago)", with the exact ISO time kept in a <time> element and its tooltip. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const when = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  const text = `${d.toISOString().slice(11, 19)} UTC · ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  return `<time datetime="${esc(iso)}" title="${esc(iso)}">${text}</time> <small class="muted">(${age(iso)})</small>`;
};
const age = (iso: string) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return s < 120 ? `${s} s ago` : `${Math.round(s / 60)} min ago`; };

/** Always-visible attribution line, next to the data. Synthetic data is never attributed to CoinGecko. */
export function attributionHtml(result: RunResult): string {
  const synthetic = result.sources.some(s => s.mode !== 'live');
  const sourcesUsed = new Set(result.sources.filter(s => s.mode === 'live').map(s => s.source));
  const links = [...sourcesUsed].map(id => ENDPOINTS[id]).filter(e => e !== undefined).map(e => `<a href="${e.attribution.url}" target="_blank" rel="noreferrer">${esc(e.attribution.text)}</a>`);
  return `<p class="attribution" data-testid="attribution">${links.length ? `${links.join(' · ')} · <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Powered by CoinGecko API</a>` : ''}${synthetic ? `${links.length ? ' · ' : ''}<span>Synthetic development fixture — not CoinGecko data</span>` : ''}</p>`;
}

/** Collapsible panel: sources with timestamps, then every calculation step in plain words. */
export function dataSourcesHtml(spec: AnySpec, result: RunResult): string {
  const graph = toGraphSpec(spec);
  const sources = result.sources.map(s => {
    const e = ENDPOINTS[s.source];
    const mode = s.mode === 'live' ? '<span class="tag live">live</span>' : `<span class="tag demo">synthetic fixture${s.scenario ? ` · ${esc(s.scenario)}` : ''}</span>`;
    const asOf = s.asOf ? when(s.asOf) : 'n/a — fixed synthetic data';
    return `<tr><td><code>${esc(s.node)}</code></td><td>${s.mode === 'live' ? esc(e?.provider ?? s.provider) : 'Synthetic fixture'}</td><td>${e ? `<a href="${e.docs}" target="_blank" rel="noreferrer"><code>${esc(e.path)}</code></a>` : '—'}</td><td>${mode}</td><td>${asOf}</td><td>${s.rows}${s.rejectedRows ? ` (${s.rejectedRows} malformed dropped)` : ''}</td></tr>`;
  }).join('');
  const steps = graph.nodes.map(n => {
    switch (n.op) {
      case 'source': return `<li><code>${esc(n.id)}</code>: load ${n.source === 'pools' ? 'Solana trending pools' : 'curated assets'}.</li>`;
      case 'filter': return `<li><code>${esc(n.id)}</code>: keep rows where <code>${esc(n.where)}</code> is true (rows with missing values never match).</li>`;
      case 'derive': return `<li><code>${esc(n.id)}</code>: ${esc(n.label)} = <code>${esc(n.expr)}</code>${n.unit ? ` (${esc(n.unit)})` : ''}; unavailable if any input is missing.</li>`;
      case 'sort': return `<li><code>${esc(n.id)}</code>: sort by ${esc(n.by)} ${n.dir === 'desc' ? 'descending' : 'ascending'}; missing values last.</li>`;
      case 'limit': return `<li><code>${esc(n.id)}</code>: keep the first ${n.count} rows.</li>`;
      case 'union': return `<li><code>${esc(n.id)}</code>: combine ${n.inputs.map(esc).join(', ')}.</li>`;
      case 'aggregate': return `<li><code>${esc(n.id)}</code>: ${esc(n.fn)} of ${esc(n.field)} over available values (missing values skipped).</li>`;
      case 'scalar': return `<li><code>${esc(n.id)}</code>: <code>${esc(n.expr)}</code>.</li>`;
    }
  }).join('');
  const used = Object.keys(metrics).filter(m => JSON.stringify(graph).includes(m));
  const glossary = used.map(m => `<li><b>${esc(metrics[m as keyof typeof metrics].label)}</b> (${esc(metrics[m as keyof typeof metrics].unit || 'unitless')}): ${esc(FIELD_NOTES[m] ?? '')}</li>`).join('');
  return `<details class="panel" data-testid="data-sources"><summary><b>Data sources & methodology</b> <small>providers, timestamps and calculations</small></summary><div class="stack">
<div class="tablewrap"><table><thead><tr><th>Source</th><th>Provider</th><th>Endpoint</th><th>Mode</th><th>Retrieved</th><th>Rows</th></tr></thead><tbody>${sources}</tbody></table></div>
<div><h3>Calculation steps</h3><ol class="steps">${steps}</ol></div>
${glossary ? `<div><h3>Fields</h3><ul class="steps">${glossary}</ul></div>` : ''}
<p class="muted tiny">Missing provider values are shown as — and never treated as zero. Live data is cached for up to 60 seconds and shared by every viewer; this app never calls CoinGecko directly.</p></div></details>`;
}

// ── v3 applications ─────────────────────────────────────────────────────────

/** Attribution for a v3 session: provider links for real data, an explicit label for fixtures. */
export function appAttributionHtml(session: Session): string {
  const prov = session.app.order.map(id => session.node(id)!).filter(r => r.status === 'ok' && r.provenance).map(r => r.provenance!);
  const real = prov.filter(p => p.freshness !== 'synthetic');
  const links = new Map<string, string>();
  for (const p of real) {
    const a = p.attribution ?? (/onchain|pools/.test(p.endpoint) ? {text: 'On-chain data provided by GeckoTerminal', url: 'https://www.geckoterminal.com'} : {text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/en/api'});
    if (a.url) links.set(a.text, `<a href="${esc(a.url)}" target="_blank" rel="noreferrer">${esc(a.text)}</a>`);
  }
  const synthetic = prov.some(p => p.freshness === 'synthetic');
  // "Powered by CoinGecko" (API Terms 4.3) only when CoinGecko or GeckoTerminal actually served data.
  const coingecko = real.some(p => /coingecko|geckoterminal/i.test(`${p.provider} ${p.attribution?.url ?? ''}`) || (!p.attribution && !/solana/i.test(p.provider)));
  return `<p class="attribution" data-testid="attribution">${links.size ? `${[...links.values()].join(' · ')}${coingecko ? ' · <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Powered by CoinGecko API</a>' : ''}` : ''}${synthetic ? `${links.size ? ' · ' : ''}<span>Synthetic development fixture — not CoinGecko data</span>` : ''}</p>`;
}

/** Data sources with timestamps and freshness, then each calculation step with its methodology. */
export function appSourcesHtml(session: Session): string {
  const {app} = session;
  const sources = app.order.filter(id => app.nodes.get(id)!.isData).map(id => {
    const n = app.nodes.get(id)!, r = session.node(id)!, p = r.provenance;
    const mode = !p ? `<span class="tag">${esc(r.status)}</span>` : p.freshness === 'synthetic' ? `<span class="tag demo">synthetic fixture</span>` : `<span class="tag live">${esc(p.mode)} · ${esc(p.freshness)}</span>`;
    return `<tr><td><code>${esc(id)}</code><br><small>${esc(n.type.label)}</small></td><td>${esc(p?.provider ?? '—')}</td><td>${p ? `<code>${esc(p.endpoint)}</code>` : '—'}</td><td>${mode}</td><td>${p?.retrievedAt ? when(p.retrievedAt) : p ? 'n/a — fixed synthetic data' : esc(r.error ?? '—')}</td><td>${p?.rows ?? '—'}${p?.rejected ? ` (${p.rejected} malformed dropped)` : ''}</td></tr>`;
  }).join('');
  const steps = app.order.map(id => app.nodes.get(id)!).filter(n => !n.isData).map(n => {
    const expr = Object.entries(n.config).filter(([k]) => n.exprs[k]).map(([, v]) => ` <code>${esc(v)}</code>`).join('');
    return `<li><code>${esc(n.id)}</code> · <b>${esc(n.type.label)}</b>${expr}: <span class="muted">${esc(n.type.doc)}</span></li>`;
  }).join('');
  return `<details class="panel" data-testid="data-sources"><summary><b>Data sources & methodology</b> <small>providers, timestamps and calculations</small></summary><div class="stack">
<div class="tablewrap"><table><thead><tr><th>Source</th><th>Provider</th><th>Endpoint</th><th>Mode</th><th>Retrieved</th><th>Rows</th></tr></thead><tbody>${sources || '<tr><td colspan="6" class="muted">This app uses no market data.</td></tr>'}</tbody></table></div>
${steps ? `<div><h3>Calculation steps</h3><ol class="steps">${steps}</ol></div>` : ''}
<p class="muted tiny">Missing provider values are shown as — and never treated as zero. Live data is cached and shared by every viewer; apps never call CoinGecko directly.</p></div></details>`;
}
