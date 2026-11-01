import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests in real Chromium.
 *
 * - `store`: the model stores (offlibrary, migration, rollback) driven in a
 *   dedicated worker on the Vite dev server, against a fake Hugging Face
 *   (tests/e2e/fixtures/model-server.mjs). Never touches the real model.
 * - `app`: the production build under `vite preview` with the same COOP/COEP
 *   headers as the host: service worker, offline, isolation, install.
 * - `update`: the same build deployed twice (A, then B) by
 *   tests/e2e/fixtures/build-server.mjs: the update prompt, update on reload,
 *   and two tabs.
 */
const CI = !!process.env.CI;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: CI ? 1 : 0,
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  projects: [
    { name: 'store', testMatch: /store\.spec\.ts/, use: { baseURL: 'http://127.0.0.1:5174' } },
    { name: 'app', testMatch: /app\.spec\.ts/, use: { baseURL: 'http://127.0.0.1:4173' } },
    {
      name: 'update',
      testMatch: /update\.spec\.ts/,
      use: { baseURL: 'http://127.0.0.1:4174' },
    },
  ],
  webServer: [
    {
      command: 'node tests/e2e/fixtures/model-server.mjs',
      url: 'http://127.0.0.1:4180/__requests',
      env: { MODEL_SERVER_PORT: '4180' },
      reuseExistingServer: !CI,
    },
    {
      command: 'npx vite --port 5174 --strictPort --host 127.0.0.1',
      url: 'http://127.0.0.1:5174/tests/e2e/harness/index.html',
      reuseExistingServer: !CI,
    },
    {
      // Serves dist/ as "build A" or "build B" (the update tests).
      command: 'node tests/e2e/fixtures/build-server.mjs',
      url: 'http://127.0.0.1:4174/__build',
      env: { BUILD_SERVER_PORT: '4174' },
      reuseExistingServer: !CI,
    },
    {
      // Built by the workflow (npm run build) before the tests start.
      command: 'npx vite preview --port 4173 --strictPort --host 127.0.0.1',
      url: 'http://127.0.0.1:4173/',
      reuseExistingServer: !CI,
    },
  ],
});
