import {defineConfig, devices} from '@playwright/test';

if (!process.env.FOUNDRY_VERIFY_URL) throw new Error('Set FOUNDRY_VERIFY_URL to the deployed HTTPS origin.');

export default defineConfig({
  testDir: './e2e',
  testMatch: 'hosted.capture.ts',
  workers: 1,
  timeout: 120_000,
  expect: {timeout: 15_000},
  outputDir: 'test-results/hosted',
  reporter: 'list',
  use: {baseURL: process.env.FOUNDRY_VERIFY_URL, screenshot: 'only-on-failure'},
  projects: [{name: 'hosted-chromium', use: {...devices['Desktop Chrome']}}],
});
