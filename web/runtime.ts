// Browser entry for /runtime.js: mounts an application into the DOM. Execution happens in the
// isomorphic core; this module only owns DOM concerns (mounting, input controls, teardown).
import {runSpec, renderViewsHtml, type RunResult, type SnapshotInput} from '../src/core/runtime/index.ts';
import type {InputDef} from '../src/core/spec/index.ts';
import type {Cell} from '../src/core/types.ts';
import {esc} from '../src/core/format.ts';

/** v0.2 API: render `spec` with `snapshot` into `el`. Returns a disposer. */
export function renderApp(el: HTMLElement, spec: unknown, snapshot: SnapshotInput, inputs?: Record<string, unknown>): () => void {
  el.innerHTML = renderViewsHtml(runSpec(spec, snapshot, inputs).result);
  return () => {};
}

/** Runs and renders, returning the result model for provenance displays. */
export function mountApp(el: HTMLElement, spec: unknown, snapshots: SnapshotInput, inputs?: Record<string, unknown>): RunResult {
  const {result} = runSpec(spec, snapshots, inputs);
  el.innerHTML = renderViewsHtml(result);
  return result;
}

/** Renders user-input controls; `onChange` receives the full set of current values. */
export function renderInputs(el: HTMLElement, defs: InputDef[], values: Record<string, Cell>, onChange: (values: Record<string, Cell>) => void): void {
  if (!defs.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="toolbar inputs" role="group" aria-label="Application inputs">${defs.map(d => {
    const id = `input-${esc(d.id)}`;
    if (d.kind === 'number') return `<label for="${id}">${esc(d.label)}<input id="${id}" data-input="${esc(d.id)}" type="number" value="${esc(values[d.id])}" ${d.min !== undefined ? `min="${d.min}"` : ''} ${d.max !== undefined ? `max="${d.max}"` : ''} step="${d.step ?? 'any'}"></label>`;
    if (d.kind === 'toggle') return `<label class="check" for="${id}"><input id="${id}" data-input="${esc(d.id)}" type="checkbox" ${values[d.id] ? 'checked' : ''}> ${esc(d.label)}</label>`;
    return `<label for="${id}">${esc(d.label)}<select id="${id}" data-input="${esc(d.id)}">${d.options.map(o => `<option value="${esc(o.value)}" ${o.value === values[d.id] ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
  }).join('')}</div>`;
  const current = {...values};
  el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-input]').forEach(control => {
    control.addEventListener('change', () => {
      const key = control.dataset.input!;
      current[key] = control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control instanceof HTMLInputElement && control.type === 'number' ? control.valueAsNumber : control.value;
      onChange({...current});
    });
  });
}

export type {RunResult};
