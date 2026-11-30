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
    Facebook: 'https://www.facebook.com/share/1DeVSXubSJ/?mibextid=wwXIfr',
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

test('Facebook is now a clickable but unconfirmed link', async ({ page }) => {
  const footer = page.locator('footer')
  // No longer a placeholder: the share link is recorded, so it can be opened
  // and checked. It stays unpublished until someone confirms the destination.
  await expect(footer.getByText('Facebook, no link supplied yet')).toHaveCount(0)
  const fb = footer.getByRole('link', { name: /NJS Royale on Facebook/i })
  await expect(fb).toHaveAttribute('title', /not yet confirmed/i)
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
  expect(count).toBe(4)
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
  await expect(footer.getByRole('link', { name: '0704 732 4244' })).toHaveAttribute(
    'href',
    'tel:+2347047324244',
  )
  await expect(footer.getByRole('link', { name: '0814 308 5252' })).toHaveAttribute(
    'href',
    'tel:+2348143085252',
  )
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

  // By role, not by href: the button's destination changed from a jump link
  // to a mailto, and a selector tied to the old href silently matched nothing.
  const button = page.locator('footer').getByRole('link', { name: /Enquire Now/i })
  const box = await button.boundingBox()
  expect(box!.height, 'a two-line button would be taller than ~56px').toBeLessThanOrEqual(60)
})

test('contact details appear once, in the footer, and the phone is callable', async ({ page }) => {
  // The grid that used to repeat these a few hundred pixels above is gone.
  const enquiry = page.locator('#enquire')
  await expect(enquiry).toBeVisible()
  for (const label of ['Location', 'Telephone', 'General Enquiries']) {
    await expect(enquiry.getByText(label, { exact: true })).toHaveCount(0)
  }

  // Each detail is now in the footer, once.
  const footer = page.locator('footer')
  await expect(footer.getByRole('link', { name: 'info@njsbeachresort.com' })).toHaveCount(1)
  await expect(footer.getByRole('link', { name: '0704 732 4244' })).toHaveCount(1)
  await expect(footer.getByRole('link', { name: '0814 308 5252' })).toHaveCount(1)
  await expect(footer.getByText('Ibeju-Lekki, Lagos State, Nigeria')).toHaveCount(1)

  // Page-wide, email and phone are unique. The address is NOT asserted unique:
  // the Location section carries it in an <address> element and in the map
  // panel, which is where a visitor expects to find it. The duplicate that was
  // removed was the contact grid inside #enquire, checked above.
  await expect(page.getByRole('link', { name: 'info@njsbeachresort.com' })).toHaveCount(1)
  // Restaurant number: footer + the dining section, and nowhere else.
  await expect(page.getByRole('link', { name: '0704 732 4244' })).toHaveCount(2)

  // The enquiry CTA, booking note and approved dates all survive.
  await expect(enquiry.getByRole('link', { name: 'Call to Enquire' })).toBeVisible()
  await expect(enquiry.getByRole('link', { name: 'About Phase One' })).toBeVisible()
  await expect(enquiry).toContainText('Online booking is not yet live')
  await expect(enquiry).toContainText('December 19, 2026')
  await expect(enquiry).toContainText('July 23, 2027')
})

test('the enquiry section meets the footer without a gap', async ({ page }) => {
  // Settle first. The section's content is a framer-motion fade-and-rise, so
  // measuring before it finishes reads the pre-animation transform and
  // understates the tail by exactly the 36px it travels.
  const enquiry = page.locator('#enquire')
  await settle(page, enquiry)

  const gap = await page.evaluate(() => {
    const section = document.querySelector('#enquire')!
    const content = section.firstElementChild!
    const sectionBottom = section.getBoundingClientRect().bottom
    return {
      sectionsTouch: Math.round(
        document.querySelector('footer')!.getBoundingClientRect().top - sectionBottom,
      ),
      tailSpace: Math.round(sectionBottom - content.getBoundingClientRect().bottom),
    }
  })

  expect(gap.sectionsTouch, 'the footer should begin where the section ends').toBeLessThanOrEqual(1)
  // Breathing room, not a void. Before the grid was removed this tail was the
  // grid plus a full py-32; it is now a single padding step.
  expect(gap.tailSpace, 'dead space below the last line').toBeLessThanOrEqual(110)
  expect(gap.tailSpace, 'but the section should not jam into the footer').toBeGreaterThan(40)
})

test('the telephone and email links are well formed and actionable', async ({ page }) => {
  const footer = page.locator('footer')

  // Telephone — retained as a tel: link, which is what opens the dialler on a
  // phone and the Phone app on a Mac.
  await expect(footer.getByRole('link', { name: '0704 732 4244' })).toHaveAttribute(
    'href',
    'tel:+2347047324244',
  )
  await expect(footer.getByRole('link', { name: '0814 308 5252' })).toHaveAttribute(
    'href',
    'tel:+2348143085252',
  )

  // The enquiry section's Call to Enquire keeps the same behaviour.
  // Call to Enquire dials General Enquiries, not the restaurant.
  await expect(page.locator('#enquire').getByRole('link', { name: 'Call to Enquire' })).toHaveAttribute(
    'href',
    'tel:+2348143085252',
  )

  // Email row.
  await expect(footer.getByRole('link', { name: 'info@njsbeachresort.com' })).toHaveAttribute(
    'href',
    'mailto:info@njsbeachresort.com',
  )

  // The gold button is now an email action with a subject, not a jump link.
  const cta = footer.getByRole('link', { name: /Enquire Now/i })
  const href = await cta.getAttribute('href')
  expect(href, 'the button must open an email, not scroll').not.toBe('/#enquire')
  expect(href!.startsWith('mailto:info@njsbeachresort.com?subject=')).toBe(true)

  // The subject must be properly encoded, or mail clients truncate it at the
  // first space.
  const subject = new URL(href!).searchParams.get('subject')
  expect(subject).toBe('Enquiry — NJS Royale Beach Resort')
  expect(href).not.toContain(' ')

  // No body: a pre-filled enquiry asking for dates would read as a booking
  // request, and no booking functionality is approved.
  expect(href).not.toContain('body=')
})

test('the enquiry button says where it goes', async ({ page }) => {
  const cta = page.locator('footer').getByRole('link', { name: /Enquire Now/i })
  // Visible: an envelope rather than the reference's arrow.
  expect(await cta.locator('svg').count()).toBe(1)
  // Announced: the accessible name states the action.
  await expect(cta).toContainText('Enquire Now')
  await expect(cta.getByText('by email, opens your email application')).toBeAttached()
})

test('no booking or reservation form was introduced', async ({ page }) => {
  const footer = page.locator('footer')
  expect(await footer.locator('form, input, select, textarea').count()).toBe(0)
  const body = (await page.textContent('body')) ?? ''
  expect(body).toContain('Online booking is not yet live')
})

test('both authorised numbers are labelled, callable, and the old one is gone', async ({
  page,
}) => {
  const footer = page.locator('footer')
  await expect(footer.getByText('Restaurant Reservations')).toBeVisible()
  await expect(footer.getByText('General Enquiries')).toBeVisible()
  await expect(footer.getByRole('link', { name: '0704 732 4244' })).toHaveAttribute(
    'href',
    'tel:+2347047324244',
  )
  await expect(footer.getByRole('link', { name: '0814 308 5252' })).toHaveAttribute(
    'href',
    'tel:+2348143085252',
  )

  // The withdrawn number must not appear anywhere in the rendered page.
  const html = await page.content()
  expect(html).not.toContain('533 4158')
  expect(html).not.toContain('7075334158')
})

test('the restaurant number appears in the dining section, kept apart from rooms', async ({
  page,
}) => {
  const dining = page.locator('#amenities')
  const link = dining.getByRole('link', { name: '0704 732 4244' })
  await expect(link).toHaveAttribute('href', 'tel:+2347047324244')
  await expect(dining.getByText('Restaurant Reservations')).toBeVisible()
  // Requirement 7: dining reservations are not guest-room reservations.
  await expect(dining).toContainText('Dining reservations only')
  await expect(dining).toContainText('July 23, 2027')
  // And no booking widget was introduced.
  expect(await dining.locator('form, input, select, textarea').count()).toBe(0)

  // Stated once in this section, not sprinkled through it.
  await expect(dining.getByRole('link', { name: '0704 732 4244' })).toHaveCount(1)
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
