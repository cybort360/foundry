// CoinGecko API Terms 4.3: "Powered by CoinGecko" wherever CoinGecko data is shown, and only then:
// synthetic fixtures and Solana RPC data are never attributed to CoinGecko.
import test from 'node:test';
import assert from 'node:assert/strict';
import {appAttributionHtml} from '../../web/provenance.ts';
import {ATTRIBUTION} from '../../src/core/market/object.ts';
import type {Provenance} from '../../src/core/app/types.ts';
import type {Session} from '../../src/core/app/session.ts';

const session = (...prov: Provenance[]) => ({
  app: {order: prov.map((_, i) => `n${i}`)},
  node: (id: string) => ({status: 'ok', provenance: prov[Number(id.slice(1))]}),
}) as unknown as Session;
const p = (provider: string, freshness: Provenance['freshness'], attribution?: Provenance['attribution']): Provenance =>
  ({provider, endpoint: '/x', mode: 'live', retrievedAt: null, freshness, ...(attribution ? {attribution} : {})});

test('CoinGecko data carries "Powered by CoinGecko"; Solana-only and synthetic data do not', () => {
  const cg = appAttributionHtml(session(p('CoinGecko', 'fresh', ATTRIBUTION.coingecko)));
  assert.match(cg, /Data provided by CoinGecko/);
  assert.match(cg, /Powered by CoinGecko API/);
  const gt = appAttributionHtml(session(p('GeckoTerminal (CoinGecko API)', 'stale', ATTRIBUTION.geckoterminal)));
  assert.match(gt, /Powered by CoinGecko API/);
  const sol = appAttributionHtml(session(p('Solana JSON-RPC (mainnet-beta)', 'fresh', ATTRIBUTION.solana)));
  assert.match(sol, /Solana JSON-RPC/);
  assert.doesNotMatch(sol, /CoinGecko/);
  const fixture = appAttributionHtml(session(p('Synthetic fixture', 'synthetic', ATTRIBUTION.fixture)));
  assert.doesNotMatch(fixture, /Powered by/);
  assert.match(fixture, /not CoinGecko data/);
  const mixed = appAttributionHtml(session(p('Solana JSON-RPC (mainnet-beta)', 'fresh', ATTRIBUTION.solana), p('CoinGecko', 'fresh', ATTRIBUTION.coingecko)));
  assert.match(mixed, /Solana JSON-RPC.*Data provided by CoinGecko.*Powered by CoinGecko API/s);
});
