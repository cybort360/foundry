// Declarative configuration parameters. One descriptor list per node or component type drives
// validation (here), the builder's forms (web/app-builder.ts) and the documentation table.
import {EXPR_LIMITS} from '../expr/ast.ts';

export type ParamKind =
  | 'number' | 'int' | 'text' | 'enum' | 'bool'
  /** Allowlisted expression source (parsed and type-checked by the compiler). */
  | 'expr'
  /** One field name of the table on `of` (an input port). */
  | 'field'
  /** List of field names of the table on `of`. */
  | 'fields'
  /** Value that may be bound to a state variable with "$name" (data request parameters). */
  | 'bindable'
  /** Creator-provided rows for static datasets. */
  | 'rows'
  /** Field declarations for static datasets. */
  | 'schema'
  /** List of numbers (weights). */
  | 'numbers'
  /** Options for a selector control: [{value, label}]. */
  | 'options';

export interface ParamDesc {
  readonly name: string;
  readonly label: string;
  readonly kind: ParamKind;
  readonly required?: boolean;
  readonly default?: unknown;
  readonly min?: number;
  readonly max?: number;
  readonly options?: readonly string[];
  /** Input port whose table schema `field`/`fields` refer to. */
  readonly of?: string;
  /** For `field`: only numeric fields. */
  readonly numeric?: boolean;
  /** Expression context: row (per-row, fields in scope) or scalar. */
  readonly scope?: 'row' | 'scalar';
  readonly maxItems?: number;
  readonly help?: string;
}

export interface ParamIssue { param: string; message: string }

const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const BINDING = /^\$[A-Za-z][A-Za-z0-9_]{0,31}$/;
export const isBinding = (v: unknown): v is string => typeof v === 'string' && BINDING.test(v);
const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Validates `raw` against descriptors. Unknown keys are rejected (no hidden behaviour), defaults are
 * applied, every string and list is bounded. Returns the normalized config and every issue found.
 */
export function validateParams(descs: readonly ParamDesc[], raw: unknown): {config: Record<string, unknown>; issues: ParamIssue[]} {
  const issues: ParamIssue[] = [];
  const config: Record<string, unknown> = {};
  const given = raw === undefined ? {} : raw;
  if (!isPlain(given)) return {config, issues: [{param: '', message: 'Configuration must be an object'}]};
  for (const k of Object.keys(given)) if (!descs.some(d => d.name === k)) issues.push({param: k, message: `Unknown setting "${k}"`});
  for (const d of descs) {
    let v = given[d.name];
    if (v === undefined || v === null || v === '') {
      if (d.default !== undefined) { config[d.name] = structuredClone(d.default); continue; }
      if (d.required) issues.push({param: d.name, message: `${d.label} is required`});
      continue;
    }
    const bad = (m: string) => issues.push({param: d.name, message: `${d.label}: ${m}`});
    switch (d.kind) {
      case 'number': case 'int': {
        if (typeof v !== 'number' || !Number.isFinite(v)) { bad('must be a number'); continue; }
        if (d.kind === 'int' && !Number.isInteger(v)) { bad('must be a whole number'); continue; }
        if (d.min !== undefined && v < d.min) { bad(`must be at least ${d.min}`); continue; }
        if (d.max !== undefined && v > d.max) { bad(`must be at most ${d.max}`); continue; }
        break;
      }
      case 'text': if (typeof v !== 'string' || v.length > (d.max ?? 200)) { bad(`must be text up to ${d.max ?? 200} characters`); continue; } break;
      case 'enum': if (typeof v !== 'string' || !d.options!.includes(v)) { bad(`must be one of ${d.options!.join(', ')}`); continue; } break;
      case 'bool': if (typeof v !== 'boolean') { bad('must be true or false'); continue; } break;
      case 'expr': if (typeof v !== 'string' || !v.trim() || v.length > EXPR_LIMITS.maxLength) { bad(`must be a formula up to ${EXPR_LIMITS.maxLength} characters`); continue; } v = v.trim(); break;
      case 'field': if (typeof v !== 'string' || !IDENT.test(v)) { bad('must be a field name'); continue; } break;
      case 'fields': if (!Array.isArray(v) || v.length > (d.maxItems ?? 20) || !v.every(x => typeof x === 'string' && IDENT.test(x))) { bad(`must be a list of up to ${d.maxItems ?? 20} field names`); continue; } break;
      case 'numbers': if (!Array.isArray(v) || v.length > (d.maxItems ?? 20) || !v.every(x => typeof x === 'number' && Number.isFinite(x))) { bad(`must be a list of up to ${d.maxItems ?? 20} numbers`); continue; } break;
      case 'bindable':
        if (!(typeof v === 'number' && Number.isFinite(v)) && !(typeof v === 'string' && v.length <= 120)) { bad('must be a value or a $variable'); continue; }
        if (typeof v === 'string' && v.startsWith('$') && !isBinding(v)) { bad('invalid variable reference'); continue; }
        break;
      case 'options':
        if (!Array.isArray(v) || !v.length || v.length > (d.maxItems ?? 24) || !v.every(o => isPlain(o) && typeof o.value === 'string' && o.value.length <= 100 && typeof o.label === 'string' && o.label.length <= 80)) { bad(`must list 1–${d.maxItems ?? 24} options with value and label`); continue; }
        v = v.map(o => ({value: (o as {value: string}).value, label: (o as {label: string}).label}));
        break;
      case 'schema':
        if (!Array.isArray(v) || !v.length || v.length > (d.maxItems ?? 12) || !v.every(f => isPlain(f) && typeof f.name === 'string' && IDENT.test(f.name) && typeof f.label === 'string' && f.label.length <= 60 && ['money', 'percentage', 'ratio', 'quantity', 'text', 'boolean', 'timestamp'].includes(f.type as string))) { bad(`must declare 1–${d.maxItems ?? 12} fields with name, label and type`); continue; }
        v = v.map(f => { const x = f as {name: string; label: string; type: string; unit?: unknown}; return {name: x.name, label: x.label, type: x.type, unit: typeof x.unit === 'string' ? x.unit.slice(0, 12) : ''}; });
        break;
      case 'rows':
        if (!Array.isArray(v) || v.length > (d.maxItems ?? 500) || !v.every(r => isPlain(r) && Object.keys(r).length <= 12 && Object.values(r).every(c => c === null || typeof c === 'boolean' || (typeof c === 'number' && Number.isFinite(c)) || (typeof c === 'string' && c.length <= 200)))) { bad(`must be up to ${d.maxItems ?? 500} rows of plain values`); continue; }
        break;
    }
    config[d.name] = v;
  }
  return {config, issues};
}
