// CoinGecko payload validation and normalization into MarketRow. Individual malformed rows are
// dropped and counted; a malformed envelope rejects the whole response. Missing numbers → null.
import {z} from 'zod';
import type {MarketRow} from '../../../core/types.ts';

/** Accepts numbers and numeric strings (CoinGecko on-chain endpoints return decimals as strings). */
const numeric = (x: unknown): number | null => x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null;
// `.optional()` first: in Zod 4 a transformed key would otherwise be required.
const loose = z.unknown().optional().transform(numeric);

const coinRow = z.object({
  id: z.string().min(1).max(200),
  symbol: z.string().max(60).nullish(),
  current_price: loose, price_change_percentage_24h: loose, total_volume: loose, market_cap: loose,
  high_24h: loose, low_24h: loose,
  last_updated: z.string().max(40).nullish(),
});

const poolRow = z.object({
  attributes: z.object({
    address: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    base_token_price_usd: loose, reserve_in_usd: loose, market_cap_usd: loose,
    price_change_percentage: z.object({h24: loose}).partial().nullish(),
    volume_usd: z.object({h24: loose}).partial().nullish(),
  }),
});

export interface Normalized { rows: MarketRow[]; rejected: number }

function each<T>(items: unknown[], schema: z.ZodType<T>, map: (x: T) => MarketRow): Normalized {
  const rows: MarketRow[] = [];
  let rejected = 0;
  for (const item of items) {
    const r = schema.safeParse(item);
    if (r.success) rows.push(map(r.data)); else rejected++;
  }
  return {rows, rejected};
}

export function normalizeCoins(data: unknown): Normalized {
  if (!Array.isArray(data)) throw new Error('Invalid CoinGecko coin payload');
  return each(data, coinRow, x => {
    const high = x.high_24h, low = x.low_24h, price = x.current_price;
    return {id: x.id, name: String(x.symbol ?? x.id).toUpperCase(), price, change: x.price_change_percentage_24h, volume: x.total_volume, marketCap: x.market_cap,
      range: price !== null && price > 0 && high !== null && low !== null ? 100 * (high - low) / price : null, liquidity: null, updatedAt: x.last_updated ?? null};
  });
}

export function normalizePools(data: unknown): Normalized {
  const list = (data as {data?: unknown})?.data;
  if (!Array.isArray(list)) throw new Error('Invalid CoinGecko pool payload');
  return each(list, poolRow, ({attributes: a}) => ({
    id: a.address, name: a.name, price: a.base_token_price_usd, change: a.price_change_percentage?.h24 ?? null, volume: a.volume_usd?.h24 ?? null,
    liquidity: a.reserve_in_usd, marketCap: a.market_cap_usd, range: null, network: 'solana',
  }));
}

/** v0.2 API: rows only. */
export const mapCoins = (data: unknown) => normalizeCoins(data).rows;
export const mapPools = (data: unknown) => normalizePools(data).rows;
