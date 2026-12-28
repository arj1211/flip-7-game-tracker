import { defineConfig } from '@playwright/test'

/**
 * E2E play tests against the production build.
 * NOTE: these do not run in CI — the deploy workflow cannot be modified
 * to add a browser install step. Run locally with `npm run test:e2e`
 * (after `npx playwright install chromium`).
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  use: {
    baseURL: 'http://localhost:4173',
  },
  webServer: {
    command: 'npm run build && npm run preview -- --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
