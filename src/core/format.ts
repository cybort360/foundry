/** HTML escaping and number formatting shared by every renderer. */
const entities: Record<string, string> = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
export const esc = (x: unknown): string => String(x ?? '').replace(/[&<>"']/g, c => entities[c] ?? c);

/** The v0.2 formatter, kept byte-for-byte for the v0.2 renderer (the golden compatibility suite checks it). */
export const fmtV02 = (n: number | null | undefined, unit = ''): string => {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (unit === '%') return `${n.toFixed(2)}%`;
  if (unit === 'USD') return `$${Intl.NumberFormat('en-US', {notation: Math.abs(n) >= 1e6 ? 'compact' : 'standard', maximumFractionDigits: Math.abs(n) < 1 ? 8 : 2}).format(n)}`;
  return Intl.NumberFormat('en-US', {maximumFractionDigits: 2}).format(n);
};

export const fmt = (n: number | null | undefined, unit = ''): string => {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (unit === '%') return `${n.toFixed(2)}%`;
  // Fractional amounts show both cents digits ($204,446.80, not $204,446.8); whole dollars stay as
  // v0.2 showed them ($449,709); compact millions stay short ($2.67M).
  if (unit === 'USD') return `$${Intl.NumberFormat('en-US', Math.abs(n) >= 1e6 ? {notation: 'compact', maximumFractionDigits: 2}
    : {minimumFractionDigits: Math.abs(n) >= 1 && !Number.isInteger(n) ? 2 : 0, maximumFractionDigits: Math.abs(n) < 1 ? 8 : 2}).format(n)}`;
  // A small non-zero value keeps 4 significant digits: a 0.00074 token price must never read as 0.
  if (n !== 0 && Math.abs(n) < 1) return Intl.NumberFormat('en-US', {maximumSignificantDigits: 4}).format(n);
  return Intl.NumberFormat('en-US', {maximumFractionDigits: 2}).format(n);
};
