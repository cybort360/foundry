// Migration: every v1 (v0.2) and v2 (v0.3) specification runs on the v3 runtime with the same
// numbers the old engine produced, and the converted Pulse/Scout/Compare/Liquidity Radar originals
// are ordinary v3 specs whose default results equal their predecessors'.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runSpec} from '../../src/core/runtime/index.ts';
import {apps, graphApps} from '../../src/core/templates.ts';
import {upgradeToV3} from '../../src/core/app/migrate.ts';
import {converted as originals} from '../../src/core/app/templates.ts';
import {asV3, compileStored, diffStored, storedSources, storedSpecVersion, validateStoredSpec} from '../../src/core/app/index.ts';
import {demoSnapshot} from '../../src/server/providers/fixtures.ts';
import type {Scenario} from '../../src/core/types.ts';
import {runApp, num} from './harness.ts';

const golden = JSON.parse(readFileSync(new URL('../fixtures/golden-v0.2.json', import.meta.url), 'utf8'));
const legacy = JSON.parse(readFileSync(new URL('../fixtures/legacy-publications.json', import.meta.url), 'utf8'));
const SCENARIOS: Scenario[] = ['normal', 'storm', 'quiet'];
const snapshots = (sc: Scenario) => ({coins: demoSnapshot('coins', sc), pools: demoSnapshot('pools', sc)});

/** The numbers the v2 engine shows: metric values, chart bars, table rows and the footer counts. */
function legacyNumbers(spec: unknown, sc: Scenario) {
  const r = runSpec(spec, snapshots(sc)).result;
  return {
    metrics: r.views.filter(v => v.kind === 'metric').map(v => (v as {value: unknown}).value),
    bars: r.views.filter(v => v.kind === 'chart').map(v => (v as {rows: {name: string; value: number | null}[]}).rows.map(x => [x.name, x.value])),
    tables: r.views.filter(v => v.kind === 'table').map(v => (v as {rows: {id: unknown}[]}).rows.map(x => x.id)),
    primary: r.primary ? [r.primary.matched, r.primary.total] : null,
  };
}
async function v3Numbers(spec: Record<string, unknown>, sc: Scenario) {
  const s = await runApp(spec, {scenario: sc});
  const kids = ((spec.ui as {children: Record<string, unknown>[]}).children);
  const rows = (id: string) => (s.node(id)!.outputs.rows as unknown as {data: {rows: Record<string, unknown>[]}}).data.rows;
  const footer = kids.find(c => c.type === 'text' && /markets match/.test(String(c.text)));
  const refs = footer ? [...String(footer.text).matchAll(/@(\w+)/g)].map(m => num(s, m[1]!)) : null;
  return {
    metrics: kids.filter(c => c.type === 'metric').map(c => num(s, String(c.value))),
    bars: kids.filter(c => c.type === 'bar').map(c => rows(String(c.rows)).slice(0, Number(c.limit ?? 20)).map(r => [String(r.name ?? r.id), r[String(c.value)] ?? null])),
    tables: kids.filter(c => c.type === 'table').map(c => rows(String(c.rows)).slice(0, Number(c.limit ?? 50)).map(r => r.id)),
    primary: refs,
  };
}

test('every v0.2 golden spec, template and legacy publication computes the same numbers on v3', async () => {
  const specs = [...golden.specs, ...apps, ...graphApps, ...legacy.map((l: {spec: unknown}) => l.spec)];
  for (const spec of specs) {
    const v3 = upgradeToV3(validateStoredSpec(spec) as never) as Record<string, unknown>;
    for (const sc of SCENARIOS) assert.deepEqual(await v3Numbers(v3, sc), legacyNumbers(spec, sc), `${(spec as {title: string}).title} / ${sc}`);
  }
});

test('the converted originals keep their predecessors\' default results', async () => {
  const pairs = [[originals[0], apps[0]], [originals[1], apps[1]], [originals[2], apps[2]], [originals[3], graphApps[0]]] as const;
  for (const [now, before] of pairs) {
    assert.equal(now!.title, before!.title);
    for (const sc of SCENARIOS) {
      const old = legacyNumbers(before, sc), s = await runApp(now, {scenario: sc});
      const metrics = (now!.ui as {children: Record<string, unknown>[]}).children.filter(c => c.type === 'metric' && !c.visibleWhen).map(c => num(s, String(c.value)));
      assert.deepEqual(metrics.slice(0, old.metrics.length), old.metrics, `${now!.title} / ${sc}`);
    }
  }
});

test('originals are ordinary specs: no flags, ids or code paths the runtime treats specially', () => {
  for (const t of originals) {
    assert.equal(t.version, 3);
    assert.deepEqual(Object.keys(t).filter(k => !['type', 'version', 'title', 'description', 'author', 'theme', 'meta', 'sources', 'objects', 'inputs', 'state', 'graph', 'conditions', 'ui', 'events', 'layout', 'refresh', 'permissions', 'limits'].includes(k)), []);
    assert.equal(compileStored(validateStoredSpec(t)).ok, true);
  }
});

test('stored-spec helpers: versions, sources, upgrade-on-read and cross-version diffs', () => {
  assert.equal(storedSpecVersion(validateStoredSpec(apps[0])), 1);
  assert.equal(storedSpecVersion(validateStoredSpec(graphApps[0])), 2);
  assert.equal(storedSpecVersion(validateStoredSpec(originals[4])), 3);
  assert.deepEqual(storedSources(validateStoredSpec(originals[5])), ['static', 'coins']);
  assert.deepEqual(storedSources(validateStoredSpec(apps[1])), ['pools']);
  assert.throws(() => validateStoredSpec({...originals[0], version: 4}), /Unsupported specification version/);
  const before = validateStoredSpec(apps[1]), after = validateStoredSpec(originals[1]);
  assert.ok(diffStored(before, after).length > 0);
  assert.deepEqual(diffStored(before, before), []);
  assert.equal(asV3(before).version, 3);
});
