import {type AnySpec, toGraphSpec, validateSpec} from '../spec/index.ts';
import {compile, assertPlan, type CompiledPlan} from '../graph/compile.ts';
import {execute, type RunResult, type SnapshotInput} from './execute.ts';
import {renderViewsHtml} from './render-html.ts';

export * from './execute.ts';
export {renderViewsHtml} from './render-html.ts';

const plans = new WeakMap<object, CompiledPlan>();

/** Compiles (and memoizes per spec object) any accepted specification. */
export function planFor(spec: AnySpec): CompiledPlan {
  let plan = plans.get(spec);
  if (!plan) { plan = compile(toGraphSpec(spec)); plans.set(spec, plan); }
  return plan;
}

/** Validate → upgrade → compile → execute. Throws on an invalid spec or plan. */
export function runSpec(spec: unknown, snapshots: SnapshotInput, inputs?: Record<string, unknown>): {plan: CompiledPlan; result: RunResult} {
  const plan = assertPlan(planFor(validateSpec(spec)));
  return {plan, result: execute(plan, snapshots, inputs)};
}

/** Validate, run and render to an HTML string. */
export function renderSpecHtml(spec: unknown, snapshots: SnapshotInput, inputs?: Record<string, unknown>): string {
  return renderViewsHtml(runSpec(spec, snapshots, inputs).result);
}
