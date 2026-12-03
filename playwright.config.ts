import { defineConfig, devices } from '@playwright/test'

// Rendered review, desktop and mobile: the social section, and the ticketing
// journey from selection through payment to an issued QR ticket, the dashboard
// and the entrance console.
//
// It runs against a real build served with VERCEL_ENV=preview, because that is
// the only environment where unconfirmed accounts render at all — on a
// production build the section is absent by design, which is the point of the
// gate rather than something to work around.
//
// Mobile is Chromium at a phone viewport with touch rather than WebKit, so the
// suite needs one browser download; the layout under review is driven by
// Tailwind breakpoints, which do not care which engine renders them.

const PORT = 3410
const BASE_URL = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { baseURL: BASE_URL, screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    {
      name: 'mobile',
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `${BASE_URL}/`,
    env: {
      VERCEL_ENV: 'preview',
      // Staff keys for the ticketing dashboard and entrance console. Test
      // values, long enough to be accepted, and never used anywhere else.
      TICKETING_STAFF_KEY_TICKETING_ADMIN: 'e2e-ticketing-admin-key-not-a-secret',
      TICKETING_STAFF_KEY_FINANCE: 'e2e-finance-key-not-a-secret-value',
      TICKETING_STAFF_KEY_ENTRANCE: 'e2e-entrance-key-not-a-secret-value',
      TICKETING_STAFF_KEY_MANAGEMENT: 'e2e-management-key-not-a-secret-val',
      // The suite walks the journey many times over and would otherwise
      // exhaust the per-instance rate limiter, where every local caller
      // collapses to one bucket.
      TICKETING_RATE_LIMIT_MAX: '2000',
    },
    reuseExistingServer: true,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
