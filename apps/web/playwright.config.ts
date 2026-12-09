import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 1,
  reporter: [['list']],
  use: {
    // E2E_WEB_BASE lets the same specs run against the deployed web app.
    baseURL: process.env.E2E_WEB_BASE ?? 'http://127.0.0.1:3000',
    ...devices['Desktop Chrome'],
  },
  // A remote target needs no local static server.
  webServer: process.env.E2E_WEB_BASE ? undefined : {
    command: 'node ../../tools/web-serve.js',
    cwd: __dirname,
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
