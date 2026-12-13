// First-party applications and templates: every one is an ordinary v3 spec that compiles, runs on
// fixture data without unavailable nodes, explains itself, and changes when its graph changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {alignPair, spread, rebase} from '../../src/core/market/transforms.ts';
import {recordUrl, renderApp} from '../../src/core/app/render.ts';
import {compileSpecV3} from '../../src/core/app/compile.ts';
import {templates, originals, withGuide, guideMarkdown} from '../../src/core/app/templates.ts';
import {runApp, num, base} from './harness.ts';

const D = 86_400_000;
const near = (a: unknown, b: number, eps = 1e-9) => assert.ok(typeof a === 'number' && Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const byKey = (k: string) => { const t = templates.find(x => x.key === k); assert.ok(t, k); return t; };

test('alignPair keeps shared observations and reports coverage', () => {
  const a = [[0, 10], [D, 11], [2 * D, null], [3 * D, 12]] as const, b = [[0, 20], [D, 22], [2 * D, 21]] as const;
  const r = alignPair(a, b);
  assert.deepEqual(r.a.map(p => p[0]), [0, D]);
  assert.deepEqual(r.b.map(p => p[1]), [20, 22]);
  assert.equal(r.shared, 2);
  near(r.coverage, 2 / 4 * 100);
});

test('spread is (A ÷ B − 1) × 100 on shared days, with latest, mean and largest absolute value', () => {
  const r = spread([[0, 101], [D, 99], [2 * D, 100]], [[0, 100], [D, 100]]);
  assert.equal(r.series.length, 2);
  near(r.latest, -1); near(r.mean, 0); near(r.maxAbs, 1);
  assert.deepEqual(spread([[0, 1]], [[D, 1]]), {series: [], latest: null, mean: null, maxAbs: null});
});

test('rebase starts from the first non-null value and keeps gaps', () => {
  assert.deepEqual(rebase([[0, null], [D, 50], [2 * D, null], [3 * D, 75]], 1000), [[0, null], [D, 1000], [2 * D, null], [3 * D, 1500]]);
});

test('record links are allowlisted and validated', () => {
  const addr = 'So11111111111111111111111111111111111111112';
  assert.equal(recordUrl('solana-token', addr), `https://solscan.io/token/${addr}`);
  assert.match(recordUrl('geckoterminal-pool', addr)!, /^https:\/\/www\.geckoterminal\.com\/solana\/pools\//);
  assert.equal(recordUrl('solana-account', 'not base58 0OIl'), null);
  assert.equal(recordUrl('coingecko-coin', 'javascript:alert(1)'), null);
});

test('sortable tables sort by the viewer\'s column with unknown values last', async () => {
  const s = await runApp(base({
    sources: [{id: 'rows', type: 'data.static', config: {fields: [{name: 'name', label: 'Name', type: 'text'}, {name: 'v', label: 'V', type: 'quantity'}], rows: [{name: 'b', v: 2}, {name: 'none', v: null}, {name: 'a', v: 3}, {name: 'c', v: 1}]}}],
    graph: [],
    ui: {type: 'grid', id: 'root', children: [{type: 'table', id: 't', title: 'T', rows: 'rows', sortable: true}]},
  }));
  const order = (html: string) => [...html.matchAll(/<tr><td>([a-z]+)<\/td>/g)].map(m => m[1]);
  assert.deepEqual(order(renderApp(s, {tabs: {}, sorts: {t: {field: 'v', dir: 'desc'}}})), ['a', 'b', 'c', 'none']);
  assert.deepEqual(order(renderApp(s, {tabs: {}, sorts: {t: {field: 'v', dir: 'asc'}}})), ['c', 'b', 'a', 'none']);
  assert.match(renderApp(s, {tabs: {}, sorts: {t: {field: 'v', dir: 'asc'}}}), /aria-sort="ascending"/);
});

test('the registry keeps stable URL positions and tiers', () => {
  assert.deepEqual(templates.slice(0, 3).map(t => [t.key, t.tier]), [['pulse', 'release'], ['scout', 'release'], ['compare', 'release']]);
  assert.deepEqual(templates.map(t => t.key), ['pulse', 'scout', 'compare', 'radar', 'trend-lab', 'portfolio', 'graveyard', 'parity', 'runway', 'index', 'story', 'execution']);
  assert.equal(originals.length, templates.length);
});

for (const t of templates) {
  test(`${t.key}: compiles, runs without unavailable nodes, renders and explains itself`, async () => {
    const spec = withGuide(t);
    const app = compileSpecV3(spec);
    assert.ok(app.ok, JSON.stringify(!app.ok && app.diagnostics));
    const s = await runApp(spec);
    const failed = app.order.filter(id => s.node(id)!.status !== 'ok');
    assert.deepEqual(failed, [], `${t.key} nodes not ok`);
    const html = renderApp(s);
    assert.doesNotMatch(html, /data-status=/);
    assert.match(html, /How this app works/);
    for (const part of ['Data sources', 'Graph', 'Calculations', 'Controls', 'Customize in Studio']) assert.match(guideMarkdown(t.guide), new RegExp(part));
    assert.ok(t.guide.sources.length && t.guide.calculations.length && t.guide.controls.length && t.guide.customize.length);
  });
}

test('pulse: tracked collection, sector momentum and Bitcoin comparison on fixture data', async () => {
  const s = await runApp(withGuide(byKey('pulse')));
  assert.equal(num(s, 'tracked'), 6);
  assert.ok((num(s, 'pair', 'shared') as number) > 100);
});

test('scout: thresholds filter pools, unknown age is never zero and synthetic addresses are not linked', async () => {
  const spec = withGuide(byKey('scout'));
  const s = await runApp(spec);
  assert.equal(num(s, 'matching'), 2);
  assert.equal(num(s, 'unknownAgeCount'), 0);
  const html = renderApp(s);
  assert.match(html, /Thresholds are filters, not safety checks/);
  // Outside the disclaimer, no wording presents a pool or token as safe.
  assert.doesNotMatch(html.replace(/data-cid="notAdvice".*?<\/div><\/div>/, ''), /\b(safe|secure|verified|legitimate)\b/i);
  assert.doesNotMatch(html, /href="https:\/\/(www\.geckoterminal|solscan)/);
  assert.ok(s.set('maxAge', 5000).ok); await s.settled();
  assert.equal(num(s, 'matching'), 6, 'the age limit was the binding condition');
  assert.ok(s.set('minLiquidity', 650000).ok); await s.settled();
  assert.equal(num(s, 'matching'), 3);
});

test('compare: normalized values, relative return, risk and correlation over shared days', async () => {
  const s = await runApp(withGuide(byKey('compare')));
  const ret = num(s, 'returnA') as number;
  near(num(s, 'endA'), 10000 * (1 + ret / 100), 0.01);
  assert.equal(num(s, 'pairAB', 'coverage'), 100);
  const corr = num(s, 'corrAB') as number;
  assert.ok(corr >= -1 && corr <= 1);
  assert.ok(s.set('start', 500).ok); await s.settled();
  near(num(s, 'endA'), 500 * (1 + ret / 100), 0.01);
  assert.match(renderApp(s), /identical legal or economic rights|same legal or economic rights|different rights/i);
});

test('graveyard: survival uses only observed rows and is labelled synthetic', async () => {
  const s = await runApp(withGuide(byKey('graveyard')));
  assert.equal(num(s, 'cohortSize'), 18);
  assert.equal(num(s, 'observedCount'), 15);
  near(num(s, 'survivalRate'), 60);
  near(num(s, 'retentionRate'), 46.7);
  const html = renderApp(s);
  assert.match(html, /SYNTHETIC DEMONSTRATION COHORT/);
  assert.match(html, /Inactivity is not evidence of fraud/);
});

test('parity: tracking difference over shared days, no reference unless entered, no arbitrage claim', async () => {
  const s = await runApp(withGuide(byKey('parity')));
  assert.ok(Math.abs(num(s, 'tracking', 'latest') as number) < 2);
  const rows = (s.node('goldVsReference')!.outputs.rows as unknown as {data: {rows: {vs_reference: unknown}[]}}).data.rows;
  assert.ok(rows.every(r => r.vs_reference === null), 'no reference entered → unavailable, not zero');
  assert.match(renderApp(s), /not a guaranteed arbitrage/);
});

test('runway and portfolio: valuations, runway formulas and unpriced holdings', async () => {
  const r = await runApp(withGuide(byKey('runway')));
  near(num(r, 'stableRunway'), Math.round(num(r, 'stableValue') as number / 250000 * 10) / 10);
  assert.ok((num(r, 'stressedRunway') as number) > (num(r, 'stableRunway') as number));
  const p = await runApp(withGuide(byKey('portfolio')));
  assert.equal(num(p, 'portfolio', 'missing'), 0);
  assert.ok((num(p, 'stableShare') as number) > 0);
});

test('changing a template\'s graph changes the application without platform code', async () => {
  const t = byKey('index');
  const before = await runApp(withGuide(t));
  const edited = structuredClone(withGuide(t)) as {graph: {id: string; config?: {weights?: number[]}}[]};
  edited.graph.find(n => n.id === 'basket')!.config!.weights = [100, 0, 0, 0];
  const after = await runApp(edited);
  assert.notEqual(num(after, 'indexReturn'), num(before, 'indexReturn'));
  near(num(after, 'vsBtc', 'latest'), 0, 1e-6);

  const ex = structuredClone(withGuide(byKey('execution'))) as {graph: {id: string; config: {expr?: string}}[]};
  ex.graph.find(n => n.id === 'impact')!.config.expr = 'round(ratio($size, liquidity + $size) * 100, 3)';
  const [a, b] = [await runApp(withGuide(byKey('execution'))), await runApp(ex)];
  assert.ok((num(b, 'best') as number) < (num(a, 'best') as number));
});
