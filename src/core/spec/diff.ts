/** Canonical JSON (sorted keys, no whitespace): the input to publication content hashes. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export interface SpecChange { path: string; change: 'added' | 'removed' | 'changed'; before?: unknown; after?: unknown }

/**
 * Structural diff between two specifications. Arrays of objects with an `id` are matched by id
 * (so reordering or inserting a node reads as one change), other arrays by position.
 */
export function diffSpecs(before: unknown, after: unknown, path = ''): SpecChange[] {
  if (canonicalJson(before) === canonicalJson(after)) return [];
  const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  if (Array.isArray(before) && Array.isArray(after)) {
    const keyed = (a: unknown[]) => a.every(x => isObj(x) && typeof x.id === 'string');
    if (keyed(before) && keyed(after)) {
      const map = (a: unknown[]) => new Map(a.map(x => [(x as {id: string}).id, x]));
      const b = map(before), a = map(after), out: SpecChange[] = [];
      for (const [id, x] of b) out.push(...(a.has(id) ? diffSpecs(x, a.get(id), `${path}[${id}]`) : [{path: `${path}[${id}]`, change: 'removed' as const, before: x}]));
      for (const [id, x] of a) if (!b.has(id)) out.push({path: `${path}[${id}]`, change: 'added', after: x});
      return out;
    }
    const out: SpecChange[] = [];
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      if (i >= before.length) out.push({path: `${path}[${i}]`, change: 'added', after: after[i]});
      else if (i >= after.length) out.push({path: `${path}[${i}]`, change: 'removed', before: before[i]});
      else out.push(...diffSpecs(before[i], after[i], `${path}[${i}]`));
    }
    return out;
  }
  if (isObj(before) && isObj(after)) {
    const out: SpecChange[] = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const p = path ? `${path}.${k}` : k;
      if (!(k in after)) out.push({path: p, change: 'removed', before: before[k]});
      else if (!(k in before)) out.push({path: p, change: 'added', after: after[k]});
      else out.push(...diffSpecs(before[k], after[k], p));
    }
    return out;
  }
  return [{path: path || '(root)', change: 'changed', before, after}];
}
