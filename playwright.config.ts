import { defineConfig, devices } from '@playwright/test'

// Rendered review of the social section, desktop and mobile.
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
    env: { VERCEL_ENV: 'preview' },
    reuseExistingServer: true,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
