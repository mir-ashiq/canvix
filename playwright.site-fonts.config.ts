import { defineConfig, devices } from '@playwright/test'

/**
 * The SITE-FONTS browser suite (v0.31.4, issue #127).
 *
 * The default playwright.config.ts keeps CANVIX_CUSTOM_FONTS unset
 * (operator font registration is a deployment-level feature). This
 * config boots a second dev server with the env pointing at the
 * checked-in fixture manifest (tests/fixtures/fonts-site — Poppins
 * under OFL) and runs tests/e2e-site-fonts: the list + file routes,
 * the /api/fonts/ttf resolver priority, the editor dropdown entry,
 * and real FontFace rendering on the canvas.
 *
 *   npx playwright test -c playwright.site-fonts.config.ts
 *
 * Requires a reachable DATABASE_URL (same as the default suite).
 */
export default defineConfig({
  testDir: './tests/e2e-site-fonts',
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
        // invoke next directly (the npm script pipes through tee and
        // pins the port) with the fixture fonts registered
        command: 'npx next dev -p 3200',
        url: 'http://localhost:3200',
        timeout: 180_000,
        reuseExistingServer: true,
        stdout: 'ignore',
        env: { CANVIX_CUSTOM_FONTS: 'tests/fixtures/fonts-site' },
      },
})
