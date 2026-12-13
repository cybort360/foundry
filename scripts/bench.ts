// Runtime benchmark (npm run bench). Measures, on this machine, with fixture data (no network):
//  1. compile + first settled pass for every bundled template;
//  2. incremental recomputation when an input changes (the slider-drag path);
//  3. a 5,000-row table (the platform row limit) through filter → sort → limit → aggregate.
// Prints medians and p95 over repeated runs. Numbers depend on the machine: record it with the results.
import os from 'node:os';
import {compileSpecV3, assertApp} from '../src/core/app/compile.ts';
import {createSession} from '../src/core/app/session.ts';
import {originals} from '../src/core/app/templates.ts';
import {fixtureLoader} from '../tests/app/harness.ts';
import {demoSnapshot} from '../src/server/providers/fixtures.ts';
import type {DataRequest, LoadedData} from '../src/core/app/types.ts';

const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };
const fmt = (xs: number[]) => `median ${q(xs, 0.5).toFixed(2)} ms · p95 ${q(xs, 0.95).toFixed(2)} ms`;

console.log(`FOUNDRY runtime benchmark · ${os.cpus()[0]?.model ?? 'cpu'} · Node ${process.version} · ${new Date().toISOString()}\n`);

// 1 + 2: templates
let worst = {title: '', ms: 0};
const all: number[] = [], inc: number[] = [];
for (const spec of originals) {
  const runs: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    const s = createSession(assertApp(compileSpecV3(spec)), {load: fixtureLoader().load});
    s.start(); await s.settled();
    runs.push(performance.now() - t0);
    if (i === 6) {
      const numeric = (spec as {inputs?: {id: string; kind: string; initial?: unknown; min?: number; max?: number}[]}).inputs?.find(x => x.kind === 'number' && typeof x.min === 'number' && typeof x.max === 'number');
      if (numeric) for (let k = 0; k < 40; k++) {
        s.set(numeric.id, numeric.min! + ((numeric.max! - numeric.min!) * (k % 10)) / 10);
        await s.settled();
        inc.push(s.lastPass().ms);
      }
      s.dispose?.();
    }
  }
  const m = q(runs, 0.5);
  all.push(...runs);
  if (m > worst.ms) worst = {title: String((spec as {title: string}).title), ms: m};
}
console.log(`Templates (${originals.length}), compile + first settled pass: ${fmt(all)}; slowest template "${worst.title}" ${worst.ms.toFixed(2)} ms`);
console.log(`Input change → recompute pass (${inc.length} changes): ${fmt(inc)}`);

// 3: 5,000 rows
const seed = demoSnapshot('coins');
const rows = Array.from({length: 5000}, (_, i) => { const r = seed.rows[i % seed.rows.length]!; return {...r, id: `${r.id}-${i}`, name: `${r.name} ${i}`, change: (r.change ?? 0) + ((i * 7919) % 200) / 10 - 10, volume: (r.volume ?? 0) * (1 + (i % 13))}; });
const big = (req: DataRequest): Promise<LoadedData> => req.kind === 'snapshot'
  ? Promise.resolve({payload: {...seed, rows}, provenance: {provider: 'bench', endpoint: '/bench', mode: 'demo', retrievedAt: null, freshness: 'synthetic'}})
  : fixtureLoader().load(req);
const spec = {type: 'foundry', version: 3, title: 'Bench', description: 'D', author: 'A', theme: 'mint',
  sources: [{id: 'coins', type: 'data.collection', config: {source: 'curated'}}],
  inputs: [{id: 'min', label: 'Min', kind: 'number', initial: 0, min: -10, max: 10, step: 0.5}],
  graph: [
    {id: 'up', type: 'filter', inputs: {rows: 'coins'}, config: {where: 'change >= $min'}},
    {id: 'sorted', type: 'sort', inputs: {rows: 'up'}, config: {by: 'volume', dir: 'desc'}},
    {id: 'top', type: 'limit', inputs: {rows: 'sorted'}, config: {count: 50}},
    {id: 'n', type: 'aggregate', inputs: {rows: 'up'}, config: {fn: 'count', field: 'id'}},
    {id: 'avg', type: 'aggregate', inputs: {rows: 'up'}, config: {fn: 'average', field: 'volume'}},
  ],
  ui: {type: 'grid', id: 'root', children: [{type: 'metric', id: 'm', title: 'Count', value: 'n'}, {type: 'metric', id: 'a', title: 'Avg', value: 'avg'}, {type: 'slider', id: 's', var: 'min'}, {type: 'table', id: 't', title: 'Top', rows: 'top'}]},
};
const s = createSession(assertApp(compileSpecV3(spec)), {load: big});
const t0 = performance.now(); s.start(); await s.settled(); const first = performance.now() - t0;
const passes: number[] = [];
for (let k = 0; k < 60; k++) { s.set('min', -10 + (k % 40) / 2); await s.settled(); passes.push(s.lastPass().ms); }
const n = (s.node('n')?.outputs.value as {value?: number} | undefined)?.value;
console.log(`5,000-row table: first pass ${first.toFixed(2)} ms; input change (filter → sort → limit → 2 aggregates, ${passes.length} changes): ${fmt(passes)}; rows kept at last setting: ${n}; time budget exceeded: ${s.lastPass().timedOut}`);
