// Browser entry for /cover.js: an application's cover, drawn from its real structure.
//
// A cover is a "proof sheet" of the application rather than decoration: its data sources (left),
// the size of its calculation graph (centre) and the components it actually renders (right), as
// recorded in the published version's summary. It never shows digits or values: those would read as data.
// Two applications only look alike if they are built
// alike. Line shapes vary deterministically by title so similar apps remain distinguishable.
// Called with just a title (v0.2 embeds), it draws a neutral sheet with no invented structure.
import {esc} from '../src/core/format.ts';

export interface CoverInfo {
  title: string;
  sources?: string[];
  componentTypes?: string[];
  nodes?: number;
  components?: number;
}

const SOURCE_LABEL: Record<string, string> = {coins: 'Curated assets', pools: 'Solana pools', history: 'Price history', categories: 'Categories', rwa: 'Tokenized assets', static: 'Creator data', wallet: 'Wallet', asset: 'Market asset', objects: 'Market Objects', market: 'Market dataset', solana_tokens: 'Solana mints', solana_holders: 'Token accounts', solana_account: 'Solana account', solana_activity: 'Solana activity', wallet_holdings: 'Wallet holdings'};
const label = (s: string) => SOURCE_LABEL[s] ?? s.replace(/[_.]/g, ' ');

/** Small deterministic PRNG so each title gets its own, stable line shapes. */
function rng(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296;
}

const INK = 'var(--ivory-100, #f4f6f7)', DIM = 'var(--graphite-400, #90939a)', RULE = 'var(--graphite-700, #34363b)', COPPER = 'var(--copper-300, #e0a37b)', SLATE = 'var(--slate-300, #9db9d8)', MOSS = 'var(--moss-300, #8fc09c)';

/** One glyph per component type, drawn in a w×h cell at (x, y). */
function glyph(type: string, x: number, y: number, w: number, h: number, r: () => number): string {
  const pts = (n: number) => Array.from({length: n}, (_, i) => `${(x + 8 + i * (w - 16) / (n - 1)).toFixed(1)},${(y + h - 12 - r() * (h - 30)).toFixed(1)}`).join(' ');
  const frame = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="none" stroke="${RULE}"/>`;
  switch (type) {
    case 'line': case 'area':
      return `${frame}<polyline points="${pts(9)}" fill="none" stroke="${COPPER}" stroke-width="2" stroke-linejoin="round"/>`;
    case 'bar': case 'histogram':
      return frame + Array.from({length: 6}, (_, i) => { const bh = 8 + r() * (h - 26); return `<rect x="${x + 10 + i * (w - 20) / 6}" y="${y + h - 8 - bh}" width="${(w - 20) / 6 - 4}" height="${bh}" fill="${SLATE}" opacity=".8"/>`; }).join('');
    case 'candles': case 'candlestick':
      return frame + Array.from({length: 7}, (_, i) => { const cx = x + 12 + i * (w - 24) / 6, top = y + 10 + r() * (h - 40), len = 8 + r() * 14; return `<path d="M${cx} ${top - 5}V${top + len + 5}" stroke="${DIM}"/><rect x="${cx - 3}" y="${top}" width="6" height="${len}" fill="${r() > .45 ? MOSS : COPPER}"/>`; }).join('');
    case 'scatter':
      return frame + Array.from({length: 11}, () => `<circle cx="${(x + 10 + r() * (w - 20)).toFixed(1)}" cy="${(y + 10 + r() * (h - 20)).toFixed(1)}" r="2.6" fill="${SLATE}"/>`).join('');
    case 'table':
      return frame + Array.from({length: 5}, (_, i) => `<path d="M${x + 8} ${y + 12 + i * (h - 18) / 5}H${x + w - 8}" stroke="${i ? RULE : DIM}"/><rect x="${x + 8}" y="${y + 15 + i * (h - 18) / 5}" width="${18 + r() * 30}" height="3" fill="${DIM}"/>`).join('');
    case 'metric': case 'stat':
      // An abstract figure block, never digits: a cover must not show a number that reads as data.
      return `${frame}<rect x="${x + 10}" y="${y + 10}" width="34" height="3" fill="${DIM}"/><rect x="${x + 10}" y="${y + h - 34}" width="${(28 + r() * 26).toFixed(1)}" height="20" rx="2" fill="${INK}" opacity=".85"/><rect x="${x + 10}" y="${y + h - 9}" width="${w - 20}" height="3" fill="${RULE}"/>`;
    case 'slider': case 'number_input': case 'select': case 'toggle': case 'button': case 'segmented': {
      const k = x + 14 + r() * (w - 28);
      return `${frame}<path d="M${x + 10} ${y + h / 2}H${x + w - 10}" stroke="${DIM}" stroke-width="2"/><circle cx="${k.toFixed(1)}" cy="${y + h / 2}" r="5" fill="${COPPER}"/>`;
    }
    case 'text': case 'markdown': case 'heading':
      return frame + [0, 1, 2].map(i => `<rect x="${x + 10}" y="${y + 14 + i * 12}" width="${(w - 20) * (i === 2 ? .55 : .9)}" height="3" fill="${DIM}"/>`).join('');
    case 'progress': case 'gauge': case 'indicator':
      return `${frame}<rect x="${x + 10}" y="${y + h / 2 - 4}" width="${w - 20}" height="8" fill="${RULE}"/><rect x="${x + 10}" y="${y + h / 2 - 4}" width="${((w - 20) * (.3 + r() * .6)).toFixed(1)}" height="8" fill="${MOSS}"/>`;
    default:
      return `${frame}<rect x="${x + 10}" y="${y + 10}" width="${w - 20}" height="${h - 20}" fill="none" stroke="${DIM}" stroke-dasharray="3 3"/>`;
  }
}

const LAYOUT = new Set(['grid', 'container', 'tabs', 'section']);

export function cover(info: CoverInfo): string {
  const r = rng(info.title);
  const title = `<text x="24" y="38" fill="${INK}" font-family="var(--font-ui, Schibsted Grotesk Variable, sans-serif)" font-size="20" font-weight="650">${esc(info.title.length > 40 ? `${info.title.slice(0, 39)}…` : info.title)}</text>`;
  const base = `<rect width="620" height="330" fill="var(--graphite-900, #1a1b1e)"/><path d="M24 56H596" stroke="${RULE}"/>`;
  if (!info.componentTypes && !info.sources) {
    // Title-only (legacy) cover: a neutral sheet, no invented structure.
    return `<svg viewBox="0 0 620 330" aria-hidden="true">${base}${title}<polyline points="${Array.from({length: 12}, (_, i) => `${24 + i * 52},${(250 - r() * 120).toFixed(1)}`).join(' ')}" fill="none" stroke="${COPPER}" stroke-width="2"/></svg>`;
  }
  const sources = (info.sources ?? []).slice(0, 4);
  const srcs = sources.map((s, i) => `<g><rect x="24" y="${82 + i * 46}" width="150" height="32" rx="3" fill="var(--graphite-850, #202125)" stroke="${RULE}"/><circle cx="38" cy="${98 + i * 46}" r="3.5" fill="${SLATE}"/><text x="50" y="${102 + i * 46}" fill="${INK}" font-family="var(--font-ui, Schibsted Grotesk Variable, sans-serif)" font-size="12.5">${esc(label(s).slice(0, 18))}</text></g>`).join('');
  // Calculation graph: one dot per node (capped), on a gentle wire from sources to views.
  const n = Math.min(info.nodes ?? 0, 12), cy = 165;
  const nodes = Array.from({length: n}, (_, i) => { const x = 206 + i * (120 / Math.max(1, n - 1 || 1)); const y = cy + (r() - .5) * 70; return {x, y}; });
  const wires = sources.map((_, i) => `<path d="M174 ${98 + i * 46}C190 ${98 + i * 46} 192 ${nodes[0]?.y ?? cy} ${nodes[0]?.x ?? 340} ${nodes[0]?.y ?? cy}" fill="none" stroke="${DIM}" opacity=".6"/>`).join('')
    + nodes.slice(1).map((p, i) => `<path d="M${nodes[i]!.x} ${nodes[i]!.y}L${p.x} ${p.y}" stroke="${DIM}" opacity=".6"/>`).join('')
    + `<path d="M${nodes.at(-1)?.x ?? 174} ${nodes.at(-1)?.y ?? cy}C370 ${nodes.at(-1)?.y ?? cy} 360 ${cy} 376 ${cy}" fill="none" stroke="${COPPER}" opacity=".8"/>`;
  const dots = nodes.map(p => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="var(--graphite-900, #1a1b1e)" stroke="${COPPER}" stroke-width="1.5"/>`).join('');
  // Rendered components: up to six distinct visible types, in a 2×3 proof grid.
  const types = (info.componentTypes ?? []).filter(t => !LAYOUT.has(t)).slice(0, 6);
  const cells = types.map((t, i) => glyph(t, 382 + (i % 2) * 110, 72 + Math.floor(i / 2) * 78, 102, 68, r)).join('');
  const caption = `<text x="24" y="312" fill="${DIM}" font-family="var(--font-ui, Schibsted Grotesk Variable, sans-serif)" font-size="15">${sources.length} source${sources.length === 1 ? '' : 's'} · ${info.nodes ?? 0} calculation${info.nodes === 1 ? '' : 's'} · ${info.components ?? types.length} component${(info.components ?? types.length) === 1 ? '' : 's'}</text>`;
  return `<svg viewBox="0 0 620 330" aria-hidden="true">${base}${title}${wires}${srcs}${dots}${cells}${caption}</svg>`;
}
