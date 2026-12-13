// Pure ecosystem logic: payment splits, trending scores, credential scanning, version comparison.
import test from 'node:test';
import assert from 'node:assert/strict';
import {split, SPLITS} from '../../src/server/services/ecosystem/commerce.ts';
import {trendingScore} from '../../src/server/services/ecosystem/discovery.ts';
import {slugify} from '../../src/server/services/ecosystem/common.ts';
import {capabilities, compareVersions, connections, findSecrets} from '../../src/core/app/compare.ts';
import {parseSpecV3} from '../../src/core/app/spec.ts';
import {originals} from '../../src/core/app/templates.ts';

test('splits always add up; the creator share rounds down to a whole cent', () => {
  assert.deepEqual(split(1000, SPLITS.purchase), {creator: 850, platform: 150});
  assert.deepEqual(split(999, SPLITS.purchase), {creator: 849, platform: 150});
  assert.deepEqual(split(1000, SPLITS.tip), {creator: 950, platform: 50});
  assert.deepEqual(split(1, SPLITS.tip), {creator: 0, platform: 1});
  for (let a = 0; a < 2000; a += 7) for (const bps of [SPLITS.purchase, SPLITS.tip]) { const s = split(a, bps); assert.equal(s.creator + s.platform, a); }
  assert.throws(() => split(10.5, SPLITS.tip), RangeError);
});

test('trending decays with a two-day half-life and ignores unknown kinds', () => {
  const at = Date.parse('2026-12-10T00:00:00Z');
  assert.equal(trendingScore([{kind: 'run', createdAt: '2026-12-10T00:00:00Z'}], at), 3);
  assert.equal(trendingScore([{kind: 'run', createdAt: '2026-12-08T00:00:00Z'}], at), 1.5);
  assert.equal(trendingScore([{kind: 'view', createdAt: '2026-12-10T00:00:00Z'}, {kind: 'remix', createdAt: '2026-12-10T00:00:00Z'}, {kind: 'bogus', createdAt: '2026-12-10T00:00:00Z'}], at), 6);
  assert.equal(trendingScore([], at), 0);
});

test('credential scanner finds keys, tokens and secret byte arrays, not ordinary text', () => {
  assert.deepEqual(findSecrets({description: 'Use CG-AbCdEfGhIjKlMnOpQrSt12'}), [{path: 'description', kind: 'CoinGecko API key'}]);
  assert.equal(findSecrets({ui: {children: [{text: 'api_key = 0123456789abcdef'}]}})[0]!.path, 'ui.children[0].text'); // gitleaks:allow -- intentionally fake scanner fixture
  assert.equal(findSecrets({x: 'https://user:hunter22@example.com'})[0]!.kind, 'Credential in a URL');
  assert.equal(findSecrets({rows: [Array.from({length: 64}, (_, i) => i)]})[0]!.kind, 'Solana secret key (byte array)');
  assert.deepEqual(findSecrets(originals.map(s => s)), [], 'no first-party template trips the scanner');
  assert.deepEqual(findSecrets({address: 'So11111111111111111111111111111111111111112', text: 'Liquidity secret sauce'}), []);
});

test('version comparison groups changes by nodes, connections, calculations, sources, components and inputs', () => {
  const a = parseSpecV3(originals[3]);
  const b = parseSpecV3(structuredClone(originals[3]));
  const bg = b.graph as unknown as {id: string; type: string; inputs: Record<string, unknown>; config: Record<string, unknown>}[];
  bg.find(n => n.id === 'liquid')!.config.where = 'liquidity >= $minLiquidity * 2';
  bg.push({id: 'extra', type: 'aggregate', inputs: {rows: 'liquid'}, config: {fn: 'count', field: 'id'}});
  (b.ui as {children: unknown[]}).children.push({type: 'metric', id: 'extraCard', title: 'Extra', value: 'extra'});
  b.title = 'Renamed';
  const c = compareVersions(a, b);
  assert.deepEqual(c.nodes.added, ['extra']);
  assert.deepEqual(c.nodes.changed, ['liquid']);
  assert.deepEqual(c.connections.added, [{from: 'liquid', to: 'extra', port: 'rows'}]);
  assert.deepEqual(c.calculations, [{node: 'liquid', key: 'where', before: 'liquidity >= $minLiquidity', after: 'liquidity >= $minLiquidity * 2'}]);
  assert.deepEqual(c.components.added, ['extraCard']);
  assert.deepEqual(c.settings.map(s => s.path), ['title']);
  assert.equal(compareVersions(a, a).total, 0);
  assert.ok(connections(a).some(e => e.from === 'pools' && e.to === 'liquid'));
});

test('capabilities summarize sources, interactivity and charts', () => {
  const cap = capabilities(parseSpecV3(originals[3]));
  assert.deepEqual(cap.dataTypes, ['data.pools']);
  assert.equal(cap.interactive, true);
  assert.equal(cap.charts, true);
  assert.equal(cap.walletAddress, false);
});

test('slugs are URL-safe and never shorter than three characters', () => {
  assert.equal(slugify('Pool Radar: Solana!'), 'pool-radar-solana');
  assert.equal(slugify('Ünïcode Ápp'), 'unicode-app');
  assert.equal(slugify('A'), 'app-a');
  assert.equal(slugify('!!!'), 'app-untitled');
});
