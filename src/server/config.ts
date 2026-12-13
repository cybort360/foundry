// Centralized, validated configuration. Every environment variable FOUNDRY reads is declared
// here (and documented in docs/ENVIRONMENT.md); nothing else touches process.env directly.
import {isSolanaAddress} from '../core/solana/base58.ts';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {z} from 'zod';

const bool = (fallback: boolean) => z.enum(['true', 'false', '1', '0', '']).optional().transform(v => v === undefined || v === '' ? fallback : v === 'true' || v === '1');
const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);
const emptyToUndefined = (v: unknown) => v === '' ? undefined : v;

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: int(3001, 0, 65535),
  PUBLIC_ORIGIN: z.preprocess(emptyToUndefined, z.url().optional()),
  TRUST_PROXY: bool(false),
  /** With TRUST_PROXY: a header only the proxy sets (e.g. fly-client-ip). Otherwise the rightmost X-Forwarded-For hop is used. */
  CLIENT_IP_HEADER: z.preprocess(emptyToUndefined, z.string().check(z.regex(/^[a-z0-9-]{1,64}$/i)).optional()),
  /** Bearer token for GET /api/metrics (Prometheus text). Unset: the endpoint does not exist. */
  METRICS_TOKEN: z.preprocess(emptyToUndefined, z.string().check(z.minLength(24)).optional()),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),

  CG_API_KEY: z.string().default(''),
  CG_PLAN: z.enum(['pro', 'demo']).default('pro'),
  /** Subscription tier; decides host, entitlements and history windows. Defaults from CG_PLAN (demo → demo, pro → basic). */
  CG_TIER: z.preprocess(emptyToUndefined, z.enum(['demo', 'basic', 'analyst', 'lite', 'pro', 'enterprise']).optional()),
  CG_CREDIT_BUDGET_DAILY: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(1e9).optional()),
  CG_CREDIT_BUDGET_MONTHLY: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(1e10).optional()),
  CG_CACHE_MAX_BYTES: int(32 * 1024 * 1024, 1024 * 1024, 1024 * 1024 * 1024),
  CG_WEBSOCKET: bool(false),
  CG_CACHE_TTL_MS: int(60_000, 1_000, 3_600_000),
  CG_BUDGET_PER_MINUTE: int(30, 1, 10_000),
  CG_CACHE_MAX_ENTRIES: int(500, 1, 100_000),
  CG_TIMEOUT_MS: int(8_000, 500, 60_000),

  /** Mainnet RPC for read-only on-chain data (token mints, accounts, transaction references). */
  SOLANA_RPC_URL: z.url().default('https://api.mainnet-beta.solana.com'),
  /** Devnet RPC used to verify attestation and payment transactions. Its genesis hash is checked. */
  SOLANA_DEVNET_RPC_URL: z.url().default('https://api.devnet.solana.com'),
  /** Optional on-chain publication attestations (SPL Memo transactions). Devnet only. */
  SOLANA_ATTESTATIONS: z.enum(['off', 'devnet']).default('devnet'),
  /** Devnet address that receives the platform share of devnet payments (MARKETPLACE_MODE=devnet). */
  PLATFORM_TREASURY_WALLET: z.preprocess(emptyToUndefined, z.string().optional()),

  STORAGE_DRIVER: z.enum(['json', 'postgres']).default('json'),
  /** Production refuses the JSON file store (one process, local disk lost on redeploy) unless this is set. */
  ALLOW_JSON_STORAGE: bool(false),
  STORAGE_DIR: z.string().optional(),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL').optional()),
  DATABASE_POOL_MAX: int(10, 1, 100),
  DATABASE_SSL: bool(false),
  MAX_PUBLICATIONS: int(1000, 1, 10_000_000),

  ALLOW_ANONYMOUS_PUBLISH: z.enum(['true', 'false', '1', '0', '']).optional(),
  SESSION_TTL_HOURS: int(24 * 7, 1, 24 * 90),
  ADMIN_WALLETS: z.string().default(''),
  PUBLISH_RATE_PER_MINUTE: int(20, 1, 10_000),
  AUTH_RATE_PER_MINUTE: int(30, 1, 10_000),
  MARKET_RATE_PER_MINUTE: int(120, 1, 100_000),
  SOCIAL_RATE_PER_MINUTE: int(30, 1, 10_000),
  USAGE_RATE_PER_MINUTE: int(120, 1, 100_000),
  MARKETPLACE_MODE: z.enum(['off', 'devnet-demo', 'devnet', 'mainnet'], {error: 'must be off, devnet-demo or devnet'}).optional(),
}).superRefine((env, ctx) => {
  // Mainnet monetization stays disabled until security and legal review is complete.
  if (env.MARKETPLACE_MODE === 'mainnet') ctx.addIssue({code: 'custom', path: ['MARKETPLACE_MODE'], message: 'mainnet payments are disabled pending security and legal review; use off, devnet-demo or devnet'});
  if (env.MARKETPLACE_MODE === 'devnet' && !isSolanaAddress(env.PLATFORM_TREASURY_WALLET)) ctx.addIssue({code: 'custom', path: ['PLATFORM_TREASURY_WALLET'], message: 'a Solana address is required when MARKETPLACE_MODE=devnet'});
  if (env.STORAGE_DRIVER === 'postgres' && !env.DATABASE_URL) ctx.addIssue({code: 'custom', path: ['DATABASE_URL'], message: 'required when STORAGE_DRIVER=postgres'});
  if (env.NODE_ENV === 'production' && env.STORAGE_DRIVER === 'json' && !env.ALLOW_JSON_STORAGE) ctx.addIssue({code: 'custom', path: ['STORAGE_DRIVER'], message: 'production needs STORAGE_DRIVER=postgres (the JSON store is one process on local disk and is lost on redeploy); set ALLOW_JSON_STORAGE=true only for a single-machine trial with a persistent volume'});
  if (env.NODE_ENV === 'production' && !env.PUBLIC_ORIGIN) ctx.addIssue({code: 'custom', path: ['PUBLIC_ORIGIN'], message: 'required in production (used for sign-in messages and secure cookies)'});
});

export interface Config {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  publicOrigin: string | null;
  trustProxy: boolean;
  clientIpHeader: string | null;
  metricsToken: string | null;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  coingecko: {apiKey: string; plan: 'pro' | 'demo'; tier: 'demo' | 'basic' | 'analyst' | 'lite' | 'pro' | 'enterprise'; cacheTtlMs: number; budgetPerMinute: number; cacheMaxEntries: number; cacheMaxBytes: number; timeoutMs: number; creditBudget: {daily: number | null; monthly: number | null}; websocket: boolean};
  solana: {rpcUrl: string; devnetRpcUrl: string; attestations: 'off' | 'devnet'};
  storage: {driver: 'json' | 'postgres'; dir: string; databaseUrl: string | null; poolMax: number; ssl: boolean; maxPublications: number};
  auth: {allowAnonymousPublish: boolean; sessionTtlMs: number; adminWallets: Set<string>};
  limits: {publishPerMinute: number; authPerMinute: number; marketPerMinute: number; socialPerMinute: number; usagePerMinute: number};
  /** Monetization: off, or simulated devnet records only (never real payments). */
  marketplace: {mode: 'off' | 'devnet-demo' | 'devnet'; treasuryWallet: string | null};
}

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) { super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`); this.name = 'ConfigError'; this.issues = issues; }
}

/** Parses `.env` (KEY=VALUE lines, optional quotes). Existing environment variables win. */
export function readDotEnv(file: string, env: Record<string, string | undefined> = process.env): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && env[m[1]!] === undefined) env[m[1]!] = m[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env, root = process.cwd()): Config {
  const r = envSchema.safeParse(env);
  if (!r.success) throw new ConfigError(r.error.issues.map(i => `${i.path.join('.') || 'env'}: ${i.message}`));
  const e = r.data;
  const anon = e.ALLOW_ANONYMOUS_PUBLISH;
  return {
    env: e.NODE_ENV, host: e.HOST, port: e.PORT, publicOrigin: e.PUBLIC_ORIGIN?.replace(/\/$/, '') ?? null, trustProxy: e.TRUST_PROXY, clientIpHeader: e.CLIENT_IP_HEADER?.toLowerCase() ?? null, metricsToken: e.METRICS_TOKEN ?? null, logLevel: e.LOG_LEVEL,
    coingecko: {apiKey: e.CG_API_KEY.trim(), plan: e.CG_TIER ? (e.CG_TIER === 'demo' ? 'demo' : 'pro') : e.CG_PLAN, tier: e.CG_TIER ?? (e.CG_PLAN === 'demo' ? 'demo' : 'basic'), cacheTtlMs: e.CG_CACHE_TTL_MS, budgetPerMinute: e.CG_BUDGET_PER_MINUTE, cacheMaxEntries: e.CG_CACHE_MAX_ENTRIES, cacheMaxBytes: e.CG_CACHE_MAX_BYTES, timeoutMs: e.CG_TIMEOUT_MS,
      creditBudget: {daily: e.CG_CREDIT_BUDGET_DAILY ?? null, monthly: e.CG_CREDIT_BUDGET_MONTHLY ?? null}, websocket: e.CG_WEBSOCKET},
    solana: {rpcUrl: e.SOLANA_RPC_URL, devnetRpcUrl: e.SOLANA_DEVNET_RPC_URL, attestations: e.SOLANA_ATTESTATIONS},
    storage: {driver: e.STORAGE_DRIVER, dir: path.resolve(root, e.STORAGE_DIR ?? '.storage'), databaseUrl: e.DATABASE_URL ?? null, poolMax: e.DATABASE_POOL_MAX, ssl: e.DATABASE_SSL, maxPublications: e.MAX_PUBLICATIONS},
    // Publishing requires a creator account. ALLOW_ANONYMOUS_PUBLISH=true restores the v0.2
    // anonymous publication endpoint for local compatibility testing only.
    auth: {allowAnonymousPublish: anon === 'true' || anon === '1', sessionTtlMs: e.SESSION_TTL_HOURS * 3_600_000, adminWallets: new Set(e.ADMIN_WALLETS.split(',').map(s => s.trim()).filter(Boolean))},
    limits: {publishPerMinute: e.PUBLISH_RATE_PER_MINUTE, authPerMinute: e.AUTH_RATE_PER_MINUTE, marketPerMinute: e.MARKET_RATE_PER_MINUTE, socialPerMinute: e.SOCIAL_RATE_PER_MINUTE, usagePerMinute: e.USAGE_RATE_PER_MINUTE},
    marketplace: {mode: (e.MARKETPLACE_MODE ?? 'off') as 'off' | 'devnet-demo' | 'devnet', treasuryWallet: e.PLATFORM_TREASURY_WALLET ?? null},
  };
}
