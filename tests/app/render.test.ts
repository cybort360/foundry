// Renderer: everything is escaped, markdown is a safe subset, states are explicit, visibility
// follows state, and each component type renders from its typed binding.
import test from 'node:test';
import assert from 'node:assert/strict';
import {renderApp} from '../../src/core/app/render.ts';
import {markdown} from '../../src/core/app/markdown.ts';
import {inspect, inspectorHtml} from '../../src/core/app/inspector.ts';
import {compileSpecV3, assertApp} from '../../src/core/app/compile.ts';
import {createSession} from '../../src/core/app/session.ts';
import {originals} from '../../src/core/app/templates.ts';
import {base, runApp} from './harness.ts';

const XSS = '<img src=x onerror=alert(1)>';

test('creator text and data values are escaped everywhere', async () => {
  const s = await runApp(base({
    inputs: [{id: 'min', label: XSS, kind: 'number', initial: 0, min: -20, max: 20}],
    sources: [{id: 'coins', type: 'data.static', config: {fields: [{name: 'id', label: XSS, type: 'text'}, {name: 'name', label: 'n', type: 'text'}, {name: 'change', label: 'c', type: 'percentage'}], rows: [{id: XSS, name: XSS, change: 1}]}}],
    ui: {type: 'grid', id: 'root', children: [
      {type: 'metric', id: 'm', title: XSS, value: 'n', caption: XSS},
      {type: 'slider', id: 's', var: 'min'},
      {type: 'table', id: 't', title: 'T', rows: 'up'},
      {type: 'bar', id: 'b', title: 'B', rows: 'up', value: 'change', label: 'name'},
      {type: 'text', id: 'x', text: `${XSS} {{$min}}`},
      {type: 'markdown', id: 'md', source: `# ${XSS}\n[x](javascript:alert(1))`},
    ]},
  }));
  const html = renderApp(s);
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('markdown subset: headings, emphasis, code, lists and https links only', () => {
  const html = markdown('## Title\n**bold** and *em* and `co<de>`\n\n- one\n- two\n\n1. first\n\n[ok](https://example.com) [bad](http://example.com) [js](javascript:x)');
  assert.match(html, /<h4>Title<\/h4>/);
  assert.match(html, /<strong>bold<\/strong> and <em>em<\/em> and <code>co&lt;de&gt;<\/code>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul><ol><li>first<\/li><\/ol>/);
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noreferrer noopener">ok<\/a>/);
  assert.doesNotMatch(html, /href="http:|href="javascript/);
});

test('loading, unavailable and error states are rendered explicitly', async () => {
  const app = assertApp(compileSpecV3(base()));
  const loading = createSession(app, {load: () => new Promise(() => {})});
  loading.start();
  assert.match(renderApp(loading), /aria-busy="true">Loading…/);
  const failing = createSession(app, {load: async () => { throw new Error('Provider down'); }});
  failing.start(); await failing.settled();
  const html = renderApp(failing);
  assert.match(html, /data-status="blocked"/);
  assert.doesNotMatch(html, /class="metric"/, 'no number is shown for unavailable data');
});

test('visibility, interpolation and controls follow state', async () => {
  const s = await runApp(base({ui: {type: 'grid', id: 'root', children: [
    {type: 'text', id: 'none', text: 'None match', visibleWhen: '@n == 0'},
    {type: 'text', id: 'count', text: '{{@n}} match above {{$min}}%'},
    {type: 'slider', id: 's', var: 'min'},
  ]}}));
  assert.match(renderApp(s), /data-cid="none" hidden/);
  assert.match(renderApp(s), /4 match above 0%/);
  s.set('min', 20);
  assert.doesNotMatch(renderApp(s), /data-cid="none" hidden/);
  assert.match(renderApp(s), /0 match above 20%/);
  assert.match(renderApp(s), /type="range" data-var="min" value="20" min="-20" max="20" step="0.5"/);
});

test('every component of every original renders; candles only from OHLC data', async () => {
  for (const t of originals) {
    const s = await runApp(t);
    const html = renderApp(s);
    assert.doesNotMatch(html, /data-status=/, `${t.title} has no failed components`);
    if (t.title === 'Trend Lab') { assert.match(html, /class="candle (up|down)"/); assert.match(html, /role="tablist"/); assert.match(html, /<path class="line s1"/); }
    if (t.title === 'Scout') { assert.match(html, /data-sort="results" data-field="liquidity"/); assert.match(html, /Synthetic fixture: there is no on-chain record/); assert.doesNotMatch(html, /href="https:\/\/www\.geckoterminal/); }
    if (t.title === 'Pulse') assert.match(html, /class="indicator /);
    if (t.title === 'Liquidity Radar') assert.match(html, /<figure class="scatter">/);
  }
});

test('execution inspector reports order, values, errors, provenance, timing and freshness', async () => {
  const s = await runApp(originals[3]!);
  s.set('minLiquidity', 500000);
  const info = inspect(s);
  assert.deepEqual(info.rows.map(r => r.id), s.app.order);
  assert.deepEqual(info.pass.recomputed, ['liquid', 'withTurnover', 'ranked', 'count', 'medianTurnover']);
  const pools = info.rows.find(r => r.id === 'pools')!;
  assert.equal(pools.provenance!.freshness, 'synthetic');
  assert.equal(pools.provenance!.rows, 6);
  assert.match(info.rows.find(r => r.id === 'liquid')!.inputs[0]!.value, /6 rows/);
  assert.match(info.rows.find(r => r.id === 'count')!.outputs[0]!.value, /^\d+$/);
  assert.ok(info.rows.every(r => r.ms >= 0 && r.runs >= 1));
  const html = inspectorHtml(s);
  assert.match(html, /recomputed <b data-testid="recomputed-count">5<\/b> of 7 nodes/);
});

test('metric "out of": a count shows the population it was drawn from; shortened Solana addresses keep the full text', async () => {
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const s = await runApp(base({
    inputs: [{id: 'floor', label: 'Floor', kind: 'number', initial: 40, min: 0, max: 1000}],
    sources: [{id: 'pools', type: 'data.static', config: {fields: [{name: 'id', label: 'Address', type: 'text'}, {name: 'liquidity', label: 'Liquidity', type: 'money', unit: 'USD'}],
      rows: [{id: mint, liquidity: 500}, {id: 'b', liquidity: 50}, {id: 'c', liquidity: 5}]}}],
    graph: [
      {id: 'deep', type: 'filter_compare', inputs: {rows: 'pools', threshold: '$floor'}, config: {field: 'liquidity', op: '>='}},
      {id: 'matched', type: 'aggregate', inputs: {rows: 'deep'}, config: {fn: 'count', field: 'id'}},
      {id: 'all', type: 'aggregate', inputs: {rows: 'pools'}, config: {fn: 'count', field: 'id'}},
    ],
    ui: {type: 'grid', id: 'root', children: [
      {type: 'metric', id: 'm', title: 'Deep pools', value: 'matched', total: 'all'},
      {type: 'metric', id: 'plain', title: 'Plain', value: 'matched'},
      {type: 'table', id: 't', title: 'T', rows: 'deep'},
    ]},
  }));
  const html = renderApp(s);
  assert.match(html, /<div class="metric-line"><div class="metric">2<\/div><span class="metric-of">of 3<\/span><\/div>/);
  assert.equal((html.match(/metric-of/g) ?? []).length, 1, 'only the metric with "out of" shows it');
  assert.match(html, /<div class="metric-share" aria-hidden="true"><span style="width:66\.7%"><\/span><\/div>/, 'share bar is 2 of 3');
  // Shortened visually, but the text (what is copied) is the whole address.
  const cell = html.match(/<span class="addr" title="([^"]+)">(.*?)<\/span><\/span>/)!;
  assert.equal(cell[1], mint);
  assert.equal(cell[2]!.replace(/<[^>]+>/g, ''), mint);
});

test('slider shows its unit and labelled range ends; the value stays a plain number', async () => {
  const s = await runApp(base({
    inputs: [{id: 'min', label: 'Min', kind: 'number', initial: 0, min: -20, max: 20}, {id: 'floor', label: 'Minimum liquidity', kind: 'number', unit: 'USD', initial: 100000, min: 0, max: 2000000, step: 10000}],
    ui: {type: 'grid', id: 'root', children: [{type: 'slider', id: 's', var: 'floor'}]},
  }));
  const html = renderApp(s);
  assert.match(html, /<output [^>]*data-unit="USD">\$100,000<\/output>/);
  assert.match(html, /<input [^>]*value="100000"/);
  assert.match(html, /<div class="range-ends" aria-hidden="true"><span>\$0<\/span><span>\$2M<\/span><\/div>/);
});
