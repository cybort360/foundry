// CoinGecko subscription tiers and what each one may call. Sources (read 2026-12-10):
//   https://docs.coingecko.com/reference/endpoint-overview      (plan labels per endpoint)
//   https://docs.coingecko.com/demo/reference/coins-id-market-chart (Demo: past 365 days)
//   https://docs.coingecko.com/reference/coins-id-market-chart   (Basic: past 2 years; Analyst+: full)
//   https://docs.coingecko.com/websocket/index                   (WebSocket: Basic & above, beta)
// "Analyst+" in the docs means Analyst, Lite, Pro and Enterprise.

export const TIERS = ['demo', 'basic', 'analyst', 'lite', 'pro', 'enterprise'] as const;
export type Tier = (typeof TIERS)[number];
/** The minimum plan an endpoint or feature needs. */
export type Requirement = 'demo' | 'basic' | 'analyst' | 'enterprise';

const LEVEL: Record<Tier, number> = {demo: 0, basic: 1, analyst: 2, lite: 2, pro: 2, enterprise: 3};
const REQUIRED: Record<Requirement, number> = {demo: 0, basic: 1, analyst: 2, enterprise: 3};

export const satisfies = (tier: Tier, req: Requirement): boolean => LEVEL[tier] >= REQUIRED[req];

export const REQUIREMENT_LABEL: Record<Requirement, string> = {
  demo: 'All plans (including free Demo)',
  basic: 'Paid plans (Basic and above)',
  analyst: 'Analyst plan and above',
  enterprise: 'Enterprise plan',
};

/** Demo keys use the public host; every paid plan uses the Pro host (docs: errors 10010/10011). */
export function hostFor(tier: Tier): {baseUrl: string; header: 'x-cg-demo-api-key' | 'x-cg-pro-api-key'} {
  return tier === 'demo'
    ? {baseUrl: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key'}
    : {baseUrl: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key'};
}

/** How far back coin market charts may reach; null = full history. */
export function coinHistoryDays(tier: Tier): number | null {
  return tier === 'demo' ? 365 : tier === 'basic' ? 730 : null;
}

/**
 * How far back on-chain pool OHLCV may reach. Docs: Basic = past 6 months, Analyst+ = Sept 2021 onward.
 * The Demo window is not stated; FOUNDRY assumes the Basic limit (conservative).
 */
export function poolHistoryDays(tier: Tier): number | null {
  return LEVEL[tier] >= 2 ? null : 180;
}
