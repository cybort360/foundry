// Golden regression suite: every fixture here was produced by the untouched v0.2 code
// (scripts/make-golden.js). The migrated core must reproduce it exactly.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateSpec, renderSpecHtml, runSpec, upgradeV1, type SpecV1} from '../../src/core/index.ts';
import {demoSnapshot} from '../../src/server/providers/fixtures.ts';

const golden = JSON.parse(readFileSync(new URL('../fixtures/golden-v0.2.json', import.meta.url), 'utf8'));

test('demo fixtures are byte-identical to v0.2', () => {
  for (const [key, expected] of Object.entries(golden.snapshots)) {
    const [source, scenario] = key.split(':') as ['coins' | 'pools', 'normal' | 'storm' | 'quiet'];
    assert.deepEqual(demoSnapshot(source, scenario), expected, key);
  }
});

test('v1 validation output is identical to v0.2', () => {
  golden.specs.forEach((spec: unknown, i: number) => assert.deepEqual(validateSpec(spec), golden.validated[i]));
});

test('v1 rejection messages are identical to v0.2', () => {
  const t = golden.specs[0];
  const w = (kind: string) => ({kind, title: 'x', metric: 'change', operation: 'average'});
  const invalid: Record<string, unknown> = {
    'wrong type': {...t, type: 'mod'}, 'no widgets': {...t, widgets: []}, 'code widget': {...t, widgets: [w('javascript')]},
    'too many filters': {...t, filters: Array(7).fill({metric: 'change', op: 'gte', value: 0})},
    'NaN threshold': {...t, filters: [{metric: 'change', op: 'gte', value: '5'}]},
    'long title': {...t, title: 'x'.repeat(71)}, 'bad theme': {...t, theme: 'red'},
  };
  for (const [name, message] of golden.rejections as [string, string][]) {
    assert.throws(() => validateSpec(invalid[name]), (e: Error) => e.message === message, name);
  }
});

test('graph runtime renders byte-identical HTML and identical numbers for every v0.2 case', () => {
  for (const c of golden.cases) {
    const spec = golden.specs[c.spec] as SpecV1;
    const snapshot = golden.snapshots[`${spec.source}:${c.scenario}`];
    assert.equal(renderSpecHtml(spec, snapshot), c.html, `spec ${c.spec} (${spec.title}) / ${c.scenario}`);
    const {result} = runSpec(upgradeV1(validateSpec(spec) as SpecV1), snapshot);
    const metricValues = result.views.filter(v => v.kind === 'metric').map(v => v.kind === 'metric' ? v.value : null);
    assert.deepEqual(metricValues, c.values.filter((_: unknown, i: number) => spec.widgets[i]!.kind === 'metric'));
    assert.equal(result.primary?.matched, c.matched.length);
  }
});
