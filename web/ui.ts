// Browser entry for /ui.js (v0.2 module URL) and shared DOM helpers.
export {esc, fmt} from '../src/core/format.ts';

/** Accent swatches per application theme (paper surface). The design system tunes each per surface. */
export const ACCENTS: Record<string, string> = {amber: '#985a1c', violet: '#66508f', mint: '#3b6f5c', blue: '#3a5f88'};

/** Applies a specification's creator-controlled appearance (accent theme and surface) to an element. */
export function applyAppearance(el: HTMLElement, spec: {theme?: string; layout?: {surface?: string}}, fallback = 'amber'): void {
  el.dataset.theme = spec.theme && spec.theme in ACCENTS ? spec.theme : fallback;
  el.dataset.surface = spec.layout?.surface === 'graphite' ? 'graphite' : 'paper';
  el.style.removeProperty('--accent');
}

export function $(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Missing element ${selector}`);
  return el;
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): (...a: A) => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/** Keep provider details available while giving viewers an explicit recovery path. */
export function showDataError(el: HTMLElement, detail: string | null | undefined, actions: {retry(): void; useDemo?(): void; editHref?: string; message?: string}): void {
  el.className = 'notice error';
  el.replaceChildren();
  const message = document.createElement('p');
  message.textContent = actions.message ?? 'This application failed to load data. Retry the request or review the source settings.';
  el.append(message);
  const row = document.createElement('div');
  row.className = 'row recovery-actions';
  const button = (label: string, action: () => void) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'secondary small'; b.textContent = label;
    b.addEventListener('click', () => { b.disabled = true; action(); }); row.append(b);
  };
  button('Retry', actions.retry);
  if (actions.useDemo) button('Use synthetic data', actions.useDemo);
  if (actions.editHref) {
    const link = document.createElement('a'); link.href = actions.editHref; link.className = 'button secondary small'; link.textContent = 'Review in Studio'; row.append(link);
  }
  el.append(row);
  if (detail) {
    const details = document.createElement('details'), summary = document.createElement('summary'), text = document.createElement('p');
    summary.textContent = 'Error details'; text.textContent = detail; details.append(summary, text); el.append(details);
  }
}

/**
 * When any source was served from the last stored response (the provider could not be reached and
 * the dataset allows labelled stale data), the status line says so, with the oldest retrieval time.
 * Returns null when every source is fresh or synthetic.
 */
export function staleStatus(prov: {freshness: string; retrievedAt: string | null}[]): string | null {
  const stale = prov.filter(p => p.freshness === 'stale');
  if (!stale.length) return null;
  const oldest = stale.map(p => p.retrievedAt).filter((x): x is string => !!x).sort()[0];
  return `Showing stored data for ${stale.length} source${stale.length === 1 ? '' : 's'}: the provider could not be reached${oldest ? `. Oldest retrieved ${oldest.replace('T', ' ').slice(0, 16)} UTC` : ''}.`;
}
