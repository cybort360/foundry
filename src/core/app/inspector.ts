// Execution inspector: evaluation order, each node's inputs and outputs, calculation errors, data
// provenance, durations, source freshness and the last recomputation. Rendered as escaped HTML.
import {esc} from '../format.ts';
import type {CompiledApp, ResolvedBinding} from './compile.ts';
import {summarize, type Session} from './session.ts';
import {describeType} from './types.ts';

const bindingText = (b: ResolvedBinding) => b.kind === 'node' ? `${b.node}${b.port ? `.${b.port}` : ''}` : b.kind === 'var' ? `$${b.var}` : JSON.stringify(b.value.kind === 'number' || b.value.kind === 'text' || b.value.kind === 'boolean' ? b.value.value : null);
const age = (iso: string | null | undefined, now: number) => { if (!iso) return 'n/a'; const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000)); return s < 120 ? `${s} s ago` : s < 7200 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
const ms = (x: number) => x < 1 ? `${x.toFixed(2)} ms` : `${x.toFixed(1)} ms`;

export interface InspectorRow {
  order: number; id: string; type: string; category: string; status: string; ms: number; runs: number; recomputed: boolean;
  inputs: {port: string; from: string; value: string}[]; outputs: {port: string; type: string; value: string}[];
  vars: string[]; error: string | null;
  provenance: {provider: string; endpoint: string; mode: string; retrievedAt: string | null; freshness: string; rows?: number; note?: string} | null;
}

export function inspect(session: Session): {pass: ReturnType<Session['lastPass']>; rows: InspectorRow[]; stats: ReturnType<Session['stats']>; app: CompiledApp['stats']} {
  const {app} = session, last = session.lastPass(), recomputed = new Set(last.recomputed);
  const rows = app.order.map((id, i): InspectorRow => {
    const n = app.nodes.get(id)!, r = session.node(id)!;
    const inputs = Object.entries(n.inputs).flatMap(([port, b]) => (Array.isArray(b) ? b : [b]).map((x, k) => ({port: Array.isArray(b) ? `${port}[${k}]` : port, from: bindingText(x), value: summarize(session.value(x))})));
    return {
      order: i + 1, id, type: n.type.type, category: n.type.category, status: r.status, ms: r.ms, runs: r.runs, recomputed: recomputed.has(id),
      inputs, outputs: Object.entries(n.outputs).map(([port, t]) => ({port, type: describeType(t), value: summarize(r.outputs[port])})),
      vars: n.vars, error: r.error,
      provenance: r.provenance ? {provider: r.provenance.provider, endpoint: r.provenance.endpoint, mode: r.provenance.mode, retrievedAt: r.provenance.retrievedAt, freshness: r.provenance.freshness, ...(r.provenance.rows !== undefined ? {rows: r.provenance.rows} : {}), ...(r.provenance.note ? {note: r.provenance.note} : {})} : null,
    };
  });
  return {pass: last, rows, stats: session.stats(), app: app.stats};
}

export function inspectorHtml(session: Session, now = Date.now()): string {
  const {pass, rows, stats, app} = inspect(session);
  const total = rows.reduce((a, r) => a + (r.recomputed ? r.ms : 0), 0);
  const head = `<div class="row between"><div><b>Pass ${pass.pass}</b> · ${esc(pass.reason)} · recomputed <b data-testid="recomputed-count">${pass.recomputed.length}</b> of ${rows.length} nodes · ${ms(total)} computing${pass.timedOut ? ' · <span class="bad">time limit reached</span>' : ''}</div><small class="muted">${app.nodes} nodes · depth ${app.graphDepth} · ${app.components} components · ${stats.discarded} stale responses discarded</small></div>`;
  const body = rows.map(r => `<tr class="${r.recomputed ? 'recomputed' : ''}" data-inspect="${esc(r.id)}"><td>${r.order}</td><td><code>${esc(r.id)}</code><br><small>${esc(r.type)}</small></td><td><span class="status ${esc(r.status)}">${esc(r.status)}</span>${r.recomputed ? ' <small class="accent">↻</small>' : ''}</td><td>${r.inputs.map(x => `<div><small>${esc(x.port)} ← <code>${esc(x.from)}</code></small><br>${esc(x.value)}</div>`).join('') || (r.vars.length ? `<small>${r.vars.map(v => `$${esc(v)}`).join(', ')}</small>` : '<small class="muted">—</small>')}</td><td>${r.error ? `<span class="bad">${esc(r.error)}</span>` : r.outputs.map(o => `<div><small>${esc(o.port)}: ${esc(o.type)}</small><br>${esc(o.value)}</div>`).join('')}</td><td>${ms(r.ms)}<br><small>${r.runs} run${r.runs === 1 ? '' : 's'}</small></td><td>${r.provenance ? `<small>${esc(r.provenance.provider)} · <code>${esc(r.provenance.endpoint)}</code><br>${esc(r.provenance.mode)} · <span class="fresh ${esc(r.provenance.freshness)}">${esc(r.provenance.freshness)}</span> · ${esc(age(r.provenance.retrievedAt, now))}${r.provenance.rows !== undefined ? ` · ${r.provenance.rows} rows` : ''}</small>${r.provenance.note ? `<br><small class="muted">${esc(r.provenance.note)}</small>` : ''}` : '<small class="muted">computed</small>'}</td></tr>`).join('');
  return `<div class="inspector stack">${head}<div class="tablewrap"><table><thead><tr><th>#</th><th>Node</th><th>Status</th><th>Inputs</th><th>Outputs</th><th>Time</th><th>Provenance &amp; freshness</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}
