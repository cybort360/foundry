// Submission screenshots against an already running server (default http://127.0.0.1:3001) with live data.
// Start the server with CG_API_KEY set, then: npx playwright test -c playwright.capture.config.ts
import {defineConfig, devices} from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: /\.capture\.ts$/,
  workers: 1,
  reporter: 'list',
  outputDir: 'test-results/capture',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.CAPTURE_URL ?? 'http://127.0.0.1:3001',
    viewport: {width: 1440, height: 900},
    trace: 'retain-on-failure',
  },
});
