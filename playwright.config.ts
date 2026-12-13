import {STAFF, TREASURY} from './e2e/keys.ts';
import {defineConfig, devices} from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 3199);
/** A second server with real devnet payments enabled (MARKETPLACE_MODE=devnet), used by solana.spec.ts. */
export const DEVNET_PORT = Number(process.env.E2E_DEVNET_PORT ?? 3198);
const RPC_PORT = Number(process.env.E2E_RPC_PORT ?? 3197);
// Both servers read Solana through the simulated clusters (e2e/fake-rpc.ts), never the public networks.
const solanaEnv = {SOLANA_RPC_URL: `http://127.0.0.1:${RPC_PORT}/mainnet`, SOLANA_DEVNET_RPC_URL: `http://127.0.0.1:${RPC_PORT}/devnet`};
const base = {HOST: '127.0.0.1', NODE_ENV: 'test', LOG_LEVEL: 'warn', CG_API_KEY: '', STORAGE_DRIVER: 'json', ADMIN_WALLETS: STAFF.address, ...solanaEnv};

const CROSS_BROWSER = /(guides|wallet-choice|creator-ecosystem|ecosystem|regression|runtime|studio-workflow|xss|explorer|dropdown-brand)\.spec\.ts$/;
const MOBILE = /(guides|wallet-choice|regression|runtime|responsive|dropdown-brand)\.spec\.ts$/;

export default defineConfig({
  testDir: './e2e',
  // Specs share one server and storage directory; run them serially for deterministic listings.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: {timeout: 7_000},
  reporter: process.env.CI ? [['list'], ['html', {open: 'never'}]] : 'list',
  outputDir: 'test-results/e2e',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Chromium runs every spec. Firefox and WebKit run the complete creator and visitor workflows;
  // phone-sized Chromium and WebKit devices run the visitor-facing and responsive specs.
  projects: [
    {name: 'chromium', use: {...devices['Desktop Chrome']}},
    {name: 'firefox', use: {...devices['Desktop Firefox']}, testMatch: CROSS_BROWSER},
    {name: 'webkit', use: {...devices['Desktop Safari']}, testMatch: CROSS_BROWSER},
    {name: 'mobile-chrome', use: {...devices['Pixel 7']}, testMatch: MOBILE},
    {name: 'mobile-safari', use: {...devices['iPhone 14']}, testMatch: MOBILE},
  ],
  webServer: [
    {command: 'node e2e/fake-rpc.ts', port: RPC_PORT, reuseExistingServer: false, timeout: 20_000, env: {RPC_PORT: String(RPC_PORT)}},
    {command: 'node e2e/serve.ts', url: `http://127.0.0.1:${PORT}/api/health`, reuseExistingServer: false, timeout: 20_000,
      // Many specs sign in fresh wallets from one address within a minute. The shared limiter is covered by
      // the publish rate-limit test in tests/server/api.test.ts.
      env: {...base, PORT: String(PORT), MARKETPLACE_MODE: 'devnet-demo', AUTH_RATE_PER_MINUTE: '1000'}},
    {command: 'node e2e/serve.ts', url: `http://127.0.0.1:${DEVNET_PORT}/api/health`, reuseExistingServer: false, timeout: 20_000,
      env: {...base, PORT: String(DEVNET_PORT), MARKETPLACE_MODE: 'devnet', PLATFORM_TREASURY_WALLET: TREASURY.address, AUTH_RATE_PER_MINUTE: '1000'}},
  ],
});
