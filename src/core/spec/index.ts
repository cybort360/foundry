import {parseWith, SpecError} from './common.ts';
import {specV1, type SpecV1} from './v1.ts';
import {specV2, type SpecV2, type NodeDef, type ViewDef} from './v2.ts';

export {SpecError, THEMES, type Theme} from './common.ts';
export {specV1, type SpecV1, type WidgetV1} from './v1.ts';
export * from './v2.ts';
export {canonicalJson, diffSpecs, type SpecChange} from './diff.ts';
export {fromConditions, toConditions, CONDITION_OPS, type Condition, type ConditionOp} from './conditions.ts';

export type AnySpec = SpecV1 | SpecV2;
export const SPEC_VERSIONS = [1, 2] as const;
export const isV2 = (s: AnySpec): s is SpecV2 => (s as SpecV2).version === 2;
export const specVersion = (s: AnySpec): 1 | 2 => isV2(s) ? 2 : 1;

/**
 * Validates a v1 (v0.2) or v2 specification. A v1 spec returns exactly the v0.2 output: same key
 * order, trimmed text, unknown keys removed. Throws SpecError (an Error) on failure.
 */
export function validateSpec(s: unknown): AnySpec {
  if (s && typeof s === 'object' && (s as {version?: unknown}).version !== undefined) {
    if ((s as {version?: unknown}).version !== 2) throw new SpecError([{path: 'version', message: 'Unsupported specification version'}]);
    return parseWith(specV2, s);
  }
  return parseWith(specV1, s);
}

const literal = (n: number) => String(n);
const OP_SYMBOL = {gte: '>=', lte: '<=', eq: '=='} as const;

/**
 * Deterministically upgrades a v1 specification to an equivalent v2 graph. The result renders the
 * same numbers and markup as v0.2 (verified by tests/regression/golden.test.ts).
 */
export function upgradeV1(s: SpecV1): SpecV2 {
  const nodes: NodeDef[] = [{id: 'source', op: 'source', source: s.source}];
  let table = 'source';
  if (s.filters.length) {
    nodes.push({id: 'filtered', op: 'filter', input: 'source', where: s.filters.map(f => `${f.metric} ${OP_SYMBOL[f.op]} ${literal(f.value)}`).join(' and ')});
    table = 'filtered';
  }
  const views: ViewDef[] = s.widgets.map((w, i): ViewDef => {
    const id = `w${i + 1}`;
    if (w.kind === 'metric') {
      nodes.push({id: `agg${i + 1}`, op: 'aggregate', input: table, fn: w.operation, field: w.metric});
      return {id, kind: 'metric', title: w.title, node: `agg${i + 1}`};
    }
    if (w.kind === 'chart') return {id, kind: 'chart', title: w.title, node: table, field: w.metric, limit: 20};
    if (w.kind === 'table') return {id, kind: 'table', title: w.title, node: table, limit: 50};
    return {id, kind: 'text', title: w.title};
  });
  return {type: 'foundry', version: 2, title: s.title, description: s.description, author: s.author, theme: s.theme, inputs: [], nodes, views, primary: table};
}

/** Any accepted specification as a v2 graph. */
export const toGraphSpec = (s: AnySpec): SpecV2 => isV2(s) ? s : upgradeV1(s);

/** Data sources a specification needs loaded before it can run. */
export const specSources = (s: AnySpec): string[] => isV2(s) ? [...new Set(s.nodes.flatMap(n => n.op === 'source' ? [n.source] : []))] : [s.source];
