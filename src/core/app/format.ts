// Value formatting for the v3 renderer. Upgraded v0.2 apps show the same numbers; other units are
// appended; unavailable values are always "—"; Solana addresses are shortened with the full value on hover.
import {esc, fmt} from '../format.ts';
import type {DatasetCell, FieldSpec} from '../market/values.ts';
import type {Value} from './types.ts';

export function formatNumber(n: number | null | undefined, unit = ''): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (unit === 'USD' || unit === '%' || unit === '') return fmt(n, unit);
  if (unit === '×') return `${fmt(n)}×`;
  return `${fmt(n)} ${unit}`;
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/;
/** "HdngvF…tYD5mo": start and end stay checkable by eye. The middle is visually hidden but stays in the
 *  text, so the DOM text and copy-paste give the full address; the "…" is CSS-generated, never copied. */
export function shortAddress(a: string): string {
  return `<span class="addr" title="${esc(a)}">${esc(a.slice(0, 6))}<span class="addr-mid">${esc(a.slice(6, -6))}</span><span class="addr-end">${esc(a.slice(-6))}</span></span>`;
}

/** One table cell, formatted by its declared field type. Returns escaped HTML. */
export function formatCell(v: DatasetCell | undefined, f: FieldSpec | undefined): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string') {
    if (f?.type === 'timestamp') return esc(v.replace('T', ' ').slice(0, 16));
    return SOLANA_ADDRESS.test(v) ? shortAddress(v) : esc(v);
  }
  if (f?.type === 'timestamp') return esc(new Date(v).toISOString().slice(0, 16).replace('T', ' '));
  return esc(formatNumber(v, f?.unit ?? ''));
}

/** Escaped display text for a scalar port value. */
export function formatValue(v: Value | undefined): string {
  if (!v) return '—';
  if (v.kind === 'number') return esc(formatNumber(v.value, v.unit));
  if (v.kind === 'boolean') return v.value === null ? '—' : v.value ? 'Yes' : 'No';
  if (v.kind === 'text') return v.value === null ? '—' : esc(v.value);
  return '—';
}
