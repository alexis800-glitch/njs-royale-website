import { expect, test, type Page } from '@playwright/test'

// The ticketing journey, rendered.
//
// It runs against a real build served with VERCEL_ENV=preview, because that is
// the only environment where the ticketing pages exist at all — on a production
// build they 404 by design, which is the point of the gate rather than
// something to work around.
//
// Screenshots land in e2e/screenshots, which is gitignored: generated output is
// never committed.

const SHOTS = 'e2e/screenshots'
const EVENT = '/events/phase-one-opening'

/**
 * The order and mock-decide endpoints are same-origin only, because a ticket
 * order is submitted by our own page and a request from anywhere else is either
 * a mistake or a forgery. Playwright's request context sends no Origin header
 * of its own, so these tests supply one — which is also a small proof that the
 * same-origin rule is actually in force.
 */
const ORIGIN = 'http://127.0.0.1:3410'
const SAME_ORIGIN = { origin: ORIGIN, 'content-type': 'application/json' }

const KEYS = {
  admin: 'e2e-ticketing-admin-key-not-a-secret',
  finance: 'e2e-finance-key-not-a-secret-value',
  entrance: 'e2e-entrance-key-not-a-secret-value',
  management: 'e2e-management-key-not-a-secret-val',
}

/** Waits for framer-motion to finish, so a screenshot is not taken mid-fade. */
async function settle(page: Page, locator: ReturnType<Page['locator']>) {
  await locator.scrollIntoViewIfNeeded()
  await expect
    .poll(
      async () =>
        locator.evaluate((el) => {
          const animated = el.closest('[style*="opacity"]') ?? el
          return Number(getComputedStyle(animated as Element).opacity)
        }),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(0.99)
  await page.waitForTimeout(150)
}

async function shot(page: Page, name: string, full = false) {
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${name}.png`, fullPage: full })
}

async function signIn(page: Page, key: string) {
  await page.getByLabel('Staff key').fill(key)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

/** Adds `quantity` of a category using its own labelled stepper. */
async function add(page: Page, category: string, quantity: number) {
  const button = page.getByRole('button', { name: `Add one ${category}` })
  for (let i = 0; i < quantity; i++) await button.click()
}

// ---------------------------------------------------------------------------
// The event page
// ---------------------------------------------------------------------------

test('the event page shows the three categories, the date and the prototype banner', async ({ page }) => {
  await page.goto(EVENT)

  await expect(page.getByRole('heading', { level: 1 })).toContainText('Phase One Opening')
  await expect(page.getByText('Saturday, December 19, 2026')).toBeVisible()
  await expect(page.getByText('11:00 a.m. until midnight')).toBeVisible()

  for (const category of ['Regular', 'VIP', 'Table for 6']) {
    await expect(page.getByRole('heading', { name: category, exact: true })).toBeVisible()
  }
  // The table says what it admits, because that is the whole distinction.
  await expect(page.getByText('Admits 6')).toBeVisible()

  // Nobody should be able to mistake this for a live sale.
  await expect(page.getByText('Prototype', { exact: true })).toBeVisible()
  await expect(page.getByText(/No money moves and no ticket is real/)).toBeVisible()

  await settle(page, page.getByRole('heading', { name: 'Regular', exact: true }))
  await shot(page, 'event-page', true)
})

test('every displayed price is labelled as an indicative placeholder', async ({ page }) => {
  // The commercial boundary, rendered: NJS has not approved prices, so no
  // number may appear without saying it is not an NJS price.
  await page.goto(EVENT)
  const labels = page.getByText('Indicative placeholder — not an NJS price')
  await expect(labels).toHaveCount(3)
})

test('the subtotal is labelled a subtotal, not a total payable', async ({ page }) => {
  await page.goto(EVENT)
  await add(page, 'Regular', 2)
  await expect(page.getByRole('term').filter({ hasText: 'Ticket subtotal' })).toBeVisible()
  await expect(page.getByText(/Taxes and any service charge are not yet confirmed/)).toBeVisible()
})

test('the running subtotal and admission count follow the selection', async ({ page }) => {
  await page.goto(EVENT)
  const summary = page.getByRole('complementary')

  // The subtotal, specifically: with only one category chosen the line total
  // carries the same figure, so a loose text match would pass on the wrong one.
  const subtotal = summary.getByRole('definition')

  await add(page, 'Regular', 2)
  await expect(summary.getByText('2 × Regular')).toBeVisible()
  await expect(subtotal).toHaveText('₦20,000')

  await add(page, 'Table for 6', 1)
  await expect(summary.getByText('1 × Table for 6')).toBeVisible()
  // 2 Regular (1 each) + 1 table (6) = 8 guests.
  await expect(summary.getByText('8 guests admitted')).toBeVisible()
  await expect(subtotal).toHaveText('₦320,000')

  await settle(page, summary)
  await shot(page, 'event-selection')
})

test('a quantity cannot be driven below zero', async ({ page }) => {
  await page.goto(EVENT)
  const remove = page.getByRole('button', { name: 'Remove one Regular' })
  await expect(remove).toBeDisabled()
  await add(page, 'Regular', 1)
  await expect(remove).toBeEnabled()
  await remove.click()
  await expect(page.getByRole('status', { name: 'Regular quantity' })).toHaveText('0')
  await expect(remove).toBeDisabled()
})

test('submitting with nothing chosen is not possible', async ({ page }) => {
  await page.goto(EVENT)
  await expect(page.getByRole('button', { name: /Continue to payment/ })).toBeDisabled()
})

test('missing guest details are reported, and nothing is submitted', async ({ page }) => {
  await page.goto(EVENT)
  await add(page, 'Regular', 1)
  await page.getByRole('button', { name: /Continue to payment/ }).click()

  await expect(page.getByText('Enter the lead guest’s full name.')).toBeVisible()
  await expect(page.getByText('Enter an email address — the tickets are sent to it.')).toBeVisible()
  await expect(page.getByText('Enter a telephone number.')).toBeVisible()
  // Still on the event page: no order was created.
  await expect(page).toHaveURL(new RegExp(`${EVENT}$`))
})

// ---------------------------------------------------------------------------
// The full journey: selection to an issued ticket
// ---------------------------------------------------------------------------

async function fillGuest(page: Page, email: string) {
  await page.getByLabel('Full name').fill('Reviewer Test')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Telephone').fill('0814 308 5252')
  await page.getByLabel(/I understand NJS Royale will use these details/).check()
}

test('card payment: selection, mock checkout, and a QR ticket is issued', async ({ page }) => {
  await page.goto(EVENT)
  await add(page, 'Regular', 2)
  await add(page, 'Table for 6', 1)
  await fillGuest(page, 'card@example.test')

  await page.getByRole('button', { name: /Continue to payment/ }).click()

  // The guest LEAVES the site for the provider's own page. That departure and
  // return is the part of the flow worth rehearsing.
  await expect(page.getByRole('heading', { name: 'This is not a real checkout' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Card is declined' })).toBeVisible()
  await shot(page, 'mock-checkout')

  await page.getByRole('button', { name: 'Payment succeeds' }).click()

  // Back on the order page, with tickets.
  await expect(page.getByText('Your place is')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Tickets issued', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: /3 tickets issued/ })).toBeVisible()

  // One ticket per unit: 2 Regular + 1 table = 3 tickets, admitting 8.
  const qrCodes = page.locator('svg[role="img"][aria-label^="Ticket T-"]')
  await expect(qrCodes).toHaveCount(3)
  await expect(page.getByText('6 guests — 0 admitted, 6 to come')).toBeVisible()

  await settle(page, page.getByRole('heading', { name: /3 tickets issued/ }))
  await shot(page, 'order-confirmed', true)
})

test('a declined card does not issue a ticket', async ({ page }) => {
  await page.goto(EVENT)
  await add(page, 'Regular', 1)
  await fillGuest(page, 'declined@example.test')
  await page.getByRole('button', { name: /Continue to payment/ }).click()

  await expect(page.getByRole('heading', { name: 'This is not a real checkout' })).toBeVisible()
  await page.getByRole('button', { name: 'Card is declined' }).click()

  await expect(page).toHaveURL(/\/order\//, { timeout: 20_000 })
  await expect(page.getByText('Tickets issued', { exact: true })).toHaveCount(0)
  await expect(page.locator('svg[role="img"][aria-label^="Ticket T-"]')).toHaveCount(0)
  await shot(page, 'order-declined')
})

test('bank transfer: held for verification, no tickets, and no invented account number', async ({ page }) => {
  await page.goto(EVENT)
  await add(page, 'VIP', 2)
  await fillGuest(page, 'transfer@example.test')
  await page.getByLabel(/Direct bank transfer/).check()
  await page.getByRole('button', { name: /Reserve and pay by transfer/ }).click()

  await expect(page.getByText('Held, pending')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Awaiting verification')).toBeVisible()

  // A declaration is not a payment.
  await expect(page.locator('svg[role="img"][aria-label^="Ticket T-"]')).toHaveCount(0)
  await expect(page.getByText(/A screenshot or a reference number is not confirmation/)).toBeVisible()
  // And no account number is fabricated.
  await expect(page.getByText(/We will send you the NJS company account details/)).toBeVisible()

  await settle(page, page.getByRole('heading', { level: 1 }))
  await shot(page, 'order-transfer', true)
})

// ---------------------------------------------------------------------------
// The entrance console
// ---------------------------------------------------------------------------

test('the gate admits a table in instalments and then refuses a seventh guest', async ({ page, request }) => {
  // Buy a table through the API so the browser test is about the gate, not
  // about repeating the purchase journey.
  const submission = await (await request.get('/api/ticketing/orders')).json()
  const created = await (
    await request.post('/api/ticketing/orders', {
      headers: SAME_ORIGIN,
      data: {
        eventSlug: 'phase-one-opening',
        method: 'paystack',
        submissionId: submission.submissionId,
        fields: {
          fullName: 'Gate Test',
          email: 'gate@example.test',
          phone: '08143085252',
          quantities: { 'table-6': 1 },
        },
      },
    })
  ).json()
  expect(created.ok).toBe(true)

  const providerRef = `MOCK-${created.reference}`
  const decided = await (
    await request.post('/api/ticketing/mock-decide', {
      headers: SAME_ORIGIN,
      data: { providerRef, outcome: 'succeeded' },
    })
  ).json()
  expect(decided.ok).toBe(true)
  const settled = await request.post('/api/ticketing/webhook', {
    headers: { 'x-mock-signature': decided.webhookSignature, 'content-type': 'application/json' },
    data: decided.webhookBody,
  })
  expect(settled.ok()).toBe(true)

  // Read the ticket's code off the order page, as an operator would from a phone.
  await page.goto(`/events/phase-one-opening/order/${created.reference}`)
  const label = await page
    .locator('svg[role="img"][aria-label^="Ticket T-"]')
    .first()
    .getAttribute('aria-label')
  const serial = label!.replace('Ticket ', '')
  expect(serial).toMatch(/^T-[0-9A-HJKMNP-TV-Z]{8}$/)

  // A forged signature is refused even though the serial is real.
  const forged = await (
    await request.post('/api/ticketing/gate', {
      headers: { 'x-njs-staff-key': KEYS.entrance, 'content-type': 'application/json' },
      data: { action: 'check', payload: `NJS1:${serial}:AAAAAAAAAAAAAAAA` },
    })
  ).json()
  expect(forged.ok).toBeFalsy()

  // Entrance staff must NOT be able to read a payload back from a reference:
  // that would let them admit people who never presented a ticket.
  const refusedLookup = await request.get(
    `/api/ticketing/tickets?reference=${created.reference}`,
    { headers: { 'x-njs-staff-key': KEYS.entrance } },
  )
  expect(refusedLookup.status()).toBe(403)

  // Ticketing Administration may, because somebody has to be able to resend a
  // ticket to a guest who lost the email. That is how the test gets the code a
  // scanner would read off the printed symbol.
  const lookup = await (
    await request.get(`/api/ticketing/tickets?reference=${created.reference}`, {
      headers: { 'x-njs-staff-key': KEYS.admin },
    })
  ).json()
  expect(lookup.ok).toBe(true)
  const toScan: string = lookup.tickets[0].qrPayload
  expect(toScan).toMatch(/^NJS1:T-/)

  await page.goto('/ticketing-admin/gate')
  await signIn(page, KEYS.entrance)
  await expect(page.getByRole('heading', { name: 'Ticket Check' })).toBeVisible()
  await shot(page, 'gate-console')

  await page.getByLabel('Ticket code').fill(toScan)
  await page.getByRole('button', { name: 'Check only' }).click()

  await expect(page.getByText('0 of 6 admitted, 6 still to come')).toBeVisible()
  await page.getByLabel('How many are arriving now?').fill('4')
  await page.getByRole('button', { name: 'Admit 4' }).click()
  await expect(page.getByText(/admitted 4, 2 of 6 still to come/)).toBeVisible()
  await shot(page, 'gate-admitted-partial')

  // The remaining two arrive later, on the same code.
  await page.getByLabel('Ticket code').fill(toScan)
  await page.getByRole('button', { name: 'Check only' }).click()
  await expect(page.getByText('4 of 6 admitted, 2 still to come')).toBeVisible()
  await page.getByLabel('How many are arriving now?').fill('2')
  await page.getByRole('button', { name: 'Admit 2' }).click()
  await expect(page.getByText(/table complete/)).toBeVisible()

  // A used table reads as a STOP on a plain check, not as a neutral state.
  await page.getByLabel('Ticket code').fill(toScan)
  await page.getByRole('button', { name: 'Check only' }).click()
  const refusal = page.getByRole('alert', { name: 'Ticket refused' })
  await expect(refusal).toContainText('Do not admit')
  await expect(page.getByText(/all 6 guests are already in/)).toBeVisible()
  // And there is no way to admit a seventh.
  await expect(page.getByRole('button', { name: /^Admit/ })).toHaveCount(0)
  await shot(page, 'gate-table-complete')
})

test('the gate refuses nonsense with a clear instruction not to admit', async ({ page }) => {
  await page.goto('/ticketing-admin/gate')
  await signIn(page, KEYS.entrance)
  await page.getByLabel('Ticket code').fill('not-a-ticket')
  await page.getByRole('button', { name: 'Check only' }).click()
  await expect(page.getByRole('alert', { name: 'Ticket refused' })).toContainText('Do not admit')
  await shot(page, 'gate-refused')
})

// ---------------------------------------------------------------------------
// The dashboard
// ---------------------------------------------------------------------------

test('the dashboard shows sales, capacity and reconciliation to Finance', async ({ page }) => {
  await page.goto('/ticketing-admin')
  await signIn(page, KEYS.finance)

  await expect(page.getByRole('heading', { level: 1 })).toContainText('NJS Royale')
  await expect(page.getByText('Finance', { exact: true })).toBeVisible()
  await expect(page.getByText('Verified revenue').first()).toBeVisible()
  await expect(page.getByText('Declared, not verified')).toBeVisible()
  await expect(page.getByRole('table').first()).toBeVisible()

  await settle(page, page.getByRole('heading', { level: 1 }))
  await shot(page, 'dashboard-finance', true)
})

test('entrance staff see admissions and NO revenue anywhere in the response', async ({ page, request }) => {
  // The separation that matters most. Checked at the API, not just in the UI:
  // a figure hidden in the markup is a figure anyone can read in the network tab.
  const response = await request.get('/api/ticketing/reports', {
    headers: { 'x-njs-staff-key': KEYS.entrance },
  })
  const body = await response.json()
  expect(body.ok).toBe(true)
  expect(body.role).toBe('entrance')
  expect(body.sales).toBeUndefined()
  expect(body.outstanding).toBeUndefined()
  expect(body.reconciliation).toBeUndefined()
  expect(body.orders).toBeUndefined()
  expect(body.admissions).toBeDefined()
  // No guest email either.
  expect(JSON.stringify(body)).not.toContain('@example.test')

  await page.goto('/ticketing-admin')
  await signIn(page, KEYS.entrance)
  await expect(page.getByText('Guests admitted')).toBeVisible()
  await expect(page.getByText('Verified revenue')).toHaveCount(0)
  await shot(page, 'dashboard-entrance', true)
})

test('Management can read money but cannot be offered an action that changes anything', async ({ request }) => {
  const body = await (
    await request.get('/api/ticketing/reports', { headers: { 'x-njs-staff-key': KEYS.management } })
  ).json()
  expect(body.role).toBe('management')
  expect(body.reconciliation).toBeDefined()
  expect(body.permissions).not.toContain('payment:refund')
  expect(body.permissions).not.toContain('transfer:verify')
  expect(body.permissions).not.toContain('gate:admit')
})

test('an unauthenticated reports request is refused', async ({ request }) => {
  const response = await request.get('/api/ticketing/reports')
  expect(response.status()).toBe(401)
})

test('only Finance may confirm a transfer', async ({ request }) => {
  const response = await request.post('/api/ticketing/transfers', {
    headers: { 'x-njs-staff-key': KEYS.entrance, 'content-type': 'application/json' },
    data: { reference: 'NJS-D19-AAAAAA', bankReference: 'X', confirmedAmountMinor: 100 },
  })
  expect(response.status()).toBe(403)
})

// ---------------------------------------------------------------------------
// The rest of the site is untouched
// ---------------------------------------------------------------------------

test('the homepage still renders and still carries the approved dates', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText(/December 19, 2026/).first()).toBeVisible()
  await expect(page.getByText(/July 23, 2027/).first()).toBeVisible()
  // No ticketing surface has leaked onto the public site.
  await expect(page.getByRole('link', { name: /Buy tickets/i })).toHaveCount(0)
})

test('an order posted from another origin is refused', async ({ request }) => {
  const submission = await (await request.get('/api/ticketing/orders')).json()
  const response = await request.post('/api/ticketing/orders', {
    headers: { origin: 'https://not-njs.example', 'content-type': 'application/json' },
    data: {
      eventSlug: 'phase-one-opening',
      method: 'paystack',
      submissionId: submission.submissionId,
      fields: {
        fullName: 'Cross Origin',
        email: 'x@example.test',
        phone: '08143085252',
        quantities: { regular: 1 },
      },
    },
  })
  expect(response.status()).toBe(403)
})

test('a webhook with no signature is refused, and with a forged one too', async ({ request }) => {
  // No same-origin rule applies here — a provider's server is not same-origin —
  // so the signature is the only thing standing between a stranger and a free
  // ticket.
  const body = JSON.stringify({ providerRef: 'MOCK-NJS-D19-AAAAAA', outcome: 'succeeded' })
  const unsigned = await request.post('/api/ticketing/webhook', {
    headers: { 'content-type': 'application/json' },
    data: body,
  })
  expect(unsigned.status()).toBe(401)

  const forged = await request.post('/api/ticketing/webhook', {
    headers: { 'content-type': 'application/json', 'x-mock-signature': 'f'.repeat(64) },
    data: body,
  })
  expect(forged.status()).toBe(401)
})

test('a mistyped staff key is rejected at sign-in, not at the first scan', async ({ page }) => {
  // At a gate, staff must learn they are not signed in while they still have
  // time to do something about it.
  await page.goto('/ticketing-admin/gate')
  await signIn(page, 'not-a-real-staff-key-at-all-whatsoever')
  await expect(page.getByLabel('Staff key')).toBeVisible()
  await expect(page.getByRole('alert', { name: 'Sign-in problem' })).toContainText(
    'That key was not accepted',
  )
  await expect(page.getByRole('heading', { name: 'Ticket Check' })).toHaveCount(0)
})

// ---------------------------------------------------------------------------
// Staff identity over HTTP — D7
// ---------------------------------------------------------------------------
//
// No named accounts exist on this build: the in-memory directory starts empty
// and there is deliberately no route that creates one. Provisioning is
// scripts/ticketing-staff.ts, run by a person against the ticketing database,
// because an endpoint that mints staff accounts is an endpoint worth attacking.
//
// So these tests cover the HTTP surface as it behaves today — the shared-key
// fallback resolving to a role and to nobody, and sign-in refusing uniformly —
// which is what matters before accounts are provisioned.

test('the whoami endpoint names the role, says it is a shared key, and names no person', async ({
  request,
}) => {
  const response = await request.get('/api/ticketing/staff', {
    headers: { 'x-njs-staff-key': KEYS.entrance },
  })
  expect(response.status()).toBe(200)
  const body = await response.json()
  expect(body.role).toBe('entrance')
  expect(body.via).toBe('shared-key')
  // Null is the measure of the gap D7 closes: an admission recorded this way
  // cannot answer "who let this person in".
  expect(body.accountId).toBeNull()
  expect(body.permissions).toContain('gate:admit')
  expect(body.permissions).not.toContain('report:finance')
})

test('whoami refuses without a credential', async ({ request }) => {
  expect((await request.get('/api/ticketing/staff')).status()).toBe(401)
  const wrong = await request.get('/api/ticketing/staff', {
    headers: { 'x-njs-staff-key': 'not-a-key-but-long-enough-to-try' },
  })
  expect(wrong.status()).toBe(401)
})

test('a presented token is refused and does NOT fall back to a shared key', async ({ request }) => {
  // Falling through would silently demote a named member of staff to an
  // anonymous role, losing the person from the audit trail at exactly the
  // moment something has gone wrong.
  const response = await request.get('/api/ticketing/staff', {
    headers: {
      'x-njs-staff-token': 'a-token-that-was-never-issued-at-all',
      'x-njs-staff-key': KEYS.entrance,
    },
  })
  expect(response.status()).toBe(401)
})

test('sign-in refuses uniformly, whatever is wrong with the attempt', async ({ request }) => {
  const messages = new Set<string>()
  for (const data of [
    { action: 'sign-in', username: 'nobody.at.all', passphrase: 'anchor-beacon-canvas-dolphin' },
    { action: 'sign-in', username: '', passphrase: 'anchor-beacon-canvas-dolphin' },
    { action: 'sign-in', username: 'ada.gate', passphrase: '' },
    { action: 'sign-in', username: 'ADA.GATE', passphrase: 'wrong-wrong-wrong-wrong' },
  ]) {
    const response = await request.post('/api/ticketing/staff', { headers: SAME_ORIGIN, data })
    expect(response.status()).toBe(401)
    const body = await response.json()
    expect(body.ok).toBe(false)
    messages.add(body.message)
    // The submitted passphrase must not be echoed back, and no token issued.
    // The word "passphrase" DOES appear, in the refusal's wording; what must
    // not appear is the value that was sent.
    if (data.passphrase) expect(JSON.stringify(body)).not.toContain(data.passphrase)
    expect(body.token).toBeUndefined()
  }
  expect(messages.size).toBe(1)
})

test('sign-out always succeeds, and says nothing about the token', async ({ request }) => {
  const response = await request.post('/api/ticketing/staff', {
    headers: { ...SAME_ORIGIN, 'x-njs-staff-token': 'never-issued' },
    data: { action: 'sign-out' },
  })
  // Whether that token was valid is not something an unsigned-in caller needs
  // to learn from a sign-out.
  expect(response.status()).toBe(200)
  expect((await response.json()).ok).toBe(true)
})

test('sign-in is same-origin only', async ({ request }) => {
  const response = await request.post('/api/ticketing/staff', {
    headers: { origin: 'https://not-njs.example', 'content-type': 'application/json' },
    data: { action: 'sign-in', username: 'ada.gate', passphrase: 'anchor-beacon-canvas' },
  })
  expect(response.status()).toBe(403)
})

test('an unknown staff action is refused', async ({ request }) => {
  const response = await request.post('/api/ticketing/staff', {
    headers: SAME_ORIGIN,
    data: { action: 'make-me-an-admin', username: 'ada', passphrase: 'x' },
  })
  expect(response.status()).toBe(400)
})

test('the session endpoint reports the mechanism and whether the store is durable', async ({
  request,
}) => {
  const response = await request.get('/api/ticketing/session', {
    headers: { 'x-njs-staff-key': KEYS.management },
  })
  expect(response.status()).toBe(200)
  const body = await response.json()
  expect(body.role).toBe('management')
  expect(body.via).toBe('shared-key')
  expect(body.namedAccountsRequired).toBe(false)
  // No TICKETING_DATABASE_URL on this build, so the in-memory store — which
  // cannot sell a ticket. A console that could not tell the difference is a
  // console that lets the prototype period run on unnoticed.
  expect(body.durableStore).toBe(false)
})

test('every ticketing endpoint still refuses an unsigned request', async ({ request }) => {
  for (const path of [
    '/api/ticketing/reports',
    '/api/ticketing/session',
    '/api/ticketing/staff',
    '/api/ticketing/tickets',
  ]) {
    expect((await request.get(path)).status(), path).toBe(401)
  }
})
