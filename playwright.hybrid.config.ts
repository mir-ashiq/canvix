import { defineConfig, devices } from '@playwright/test'

/**
 * The COMPETITION-BUILD browser suite (#BuildHybridAI 2026, v3).
 *
 * The default playwright.config.ts keeps NEXT_PUBLIC_HYBRID_COMPETITION
 * unset — production Canvix behavior, BYO-provider AI apps visible. This
 * config boots a SECOND dev server with the competition flag ON, on a
 * separate port, and runs tests/e2e-hybrid — the acceptance suite for
 * the world the judges get:
 *
 *   - the /hybrid surface's honest environment + privacy paths
 *   - v3 fixes: exact-canvas contract, no-upload privacy default,
 *     the server-boundary 403 guard on /api/ai/* (BYO providers
 *     refused; Firebase AI Logic is the only inference rail)
 *
 *   npx playwright test -c playwright.hybrid.config.ts
 *
 * Requires a reachable DATABASE_URL (same as the default suite).
 */
export default defineConfig({
  testDir: './tests/e2e-hybrid',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3200',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        // v4 P0-5: PRODUCTION server, not dev. Two reasons: (1) the
        // judge deployment is a production build — the suite must
        // assert that world; (2) the editor warm-up mount in the
        // hybrid page sends the dev server into a Turbopack compile
        // storm (2GB+ RSS), while the prod server serves prebuilt
        // chunks instantly. CI builds first (npm run build) with the
        // competition flag exported below, then starts here.
        command: 'npx next start -p 3200',
        url: 'http://localhost:3200',
        timeout: 180_000,
        reuseExistingServer: true,
        stdout: 'ignore',
        env: { NEXT_PUBLIC_HYBRID_COMPETITION: '1' },
      },
})
