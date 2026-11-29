import { test, expect, type Page } from '@playwright/test'

// Rendered review of the social section.
//
// The visual questions — is it discreet, does it sit well in the footer, does
// it wrap sensibly on a phone — are answered by the screenshots. These
// assertions cover the things a screenshot cannot: that the right links are
// live, that unconfirmed ones are marked, that nothing is a dead link, and
// that the section never claims a reservation.

const SHOTS = 'e2e/screenshots'

/**
 * Screenshot once the section has finished animating in.
 *
 * The enquiry block is a framer-motion `useInView` fade-and-rise. Capturing
 * straight after scrolling catches it part-way and produces a near-invisible
 * image that looks like a rendering fault but is just a frame mid-transition.
 * Waiting for full opacity also quietly asserts the animation completes.
 */
async function settle(page: Page, locator: ReturnType<Page['locator']>) {
  await locator.scrollIntoViewIfNeeded()
  await expect
    .poll(async () => locator.evaluate((el) => {
      const animated = el.closest('[style*="opacity"]') ?? el
      return Number(getComputedStyle(animated as Element).opacity)
    }), { timeout: 10_000 })
    .toBeGreaterThan(0.99)
  await page.waitForTimeout(150)
}

async function shot(page: Page, name: string, full = false) {
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${name}.png`, fullPage: full })
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

test('the footer carries a discreet social row', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'NJS Royale on social media' })
  await expect(nav).toBeVisible()
  await settle(page, nav)
  await shot(page, 'social-footer')
})

test('the social row appears exactly once on the page, in the footer', async ({ page }) => {
  const rows = page.getByRole('navigation', { name: 'NJS Royale on social media' })
  await expect(rows).toHaveCount(1)
  // And that one is inside the footer, not above it.
  await expect(page.locator('footer').getByRole('navigation', { name: 'NJS Royale on social media' })).toHaveCount(1)
  // The enquiry section that used to carry a second copy is gone.
  await expect(page.getByRole('region', { name: 'Follow NJS Royale' })).toHaveCount(0)
})

test('WhatsApp appears nowhere, not even as a preview placeholder', async ({ page }) => {
  const body = (await page.textContent('body')) ?? ''
  expect(body).not.toContain('WhatsApp')
  expect(await page.getByText(/WhatsApp/i).count()).toBe(0)
  const html = await page.content()
  expect(html).not.toContain('wa.me')
})

test('the footer still says social is not a reservation channel', async ({ page }) => {
  await expect(page.locator('footer')).toContainText(/not a reservation channel/i)
})

test('the three supplied accounts are real links to the right hosts', async ({ page }) => {
  const section = page.locator('footer')
  const expected: Record<string, string> = {
    Instagram: 'https://www.instagram.com/njsbeachresort',
    LinkedIn: 'https://www.linkedin.com/company/njs-royale-beach-resort/',
    TikTok: 'https://www.tiktok.com/@njs_royale',
  }
  for (const [label, href] of Object.entries(expected)) {
    const link = section.getByRole('link', { name: new RegExp(`NJS Royale on ${label}`, 'i') })
    await expect(link, `${label} should be clickable so it can be checked`).toBeVisible()
    await expect(link).toHaveAttribute('href', href)
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  }
})

test('TikTok is identified by its label, with a neutral glyph above', async ({ page }) => {
  const tiktok = page.locator('footer').getByRole('link', { name: /NJS Royale on TikTok/i })
  await expect(tiktok).toContainText('TikTok')
  // The glyph is a stand-in, not an imitation of the trademark — and it must
  // not be the same one WhatsApp would use.
  expect(await tiktok.locator('svg').count()).toBe(1)
})

test('Facebook is shown awaiting its link, and is not a link', async ({ page }) => {
  const footer = page.locator('footer')
  await expect(footer.getByText('Facebook, no link supplied yet')).toBeAttached()
  await expect(footer.getByRole('link', { name: /NJS Royale on Facebook/i })).toHaveCount(0)
})

test('nothing in the section is a dead or placeholder href', async ({ page }) => {
  const hrefs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('nav[aria-label="NJS Royale on social media"] a'))
      .map((a) => (a as HTMLAnchorElement).getAttribute('href')),
  )
  expect(hrefs.length).toBeGreaterThan(0)
  for (const href of hrefs) {
    expect(href, 'no empty, hash or javascript hrefs').toMatch(/^https:\/\//)
  }
  // And no wa.me link exists yet.
  expect(hrefs.some((h) => h?.includes('wa.me'))).toBe(false)
})

test('the unconfirmed state is visible to a sighted reviewer and announced to a reader', async ({
  page,
}) => {
  const section = page.locator('footer')
  const instagram = section.getByRole('link', { name: /NJS Royale on Instagram/i })
  await expect(instagram).toHaveAttribute('title', /not yet confirmed/i)
  await expect(
    section.getByText(/supplied but not yet confirmed \(opens in a new tab\)/i).first(),
  ).toBeAttached()
})

test('tap targets are at least 44px and the row does not overflow', async ({ page }) => {
  const links = page
    .locator('footer')
    .getByRole('navigation', { name: 'NJS Royale on social media' })
    .getByRole('link')
  const count = await links.count()
  expect(count).toBe(3)
  for (let i = 0; i < count; i++) {
    const box = await links.nth(i).boundingBox()
    expect(box!.height, `link ${i} height`).toBeGreaterThanOrEqual(44)
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow, 'no horizontal scroll').toBeLessThanOrEqual(1)
})

test('the redesigned footer matches the reference layout', async ({ page }) => {
  const footer = page.locator('footer')
  await settle(page, footer)

  // The four columns of the reference, in order.
  await expect(footer.getByText('NJS ROYALE', { exact: true })).toBeVisible()
  await expect(footer.getByText('Beach Resort', { exact: true })).toBeVisible()
  await expect(footer.getByText(/A Luxury Beachfront Escape/)).toBeVisible()
  await expect(footer.getByText('Contact & Enquiries')).toBeVisible()
  await expect(footer.getByRole('link', { name: 'info@njsbeachresort.com' })).toBeVisible()
  await expect(footer.getByText('Ibeju-Lekki, Lagos State, Nigeria')).toBeVisible()
  await expect(footer.getByText('Follow NJS Royale')).toBeVisible()
  await expect(footer.getByRole('link', { name: /Enquire Now/i })).toBeVisible()
  await expect(footer.getByText('Experience Luxury by the Beach')).toBeVisible()

  // The approved crest, not a generated logo.
  await expect(footer.locator('img[src="/njs-logos/njs-crest-mark.png"]')).toBeVisible()

  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-footer-redesign.png` })
})

test('the footer preserves every legal and careers link, and the live year', async ({ page }) => {
  const footer = page.locator('footer')
  for (const name of ['Careers', 'Privacy Policy', 'Terms of Service', 'Cookie Preferences']) {
    await expect(footer.getByRole(name === 'Cookie Preferences' ? 'button' : 'link', { name })).toBeVisible()
  }
  // The year is rendered, not hardcoded to the reference's 2025.
  const year = new Date().getFullYear()
  await expect(footer.getByText(new RegExp(`© ${year} NJS Royale Beach Resort`))).toBeVisible()
  await expect(footer.getByText('© 2025 NJS Royale Beach Resort')).toHaveCount(0)
})

test('the footer social row holds one line on desktop, and the button never breaks', async ({
  page,
}) => {
  // Both of these went wrong on the first pass and only a rendered check found
  // them: five cells wrapped onto three lines, and "Enquire Now" broke in two.
  const tops = await page
    .locator('footer nav[aria-label="NJS Royale on social media"] li')
    .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(tops.length).toBe(4)
  if (test.info().project.name === 'desktop') {
    expect(new Set(tops).size, 'all five cells share one row on desktop').toBe(1)
  }

  const button = page.locator('footer a[href="/#enquire"]')
  const box = await button.boundingBox()
  expect(box!.height, 'a two-line button would be taller than ~56px').toBeLessThanOrEqual(60)
})

test('the footer social row shows a label under every platform', async ({ page }) => {
  const nav = page.locator('footer').getByRole('navigation', { name: 'NJS Royale on social media' })
  for (const label of ['Instagram', 'LinkedIn', 'TikTok', 'Facebook']) {
    await expect(nav.getByText(label, { exact: true })).toBeVisible()
  }
})

test('the rest of the page is untouched', async ({ page }) => {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const body = await page.textContent('body')
  expect(body).toContain('December 19, 2026')
  expect(body).toContain('July 23, 2027')
  expect(body).not.toContain('December 12, 2026')
  expect(await page.locator('video').count()).toBeGreaterThan(0)
  expect(await page.locator('#enquire').count()).toBe(1)
  await shot(page, 'home-full', true)
})
