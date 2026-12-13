// Dependency-free SVG charts. Every label passes through `esc`; numbers are formatted with units.
// Charts render only what the data contains: candlesticks require genuine OHLC candles, gaps in a
// series break the line instead of being interpolated, and empty inputs show an explicit message.
import {esc} from '../format.ts';
import type {OhlcvSeries, SeriesPoint} from '../market/values.ts';
import {formatNumber} from './format.ts';

const W = 640, H = 240, L = 86, R = 14, T = 14, B = 30;
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const span = (lo: number, hi: number): [number, number] => lo === hi ? [lo - (Math.abs(lo) || 1) * 0.05, hi + (Math.abs(hi) || 1) * 0.05] : [lo, hi];

export interface LineSeries { label: string; points: readonly SeriesPoint[]; unit: string }

/** Line or area chart of one or more series sharing an x (time or number) axis. */
export function lineChart(list: readonly LineSeries[], opts: {area?: boolean; time?: boolean; xUnit?: string} = {}): string {
  const all = list.flatMap(s => s.points.filter(p => p[1] !== null) as [number, number][]);
  if (!all.length) return '<div class="empty">No data points to chart</div>';
  const [x0, x1] = span(Math.min(...all.map(p => p[0])), Math.max(...all.map(p => p[0])));
  const [y0raw, y1raw] = span(Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[1])));
  const y0 = opts.area ? Math.min(0, y0raw) : y0raw, y1 = opts.area ? Math.max(0, y1raw) : y1raw;
  const sx = (x: number) => L + (x - x0) / (x1 - x0) * (W - L - R), sy = (y: number) => H - B - (y - y0) / (y1 - y0) * (H - T - B);
  const unit = list[0]!.unit;
  const paths = list.map((s, i) => {
    // Split at gaps (null values) so missing observations are never bridged.
    const segs: [number, number][][] = [[]];
    for (const [t, v] of s.points) { if (v === null) { if (segs.at(-1)!.length) segs.push([]); } else segs.at(-1)!.push([t, v]); }
    return segs.filter(g => g.length).map(g => {
      const d = g.map(([t, v], k) => `${k ? 'L' : 'M'}${sx(t).toFixed(1)} ${sy(v).toFixed(1)}`).join('');
      const fill = opts.area ? `<path class="area s${i}" d="${d}L${sx(g.at(-1)![0]).toFixed(1)} ${sy(Math.max(y0, Math.min(0, y1))).toFixed(1)}L${sx(g[0]![0]).toFixed(1)} ${sy(Math.max(y0, Math.min(0, y1))).toFixed(1)}Z"/>` : '';
      return `${fill}<path class="line s${i}" d="${d}"/>`;
    }).join('');
  }).join('');
  const xLabel = (x: number) => opts.time ? day(x) : formatNumber(x, opts.xUnit ?? '');
  const lastPoints = list.map((s, i) => { const p = [...s.points].reverse().find(q => q[1] !== null); return p ? `<circle class="dot s${i}" r="3" cx="${sx(p[0]).toFixed(1)}" cy="${sy(p[1]!).toFixed(1)}"><title>${esc(`${s.label}: ${formatNumber(p[1], s.unit)} at ${xLabel(p[0])}`)}</title></circle>` : ''; }).join('');
  const legend = list.length > 1 ? `<figcaption class="legend">${list.map((s, i) => `<span><i class="s${i}"></i>${esc(s.label)}</span>`).join('')}</figcaption>` : '';
  const label = `${list.map(s => s.label).join(', ')}: ${all.length} points from ${xLabel(x0)} to ${xLabel(x1)}, range ${formatNumber(y0raw, unit)} to ${formatNumber(y1raw, unit)}`;
  return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"><path class="axis" d="M${L} ${T}V${H - B}H${W - R}"/><text class="tick" x="${L - 6}" y="${T + 8}" text-anchor="end">${esc(formatNumber(y1raw, unit))}</text><text class="tick" x="${L - 6}" y="${H - B}" text-anchor="end">${esc(formatNumber(y0raw, unit))}</text><text class="tick" x="${L}" y="${H - 10}">${esc(xLabel(x0))}</text><text class="tick" x="${W - R}" y="${H - 10}" text-anchor="end">${esc(xLabel(x1))}</text>${paths}${lastPoints}</svg>${legend}</figure>`;
}

/** Candlestick chart. Accepts only genuine OHLC candles. */
export function candleChart(o: OhlcvSeries): string {
  type Full = {t: number; open: number; high: number; low: number; close: number};
  const cs = o.candles.filter((c): c is typeof c & Full => c.open !== null && c.high !== null && c.low !== null && c.close !== null);
  if (!cs.length) return '<div class="empty">No complete candles in this window</div>';
  const [y0, y1] = span(Math.min(...cs.map(c => c.low)), Math.max(...cs.map(c => c.high)));
  const step = (W - L - R) / cs.length, bw = Math.max(1, Math.min(12, step * 0.7));
  const sy = (y: number) => H - B - (y - y0) / (y1 - y0) * (H - T - B);
  const body = cs.map((c, i) => {
    const x = L + step * (i + 0.5), up = c.close >= c.open;
    return `<g class="candle ${up ? 'up' : 'down'}"><title>${esc(`${new Date(c.t).toISOString().slice(0, 16).replace('T', ' ')} UTC · O ${formatNumber(c.open, o.unit)} H ${formatNumber(c.high, o.unit)} L ${formatNumber(c.low, o.unit)} C ${formatNumber(c.close, o.unit)}`)}</title><path d="M${x.toFixed(1)} ${sy(c.high).toFixed(1)}V${sy(c.low).toFixed(1)}"/><rect x="${(x - bw / 2).toFixed(1)}" y="${sy(Math.max(c.open, c.close)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, Math.abs(sy(c.open) - sy(c.close))).toFixed(1)}"/></g>`;
  }).join('');
  return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${cs.length} ${o.interval} candles from ${day(cs[0]!.t)} to ${day(cs.at(-1)!.t)}, low ${formatNumber(y0, o.unit)}, high ${formatNumber(y1, o.unit)}`)}"><path class="axis" d="M${L} ${T}V${H - B}H${W - R}"/><text class="tick" x="${L - 6}" y="${T + 8}" text-anchor="end">${esc(formatNumber(y1, o.unit))}</text><text class="tick" x="${L - 6}" y="${H - B}" text-anchor="end">${esc(formatNumber(y0, o.unit))}</text><text class="tick" x="${L}" y="${H - 10}">${esc(day(cs[0]!.t))}</text><text class="tick" x="${W - R}" y="${H - 10}" text-anchor="end">${esc(day(cs.at(-1)!.t))}</text>${body}</svg><figcaption class="muted tiny">${cs.length} candles${o.candles.length > cs.length ? ` (${o.candles.length - cs.length} incomplete omitted)` : ''} · ${esc(o.interval)} · open, high, low, close${o.candles.some(c => c.volume !== null) ? ', volume' : ' (no volume from this endpoint)'}</figcaption></figure>`;
}

export interface BarRow { label: string; value: number | null }
/** Horizontal bars (the v0.2 chart style); negative values are drawn in the negative colour. */
export function barChart(rows: readonly BarRow[], unit: string): string {
  if (!rows.length) return '<div class="empty">No matching rows</div>';
  const max = Math.max(...rows.map(r => Math.abs(r.value ?? 0)), 1e-12);
  const values = rows.map(r => formatNumber(r.value, unit));
  // Every value column is as wide as the longest value (monospace), so all bars start and end in line.
  const width = Math.max(...values.map(v => v.length));
  // The name column is as wide as the longest name (CSS caps it at 40% and lets longer names wrap), so short
  // names like "Punch / SOL" do not leave a third of the card empty before the bars start.
  const labelWidth = Math.min(Math.max(...rows.map(r => r.label.length)), 48);
  return `<div class="bars" style="--val-ch:${width};--label-ch:${labelWidth}">${rows.map((r, i) => `<div class="chartrow"><span>${esc(r.label)}</span><div class="track"><div class="bar ${(r.value ?? 0) < 0 ? 'negative' : ''}" style="width:${(Math.abs(r.value ?? 0) / max * 100).toFixed(2)}%"></div></div><span>${esc(values[i])}</span></div>`).join('')}</div>`;
}

export interface ScatterPoint { label: string; x: number; y: number }
export function scatterChart(points: readonly ScatterPoint[], x: {label: string; unit: string}, y: {label: string; unit: string}, omitted: number): string {
  if (!points.length) return '<div class="empty">No rows have both values</div>';
  const SW = 560, SH = 260, P = 44;
  const [x0, x1] = span(Math.min(...points.map(p => p.x)), Math.max(...points.map(p => p.x))), [y0, y1] = span(Math.min(...points.map(p => p.y)), Math.max(...points.map(p => p.y)));
  const sx = (v: number) => P + (v - x0) / (x1 - x0) * (SW - 2 * P), sy = (v: number) => SH - P - (v - y0) / (y1 - y0) * (SH - 2 * P);
  const dots = points.map(p => `<g><circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="5" class="dot"><title>${esc(`${p.label}: ${formatNumber(p.x, x.unit)}, ${formatNumber(p.y, y.unit)}`)}</title></circle><text x="${(sx(p.x) + (sx(p.x) > SW / 2 ? -7 : 7)).toFixed(1)}" y="${(sy(p.y) - 7).toFixed(1)}" class="dotlabel"${sx(p.x) > SW / 2 ? ' text-anchor="end"' : ''}>${esc(p.label)}</text></g>`).join('');
  return `<figure class="scatter"><svg viewBox="0 0 ${SW} ${SH}" role="img" aria-label="${esc(`${y.label} versus ${x.label}, ${points.length} points`)}"><path d="M${P} ${P / 2}V${SH - P}H${SW - P / 2}" class="axis" fill="none"/><text x="${SW / 2}" y="${SH - 8}" class="axislabel" text-anchor="middle">${esc(x.label)}</text><text x="12" y="${SH / 2}" class="axislabel" text-anchor="middle" transform="rotate(-90 12 ${SH / 2})">${esc(y.label)}</text><text x="${P}" y="${SH - P + 16}" class="tick">${esc(formatNumber(x0, x.unit))}</text><text x="${SW - P}" y="${SH - P + 16}" class="tick" text-anchor="end">${esc(formatNumber(x1, x.unit))}</text><text x="${P - 4}" y="${SH - P}" class="tick" text-anchor="end">${esc(formatNumber(y0, y.unit))}</text><text x="${P - 4}" y="${P / 2 + 8}" class="tick" text-anchor="end">${esc(formatNumber(y1, y.unit))}</text>${dots}</svg>${omitted ? `<figcaption class="muted">${omitted} row(s) without both values omitted.</figcaption>` : ''}</figure>`;
}
