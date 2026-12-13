// In-process data loader for runtime tests: the real market service in fixture mode plus the
// v0.2 demo snapshots, through the same loader the browser uses.
import {createIngestor} from '../../src/server/market/ingestion.ts';
import {createMarketService} from '../../src/server/market/service.ts';
import {demoSnapshot} from '../../src/server/providers/fixtures.ts';
import {catalogEntry} from '../../src/server/market/service.ts';
import {createLoader, type ViewMode} from '../../src/core/app/loader.ts';
import {compileSpecV3, assertApp} from '../../src/core/app/compile.ts';
import {createSession, type SessionOptions} from '../../src/core/app/session.ts';
import type {Scenario} from '../../src/core/types.ts';

export function fixtureLoader(view: {mode: ViewMode; scenario: string} = {mode: 'demo', scenario: 'normal'}) {
  const svc = createMarketService({ingestor: createIngestor({})});
  const requests: unknown[] = [];
  const load = createLoader({
    market: async (source, _mode, scenario) => demoSnapshot(source, scenario as Scenario),
    dataset: (id, mode, params) => svc.dataset(id, params, mode),
    resolve: (definition, mode) => svc.resolve(definition, mode),
    liveMode: id => catalogEntry(id)?.mode ?? 'live',
  }, () => view);
  return {view, requests, load: (req: Parameters<typeof load>[0]) => { requests.push(req); return load(req); }};
}

/** Compiles (throwing on errors), starts and settles a session over fixture data. */
export async function runApp(spec: unknown, opts: SessionOptions & {scenario?: string} = {}) {
  const loader = fixtureLoader({mode: 'demo', scenario: opts.scenario ?? 'normal'});
  const s = createSession(assertApp(compileSpecV3(spec)), {load: loader.load, ...opts});
  s.start();
  await s.settled();
  return Object.assign(s, {loader});
}

export const num = (s: {node(id: string): {outputs: Record<string, unknown>} | undefined}, id: string, port = 'value') => (s.node(id)?.outputs[port] as unknown as {value?: unknown} | undefined)?.value;

/** A small valid app: curated coins, a threshold input, a filter, a count, a metric, a slider and a chart. */
export const base = (x: Record<string, unknown> = {}) => ({
  type: 'foundry', version: 3, title: 'T', description: 'D', author: 'A', theme: 'mint',
  sources: [{id: 'coins', type: 'data.collection', config: {source: 'curated'}}],
  inputs: [{id: 'min', label: 'Min', kind: 'number', initial: 0, min: -20, max: 20, step: 0.5}],
  graph: [
    {id: 'up', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'change >= $min'}},
    {id: 'n', type: 'aggregate', inputs: {rows: 'up'}, config: {fn: 'count', field: 'id'}},
  ],
  ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'Count', value: 'n'}, {type: 'slider', id: 's', var: 'min'}, {type: 'bar', id: 'b', title: 'Change', rows: 'up', value: 'change'}]},
  ...x,
});
