// Synthetic demo fixtures. Deterministic and always labelled as synthetic; never served as live data.
import {seeded} from '../../core/engine.ts';
import type {MarketRow, Scenario, Snapshot, SourceId} from '../../core/types.ts';

const coins: [string, string, number, number, number, number][] = [
  ['solana', 'SOL', 160, 4.2, 3.3e9, 78e9], ['bitcoin', 'BTC', 95000, -1.2, 35e9, 1.9e12], ['ethereum', 'ETH', 3400, 2.5, 18e9, 400e9],
  ['bonk', 'BONK', .000025, 12.1, 2.8e8, 1.8e9], ['jupiter-exchange-solana', 'JUP', .72, 3.4, 95e6, 1e9], ['dogwifcoin', 'WIF', 1.8, -6.4, 130e6, 1.8e9],
];
/** CoinGecko ids of the curated live universe. */
export const coinIds = coins.map(x => x[0]);
export const DEMO_PROVIDER = 'Synthetic fixture — not CoinGecko';

export function demoSnapshot(source: SourceId = 'coins', scenario: Scenario = 'normal'): Snapshot {
  const factor = ({normal: 1, storm: 2.6, quiet: .3} as Record<string, number>)[scenario] ?? 1;
  const rand = seeded(42);
  const rows: MarketRow[] = source === 'coins'
    ? coins.map(([id, name, price, change, volume, marketCap]) => ({id, name, price, change: change * factor, volume: volume * factor, marketCap, range: Math.abs(change) * factor + 2, liquidity: null}))
    : ['SOL / USDC', 'BONK / SOL', 'JUP / USDC', 'WIF / SOL', 'DEMO / SOL', 'ORBIT / SOL'].map((name, i) => ({
      id: `demo-pool-${i}`, name, price: Math.round(rand() * 10000) / 100, change: (rand() * 24 - 8) * factor,
      volume: Math.round(rand() * 2e6 * factor), liquidity: Math.round(rand() * 9e5 / factor), marketCap: null, range: null,
    }));
  return {source, mode: 'demo', scenario, asOf: null, provider: DEMO_PROVIDER, rows};
}
