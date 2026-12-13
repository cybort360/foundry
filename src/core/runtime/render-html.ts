// String renderer for run results. Isomorphic (no DOM access) so it is testable in Node and safe:
// every interpolated value passes through `esc` or `fmt`. For specs upgraded from v1 the output is
// byte-identical to v0.2 (tests/regression/golden.test.ts).
import {esc, fmtV02 as fmt} from '../format.ts';
import type {Cell} from '../types.ts';
import type {RunResult, ViewResult} from './execute.ts';

const cell = (v: Cell | undefined, unit: string) => typeof v === 'number' || v === null || v === undefined ? fmt(v ?? null, unit) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : esc(v);
const signed = (field: string, unit: string) => field === 'change' || (unit === '%' && field !== 'range');

function body(v: ViewResult): string {
  switch (v.kind) {
    case 'metric':
      return `<div class="metric">${typeof v.value === 'number' || v.value === null ? fmt(v.value, v.unit) : esc(cell(v.value, ''))}</div><small>${esc(v.caption)}</small>`;
    case 'text':
      return `<p class="muted">${esc(v.body)}</p>`;
    case 'chart':
      return v.rows.length ? v.rows.map(r => `<div class="chartrow"><span>${esc(r.name)}</span><div class="track"><div class="bar ${(r.value ?? 0) < 0 ? 'negative' : ''}" style="width:${Math.abs(r.value ?? 0) / v.scaleMax * 100}%"></div></div><span>${fmt(r.value, v.unit)}</span></div>`).join('') : '<div class="empty">No matching rows</div>';
    case 'table':
      return `<div class="tablewrap"><table><thead><tr>${v.columns.map(c => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${v.rows.map(r => `<tr>${v.columns.map(c => {
        const x = r[c.field];
        return signed(c.field, c.unit) ? `<td class="${typeof x === 'number' && x < 0 ? 'bad' : 'good'}">${cell(x, c.unit)}</td>` : `<td>${cell(x, c.unit)}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table>${v.rows.length ? '' : '<p class="muted">No matching markets.</p>'}</div>`;
    case 'scatter':
      return scatter(v);
  }
}

/** Dependency-free SVG scatter plot with accessible labels and a text fallback summary. */
function scatter(v: Extract<ViewResult, {kind: 'scatter'}>): string {
  if (!v.points.length) return '<div class="empty">No markets have both values</div>';
  const W = 560, H = 260, P = 44;
  const xs = v.points.map(p => p.x), ys = v.points.map(p => p.y);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)], [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const sx = (x: number) => P + (x1 === x0 ? 0.5 : (x - x0) / (x1 - x0)) * (W - 2 * P);
  const sy = (y: number) => H - P + (y1 === y0 ? -0.5 : -(y - y0) / (y1 - y0)) * (H - 2 * P);
  const dots = v.points.map(p => `<g><circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="5" class="dot"><title>${esc(p.name)}: ${esc(fmt(p.x, v.x.unit))}, ${esc(fmt(p.y, v.y.unit))}</title></circle><text x="${(sx(p.x) + (sx(p.x) > W / 2 ? -7 : 7)).toFixed(1)}" y="${(sy(p.y) - 7).toFixed(1)}" class="dotlabel"${sx(p.x) > W / 2 ? ' text-anchor="end"' : ''}>${esc(p.name)}</text></g>`).join('');
  return `<figure class="scatter"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${v.y.label} versus ${v.x.label}`)}"><path d="M${P} ${P / 2}V${H - P}H${W - P / 2}" class="axis" fill="none"/><text x="${W / 2}" y="${H - 8}" class="axislabel" text-anchor="middle">${esc(v.x.label)}</text><text x="12" y="${H / 2}" class="axislabel" text-anchor="middle" transform="rotate(-90 12 ${H / 2})">${esc(v.y.label)}</text><text x="${P}" y="${H - P + 16}" class="tick">${esc(fmt(x0, v.x.unit))}</text><text x="${W - P}" y="${H - P + 16}" class="tick" text-anchor="end">${esc(fmt(x1, v.x.unit))}</text><text x="${P - 4}" y="${H - P}" class="tick" text-anchor="end">${esc(fmt(y0, v.y.unit))}</text><text x="${P - 4}" y="${P / 2 + 8}" class="tick" text-anchor="end">${esc(fmt(y1, v.y.unit))}</text>${dots}</svg>${v.omitted ? `<figcaption class="muted">${v.omitted} market(s) without both values omitted.</figcaption>` : ''}</figure>`;
}

export function renderViewsHtml(result: RunResult): string {
  const panels = result.views.map(v => `<section class="panel ${v.wide ? 'wide' : ''}"><h3>${esc(v.title)}</h3><div style="margin-top:12px">${body(v)}</div></section>`).join('');
  const foot = result.primary ? `${result.primary.matched} of ${result.primary.total} markets match · ` : '';
  return `<div class="appgrid">${panels}</div><div class="foot">${foot}${esc(result.provider)} · Missing values shown as —.</div>`;
}
