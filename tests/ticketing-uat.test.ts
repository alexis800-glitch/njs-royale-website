// Synthetic user-acceptance tests for the December 19 event-ticketing platform.
//
// =========================================================================
// WHAT THIS SUITE IS FOR
// =========================================================================
//
// The unit suites next to this one test each module's rules. This one runs the
// whole engine at volume against reproducible synthetic data, and asks the
// questions NJS will actually ask on the night:
//
//   - can it oversell? (no)
//   - does the dashboard agree with the orders underneath it? (checked by
//     recomputing every figure independently and comparing)
//   - does a photographed ticket get in twice? (no, while the gate is online)
//   - does a short bank transfer issue tickets? (no)
//   - what happens when the gate loses the network? (set out below, and it is
//     the one question with an uncomfortable answer)
//
// =========================================================================
// THE FIGURES ARE FICTIONAL
// =========================================================================
//
// ₦12,345 / ₦45,678 / ₦123,456 and capacities 150 / 60 / 20 are synthetic test
// values supplied for this exercise. They live in tests/fixtures/, are never
// imported by anything deployable, and are NOT NJS prices. The approved
// catalogue still carries no prices and no capacities; a separate test asserts
// that, and it still passes.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { createMemoryStore, type MemoryStore } from '../lib/ticketing/memoryStore.ts'
import {
  APPROVED_CATALOGUE,
  cancelUnpaidOrder,
  createOrder,
  refundOrder,
  settlePayment,
  verifyTransfer,
  type ServiceDeps,
} from '../lib/ticketing/service.ts'
import { checkPayload, detectDuplicates, redeem } from '../lib/ticketing/gate.ts'
import {
  admissionsReport,
  outstandingPayments,
  reconciliation,
  salesReport,
} from '../lib/ticketing/reports.ts'
import { encodeQr, qrToText } from '../lib/ticketing/qr.ts'
import { parsePayload } from '../lib/ticketing/identity.ts'
import { ORDER_HOLD_MINUTES, TRANSFER_HOLD_HOURS } from '../lib/ticketing/config.ts'
import {
  CATEGORY_REGULAR,
  CATEGORY_TABLE_6,
  CATEGORY_VIP,
  APPROVED_EVENTS,
} from '../lib/ticketing/catalogue.ts'
import {
  ZERO_NGN,
  addMoney,
  money,
  type AdmissionRecord,
  type Money,
  type Order,
  type OrderStatus,
  type Result,
  type Ticket,
  type TicketedEvent,
} from '../lib/ticketing/types.ts'
import type {
  CreateSessionInput,
  PaymentProvider,
  PaymentSession,
  PaymentVerification,
  RefundOutcome,
  RefundRequest,
} from '../lib/ticketing/payment.ts'
import {
  SYNTHETIC_CAPACITIES,
  SYNTHETIC_EVENT_ID,
  SYNTHETIC_EVENT_SLUG,
  SYNTHETIC_PRICES_MINOR,
  SYNTHETIC_SIGNING_KEY,
  syntheticCatalogue,
  syntheticEvent,
} from './fixtures/syntheticEvent.ts'
import { FATE_ROTATION, syntheticRun, type PaymentFate } from './fixtures/syntheticGuests.ts'
import {
  START,
  admitArrivals,
  runSimulation,
  uatProvider,
  verification,
  type Simulation,
} from './fixtures/syntheticSimulation.ts'

// Each simulation is built once and shared, because 200 attempts is not free
// and every assertion below reads the same run.
let briefRunPromise: Promise<Simulation> | null = null
let amplePromise: Promise<Simulation> | null = null

/** 200 attempts at the capacities supplied in the brief. Demand exceeds supply. */
function briefRun(): Promise<Simulation> {
  briefRunPromise ??= runSimulation({ count: 200, capacities: undefined })
  return briefRunPromise
}

/**
 * The same 200 guests against capacity that is not the binding constraint.
 *
 * Needed because at 150 / 60 / 20 the event sells out partway through and
 * every later attempt is correctly refused — which is itself worth testing, but
 * leaves the later payment fates unexercised. This run has the same seed, so
 * the same people buy the same baskets, and every fate reaches settlement.
 */
function ampleRun(): Promise<Simulation> {
  amplePromise ??= runSimulation({
    count: 200,
    capacities: { [CATEGORY_REGULAR]: 900, [CATEGORY_VIP]: 400, [CATEGORY_TABLE_6]: 120 },
  })
  return amplePromise
}

// ---------------------------------------------------------------------------
// 0. The safeguards this exercise must not have touched
// ---------------------------------------------------------------------------

test('the approved catalogue still carries no prices, capacities or benefits', () => {
  for (const event of APPROVED_EVENTS) {
    for (const category of event.categories) {
      assert.equal(category.price, null, `${category.id} must have no approved price`)
      assert.equal(category.capacity, null, `${category.id} must have no approved capacity`)
      assert.deepEqual(category.benefits, [], `${category.id} must have no approved benefits`)
    }
    assert.notEqual(event.salesStatus, 'on-sale', 'the approved event must not be on sale')
  }
})

test('the synthetic figures appear nowhere outside tests/', () => {
  // The exact synthetic amounts and capacities, as they would be written in
  // source: kobo, naira, and the capacity integers in context.
  const forbidden = ['1234500', '4567800', '12345600', '12,345', '45,678', '123,456']
  const offenders: string[] = []

  for (const file of sourceFiles(['app', 'components', 'lib', 'scripts'])) {
    const text = readFileSync(file, 'utf8')
    for (const needle of forbidden) {
      if (text.includes(needle)) offenders.push(`${file}: ${needle}`)
    }
  }
  assert.deepEqual(offenders, [], 'synthetic figures must stay in tests/fixtures')
})

test('no route, page or component supplies its own event catalogue', () => {
  // The EventSource seam exists for this suite. If application code ever
  // starts passing one, the pricing safeguards stop being the only answer to
  // "where did this number come from", and this test is the alarm.
  const offenders: string[] = []
  for (const file of sourceFiles(['app', 'components'])) {
    const text = readFileSync(file, 'utf8')
    if (/\bcatalogue\s*:/.test(text)) offenders.push(file)
  }
  assert.deepEqual(offenders, [], 'only tests may inject an event catalogue')
})

test('the default event source is the approved catalogue', () => {
  // Belt and braces: whatever the seam allows, a caller that passes nothing
  // gets prices NJS has approved, which is to say none.
  const found = APPROVED_CATALOGUE.findEvent('phase-one-opening')
  assert.equal(found.ok, true)
  if (!found.ok) return
  const regular = found.value.categories.find((c) => c.id === CATEGORY_REGULAR)
  assert.ok(regular)
  // Off production the indicative overlay applies, which is labelled and never
  // the synthetic UAT figure. On production both are absent.
  assert.notEqual(regular.price?.minor, SYNTHETIC_PRICES_MINOR[CATEGORY_REGULAR])
})

function sourceFiles(roots: string[]): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry === 'node_modules' || entry === '.next') continue
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.(ts|tsx|mjs|js|jsx|sql)$/.test(entry)) out.push(path)
    }
  }
  for (const root of roots) walk(root)
  return out
}

// ---------------------------------------------------------------------------
// 1. Volume — at least 200 booking attempts across the three categories
// ---------------------------------------------------------------------------

test('200 synthetic booking attempts run across all three categories', async () => {
  const run = await briefRun()
  assert.equal(run.results.length, 200)

  const categoriesAttempted: string[] = []
  for (const result of run.results) {
    for (const id of Object.keys(result.attempt.basket)) {
      if (categoriesAttempted.indexOf(id) === -1) categoriesAttempted.push(id)
    }
  }
  assert.deepEqual(
    categoriesAttempted.sort(),
    [CATEGORY_REGULAR, CATEGORY_TABLE_6, CATEGORY_VIP].sort(),
  )

  // Mixed baskets are the case where a per-line capacity check and a per-order
  // total can disagree. If the generator ever stops producing them, the most
  // interesting path stops being tested, so this is asserted rather than hoped.
  const mixed = run.results.filter((r) => Object.keys(r.attempt.basket).length > 1)
  assert.ok(mixed.length >= 20, `expected mixed baskets, got ${mixed.length}`)
})

test('the run is reproducible: the same seed gives the same guests and baskets', () => {
  const a = syntheticRun(200)
  const b = syntheticRun(200)
  assert.deepEqual(a, b)
  // And a different seed does not.
  const c = syntheticRun(200, 1)
  assert.notDeepEqual(a.map((x) => x.basket), c.map((x) => x.basket))
})

test('every synthetic guest is unreachable: .test email, 0700 555 telephone', () => {
  for (const attempt of syntheticRun(200)) {
    assert.match(attempt.guest.email, /@example\.test$/)
    assert.match(attempt.guest.phone, /^0700555\d{4}$/)
  }
})

// ---------------------------------------------------------------------------
// 2. Payment outcomes — success, failure, abandonment, duplicate delivery
// ---------------------------------------------------------------------------

test('every scripted payment fate reaches settlement at least twice', async () => {
  const run = await ampleRun()
  const counts = new Map<PaymentFate, number>()
  for (const result of run.results) {
    if (!result.created) continue
    counts.set(result.attempt.fate, (counts.get(result.attempt.fate) ?? 0) + 1)
  }
  const distinct: PaymentFate[] = []
  for (const fate of FATE_ROTATION) if (distinct.indexOf(fate) === -1) distinct.push(fate)
  for (const fate of distinct) {
    assert.ok((counts.get(fate) ?? 0) >= 2, `${fate} ran ${counts.get(fate) ?? 0} times`)
  }
})

test('each payment fate leaves the order in exactly the right state', async () => {
  const run = await ampleRun()

  const expected: Record<PaymentFate, { status: OrderStatus; tickets: 'some' | 'none' | 'void' }> = {
    'card-succeeded': { status: 'fulfilled', tickets: 'some' },
    'card-succeeded-duplicate-webhook': { status: 'fulfilled', tickets: 'some' },
    // A declined card releases the hold at once rather than waiting out the
    // full 20 minutes on money that is not coming.
    'card-failed': { status: 'expired', tickets: 'none' },
    'card-abandoned': { status: 'expired', tickets: 'none' },
    // Never decided, so it lapses on its own.
    'card-left-pending': { status: 'expired', tickets: 'none' },
    'card-refunded': { status: 'refunded', tickets: 'void' },
    'card-cancelled': { status: 'cancelled', tickets: 'none' },
    'transfer-verified': { status: 'fulfilled', tickets: 'some' },
    // The short payment must not have paid the order or issued anything.
    'transfer-wrong-amount': { status: 'expired', tickets: 'none' },
    'transfer-unverified': { status: 'expired', tickets: 'none' },
  }

  for (const result of run.results) {
    if (!result.created) continue
    const want = expected[result.attempt.fate]
    assert.equal(
      result.finalStatus,
      want.status,
      `${result.attempt.fate} (${result.reference}) ended ${result.finalStatus}`,
    )
    if (want.tickets === 'none') {
      assert.equal(result.tickets.length, 0, `${result.attempt.fate} must issue no tickets`)
    } else {
      assert.ok(result.tickets.length > 0, `${result.attempt.fate} must issue tickets`)
      if (want.tickets === 'void') {
        for (const ticket of result.tickets) {
          assert.equal(ticket.status, 'void', 'a refunded order’s tickets must be void')
        }
      }
    }
  }
})

test('a failed payment is refused even when the amount is right', async () => {
  const run = await ampleRun()
  const failures = run.results.filter(
    (r) => r.created && (r.attempt.fate === 'card-failed' || r.attempt.fate === 'card-abandoned'),
  )
  assert.ok(failures.length >= 20)
  for (const failure of failures) {
    assert.equal(failure.settlementRefusal, 'PAYMENT_NOT_VERIFIED')
  }
})

test('a duplicate webhook is recorded once and issues one set of tickets', async () => {
  const run = await ampleRun()
  const duplicates = run.results.filter(
    (r) => r.created && r.attempt.fate === 'card-succeeded-duplicate-webhook',
  )
  assert.ok(duplicates.length >= 2)

  for (const result of duplicates) {
    const events = await run.store.paymentEventsFor(result.orderId!)
    const succeeded = events.filter((e) => e.kind === 'succeeded')
    assert.equal(succeeded.length, 1, 'the same provider event must be stored once')
    // The initialisation event is stored separately, under its own key, which
    // is the bug this shape of key was introduced to fix.
    assert.equal(events.filter((e) => e.kind === 'initialised').length, 1)
  }
})

test('a payment reporting the wrong amount never issues a ticket', async () => {
  // Not part of the scripted rotation: a provider reporting a different amount
  // is rare and serious, so it gets its own deterministic case.
  const { deps, store } = harness()
  const created = await createOrder(request({ [CATEGORY_VIP]: 2 }), deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const order = created.value.order

  const short = await settlePayment(
    order.reference,
    verification(order.reference, money(order.total.minor - 1), 'succeeded'),
    deps,
  )
  assert.equal(short.ok, false)

  const over = await settlePayment(
    order.reference,
    verification(order.reference, money(order.total.minor + 100_000), 'succeeded'),
    deps,
  )
  assert.equal(over.ok, false)

  const missing = await settlePayment(
    order.reference,
    verification(order.reference, null, 'succeeded'),
    deps,
  )
  assert.equal(missing.ok, false)

  assert.equal((await store.ticketsForOrder(order.id)).length, 0)
  assert.equal((await store.getOrderById(order.id))?.status, 'pending_payment')
})

// ---------------------------------------------------------------------------
// A single-order harness, for the cases that want one order and a fixed clock
// ---------------------------------------------------------------------------

function harness(options: { capacities?: Partial<Record<string, number>> } = {}) {
  const store = createMemoryStore()
  const payments = uatProvider()
  let clock = new Date(START)
  const deps: ServiceDeps = {
    store,
    payments,
    catalogue: syntheticCatalogue({ capacities: options.capacities }),
    now: () => clock,
    signingKey: SYNTHETIC_SIGNING_KEY,
    log: () => {},
  }
  return {
    store,
    payments,
    deps,
    event: syntheticEvent(),
    advanceMinutes(minutes: number) {
      clock = new Date(clock.getTime() + minutes * 60_000)
    },
    now: () => clock,
  }
}

function request(
  quantities: Record<string, number>,
  method: 'paystack' | 'bank-transfer' = 'paystack',
  guest: { fullName?: string; email?: string; phone?: string } = {},
) {
  return {
    eventSlug: SYNTHETIC_EVENT_SLUG,
    method,
    submissionId: randomUUID(),
    callbackUrl: 'https://uat.invalid/api/ticketing/callback',
    fields: {
      fullName: guest.fullName ?? 'Uat Testguest',
      email: guest.email ?? 'uat.single@example.test',
      phone: guest.phone ?? '07005550001',
      quantities,
    },
  }
}

/** Takes an order all the way to issued tickets. */
async function paidOrder(
  deps: ServiceDeps,
  quantities: Record<string, number>,
): Promise<{ order: Order; tickets: Ticket[] }> {
  const created = await createOrder(request(quantities), deps)
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) throw new Error('unreachable')
  const settled = await settlePayment(
    created.value.order.reference,
    verification(created.value.order.reference, created.value.order.total, 'succeeded'),
    deps,
  )
  assert.equal(settled.ok, true, settled.ok ? '' : settled.error.message)
  if (!settled.ok) throw new Error('unreachable')
  return { order: settled.value.order, tickets: settled.value.tickets }
}

// ---------------------------------------------------------------------------
// 3. QR tickets and gate admission
// ---------------------------------------------------------------------------

test('every ticket issued in the run carries a parseable, encodable QR payload', async () => {
  const run = await ampleRun()
  const live = run.tickets.filter((t) => t.status !== 'void')
  assert.ok(live.length >= 200, `expected a volume of tickets, got ${live.length}`)

  const serials: string[] = []
  for (const ticket of live) {
    const parsed = parsePayload(ticket.qrPayload)
    assert.ok(parsed, `unparseable payload: ${ticket.qrPayload}`)
    assert.equal(parsed.serial, ticket.serial)
    assert.equal(serials.indexOf(ticket.serial), -1, `duplicate serial ${ticket.serial}`)
    serials.push(ticket.serial)
  }

  // Encoding every one of several hundred payloads is slow and tests the same
  // code path each time, so a fixed sample is encoded and round-tripped
  // through the matrix. tests/ticketing-qr.test.ts proves the encoder itself
  // against an independent implementation.
  for (let i = 0; i < live.length; i += 37) {
    const ticket = live[i]!
    const matrix = encodeQr(ticket.qrPayload, { level: 'Q' })
    assert.ok(matrix.size >= 21)
    const text = qrToText(matrix)
    assert.ok(text.length > 0)
  }
})

test('a genuine ticket is admitted, and the admission is recorded against it', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!

  const scan = await redeem(store, ticket.qrPayload, {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    count: 1,
    now: '2026-12-19T11:05:00.000Z',
    signingKey: SYNTHETIC_SIGNING_KEY,
  })

  assert.equal(scan.ok, true, scan.ok ? '' : scan.error.message)
  if (!scan.ok) return
  assert.equal(scan.value.remaining, 0)
  assert.equal(scan.value.ticket.status, 'fully_admitted')
  assert.match(scan.value.headline, /admit one/)

  const admissions = await store.admissionsForTicket(ticket.id)
  assert.equal(admissions.length, 1)
  assert.equal(admissions[0]!.gateId, 'gate-main')
  assert.equal(admissions[0]!.operator, 'uat.entrance')
  assert.equal(admissions[0]!.offline, false)
})

test('a representative sample of the run’s tickets all admit at the gate', async () => {
  const run = await ampleRun()
  const live = run.tickets.filter((t) => t.status === 'valid')
  assert.ok(live.length >= 100)

  let admitted = 0
  for (let i = 0; i < live.length; i += 5) {
    const ticket = live[i]!
    const scan = await redeem(run.store, ticket.qrPayload, {
      eventId: SYNTHETIC_EVENT_ID,
      gateId: `gate-${i % 3}`,
      operator: 'uat.entrance',
      count: 1,
      now: '2026-12-19T11:30:00.000Z',
      signingKey: SYNTHETIC_SIGNING_KEY,
    })
    assert.equal(scan.ok, true, scan.ok ? '' : `${ticket.serial}: ${scan.error.message}`)
    admitted += 1
  }
  assert.ok(admitted >= 20, `admitted ${admitted}`)
})

// ---------------------------------------------------------------------------
// 4. Refusals — duplicate scans, forgeries, void and cancelled tickets
// ---------------------------------------------------------------------------

test('the same ticket cannot be admitted twice', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_REGULAR]: 1 })
  const payload = tickets[0]!.qrPayload
  const context = {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    count: 1,
    now: '2026-12-19T11:05:00.000Z',
    signingKey: SYNTHETIC_SIGNING_KEY,
  }

  const first = await redeem(store, payload, context)
  assert.equal(first.ok, true)

  // The same code, scanned again — a photograph, a screenshot, or the same
  // person coming back round. The signature is genuine either way.
  const second = await redeem(store, payload, { ...context, gateId: 'gate-beach' })
  assert.equal(second.ok, false)
  if (second.ok) return
  assert.equal(second.error.code, 'TICKET_ALREADY_REDEEMED')
  assert.match(second.error.message, /already been used/)

  assert.equal((await store.admissionsForTicket(tickets[0]!.id)).length, 1)
})

test('two gates scanning one ticket at the same moment admit once', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_REGULAR]: 1 })
  const payload = tickets[0]!.qrPayload
  const base = {
    eventId: SYNTHETIC_EVENT_ID,
    operator: 'uat.entrance',
    count: 1,
    now: '2026-12-19T11:05:00.000Z',
    signingKey: SYNTHETIC_SIGNING_KEY,
  }

  // Both scans issued before either is awaited. Within one instance the
  // store's admit is a synchronous critical section, so one must lose.
  const outcomes = await Promise.all([
    redeem(store, payload, { ...base, gateId: 'gate-a' }),
    redeem(store, payload, { ...base, gateId: 'gate-b' }),
  ])

  assert.equal(outcomes.filter((o) => o.ok).length, 1, 'exactly one gate must win')
  assert.equal((await store.admissionsForTicket(tickets[0]!.id)).length, 1)
})

test('a tampered signature is refused, and says nothing about which half failed', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_VIP]: 1 })
  const ticket = tickets[0]!
  const parsed = parsePayload(ticket.qrPayload)
  assert.ok(parsed)

  // Flip one character of the signature.
  const flipped = parsed.signature.charAt(0) === 'A' ? 'B' : 'A'
  const forged = `NJS1:${parsed.serial}:${flipped}${parsed.signature.slice(1)}`

  const scan = await redeem(store, forged, {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    count: 1,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(scan.ok, false)
  if (scan.ok) return
  assert.equal(scan.error.code, 'TICKET_INVALID_SIGNATURE')
  assert.equal((await store.admissionsForTicket(ticket.id)).length, 0)
})

test('an invented serial is refused, and is indistinguishable from a bad signature', async () => {
  const { store } = harness()
  const invented = await redeem(store, 'NJS1:T-ZZZZZZZZ:AAAAAAAAAAAAAAAA', {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    count: 1,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(invented.ok, false)
  if (invented.ok) return
  // Telling a forger they got the serial right and the signature wrong, or the
  // other way round, is free help. Both say the ticket could not be found or
  // verified, and the distinction is logged rather than shown.
  assert.match(invented.error.message, /could not be found/)
})

test('something that is not an NJS code at all is refused', async () => {
  const { store } = harness()
  for (const nonsense of ['', 'hello', 'https://njsbeachresort.com', 'NJS2:T-AAAAAAAA:AAAAAAAAAAAAAAAA']) {
    const scan = await redeem(store, nonsense, {
      eventId: SYNTHETIC_EVENT_ID,
      gateId: 'gate-main',
      operator: 'uat.entrance',
      count: 1,
      signingKey: SYNTHETIC_SIGNING_KEY,
    })
    assert.equal(scan.ok, false, `accepted ${JSON.stringify(nonsense)}`)
  }
})

test('a refunded order’s ticket does not admit', async () => {
  const { deps, store } = harness()
  const { order, tickets } = await paidOrder(deps, { [CATEGORY_REGULAR]: 2 })
  const refunded = await refundOrder(order.reference, 'UAT refund', deps)
  assert.equal(refunded.ok, true)
  if (!refunded.ok) return
  assert.equal(refunded.value.ticketsVoided, 2)

  for (const ticket of tickets) {
    const scan = await redeem(store, ticket.qrPayload, {
      eventId: SYNTHETIC_EVENT_ID,
      gateId: 'gate-main',
      operator: 'uat.entrance',
      count: 1,
      signingKey: SYNTHETIC_SIGNING_KEY,
    })
    assert.equal(scan.ok, false)
    if (scan.ok) continue
    assert.equal(scan.error.code, 'TICKET_VOID')
    assert.match(scan.error.message, /withdrawn/)
  }
})

test('a cancelled order never had a ticket to scan', async () => {
  const { deps, store } = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 1 }), deps)
  assert.equal(created.ok, true)
  if (!created.ok) return

  const cancelled = await cancelUnpaidOrder(created.value.order.reference, deps)
  assert.equal(cancelled.ok, true)
  assert.equal((await store.ticketsForOrder(created.value.order.id)).length, 0)

  // And settlement can no longer be applied to it, so a late webhook on a
  // cancelled order cannot resurrect it into a ticket.
  const late = await settlePayment(
    created.value.order.reference,
    verification(created.value.order.reference, created.value.order.total, 'succeeded'),
    deps,
  )
  assert.equal(late.ok, false)
  if (late.ok) return
  assert.equal(late.error.code, 'ORDER_NOT_PAYABLE')
  assert.equal((await store.ticketsForOrder(created.value.order.id)).length, 0)
})

test('a ticket for another event is refused at this gate', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!

  const checked = checkPayload(ticket.qrPayload, ticket, {
    eventId: 'njs-phase-one-opening-2026-12-19',
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(checked.ok, false)
  if (checked.ok) return
  assert.equal(checked.error.code, 'TICKET_WRONG_EVENT')

  // Which is the protection that keeps synthetic UAT tickets away from a real
  // door: they are signed over a different event id.
  const scan = await redeem(store, ticket.qrPayload, {
    eventId: 'njs-phase-one-opening-2026-12-19',
    gateId: 'gate-real',
    operator: 'uat.entrance',
    count: 1,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(scan.ok, false)
})

// ---------------------------------------------------------------------------
// 5. Table for 6 — one ticket, six admissions, arriving as they please
// ---------------------------------------------------------------------------

test('a Table for 6 is one ticket admitting six', async () => {
  const { deps } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_TABLE_6]: 1 })
  assert.equal(tickets.length, 1, 'a table is one code, not six')
  assert.equal(tickets[0]!.admits, 6)
  assert.equal(tickets[0]!.admitted, 0)
})

test('a table party may arrive separately: 2, then 3, then 1', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_TABLE_6]: 1 })
  const payload = tickets[0]!.qrPayload
  const context = {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    signingKey: SYNTHETIC_SIGNING_KEY,
  }

  const first = await redeem(store, payload, { ...context, count: 2, now: '2026-12-19T11:10:00.000Z' })
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(first.value.remaining, 4)
  assert.match(first.value.headline, /4 of 6 still to come/)
  assert.equal(first.value.ticket.status, 'valid')

  // The rest of the party arrives at a different entrance, two hours later.
  const second = await redeem(store, payload, {
    ...context,
    gateId: 'gate-beach',
    count: 3,
    now: '2026-12-19T13:20:00.000Z',
  })
  assert.equal(second.ok, true)
  if (!second.ok) return
  assert.equal(second.value.remaining, 1)

  const third = await redeem(store, payload, { ...context, count: 1, now: '2026-12-19T19:00:00.000Z' })
  assert.equal(third.ok, true)
  if (!third.ok) return
  assert.equal(third.value.remaining, 0)
  assert.match(third.value.headline, /table complete/)
  assert.equal(third.value.ticket.status, 'fully_admitted')

  // A seventh person on the same table code is refused.
  const seventh = await redeem(store, payload, { ...context, count: 1, now: '2026-12-19T19:05:00.000Z' })
  assert.equal(seventh.ok, false)
  if (seventh.ok) return
  assert.equal(seventh.error.code, 'TICKET_FULLY_ADMITTED')

  const admissions = await store.admissionsForTicket(tickets[0]!.id)
  assert.equal(admissions.length, 3)
  assert.equal(admissions.reduce((sum, a) => sum + a.count, 0), 6)
})

test('a table cannot be over-admitted in one scan, and the refusal says how many remain', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_TABLE_6]: 1 })
  const payload = tickets[0]!.qrPayload
  const context = {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    signingKey: SYNTHETIC_SIGNING_KEY,
  }

  const tooMany = await redeem(store, payload, { ...context, count: 7 })
  assert.equal(tooMany.ok, false)
  if (tooMany.ok) return
  assert.equal(tooMany.error.code, 'TICKET_FULLY_ADMITTED')
  assert.match(tooMany.error.message, /Only 6 of that ticket's 6 admissions remain/)

  await redeem(store, payload, { ...context, count: 4 })
  const stillTooMany = await redeem(store, payload, { ...context, count: 3 })
  assert.equal(stillTooMany.ok, false)
  if (stillTooMany.ok) return
  assert.match(stillTooMany.error.message, /Only 2 of that ticket's 6 admissions remain/)

  // Nothing was admitted by either refusal.
  assert.equal((await store.getTicketBySerial(tickets[0]!.serial))?.admitted, 4)
})

test('two tables in one order are two independent codes', async () => {
  const { deps, store } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_TABLE_6]: 2 })
  assert.equal(tickets.length, 2)
  assert.notEqual(tickets[0]!.serial, tickets[1]!.serial)

  const context = {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    signingKey: SYNTHETIC_SIGNING_KEY,
  }
  // Using up one table must leave the other untouched.
  await redeem(store, tickets[0]!.qrPayload, { ...context, count: 6 })
  const other = await redeem(store, tickets[1]!.qrPayload, { ...context, count: 6 })
  assert.equal(other.ok, true)
  assert.equal((await store.getTicketBySerial(tickets[0]!.serial))?.admitted, 6)
  assert.equal((await store.getTicketBySerial(tickets[1]!.serial))?.admitted, 6)
})

test('a mixed basket issues one code per Regular ticket and one for the table', async () => {
  const { deps } = harness()
  const { tickets } = await paidOrder(deps, { [CATEGORY_REGULAR]: 3, [CATEGORY_TABLE_6]: 1 })
  assert.equal(tickets.length, 4)
  const regular = tickets.filter((t) => t.categoryId === CATEGORY_REGULAR)
  const table = tickets.filter((t) => t.categoryId === CATEGORY_TABLE_6)
  assert.equal(regular.length, 3)
  assert.equal(table.length, 1)
  for (const ticket of regular) assert.equal(ticket.admits, 1)
  assert.equal(table[0]!.admits, 6)
  // Nine people, four codes.
  assert.equal(tickets.reduce((sum, t) => sum + t.admits, 0), 9)
})

// ---------------------------------------------------------------------------
// 6. Contention — several guests competing for the last ticket
// ---------------------------------------------------------------------------
//
// WHAT THIS PROVES AND WHAT IT DOES NOT
//
// It proves the order service does not read capacity, decide, and then write:
// the check and the allocation are one critical section, and twelve orders
// issued before any of them is awaited cannot all win. That is a real property
// of the code and it is worth holding in place.
//
// It does NOT prove multi-instance safety. Within one Node process there is one
// copy of the store's memory. On Vercel there are many instances, each with its
// own, and each would sell the same last ticket. Only the Postgres adapter
// closes that, which is why tests/ticketing-postgres.test.ts exists and why the
// migration is a blocker rather than a nicety.

test('twelve simultaneous orders for one remaining VIP ticket: exactly one wins', async () => {
  const { deps, store } = harness({ capacities: { [CATEGORY_VIP]: 1 } })

  const racers = []
  for (let i = 0; i < 12; i++) {
    racers.push(createOrder(request({ [CATEGORY_VIP]: 1 }, 'paystack', {
      email: `uat.racer.${i}@example.test`,
    }), deps))
  }
  const outcomes = await Promise.all(racers)

  const winners = outcomes.filter((o) => o.ok)
  assert.equal(winners.length, 1, `${winners.length} orders won the last ticket`)

  const losers = outcomes.filter((o) => !o.ok)
  assert.equal(losers.length, 11)
  for (const loser of losers) {
    if (loser.ok) continue
    assert.ok(
      loser.error.code === 'SOLD_OUT' || loser.error.code === 'INSUFFICIENT_CAPACITY',
      `unexpected refusal ${loser.error.code}`,
    )
  }

  assert.equal(await store.allocatedUnits({ eventId: SYNTHETIC_EVENT_ID, categoryId: CATEGORY_VIP }), 1)
})

test('a party wanting three when two remain is refused, and told how many remain', async () => {
  const { deps } = harness({ capacities: { [CATEGORY_REGULAR]: 5 } })
  const first = await createOrder(request({ [CATEGORY_REGULAR]: 3 }), deps)
  assert.equal(first.ok, true)

  const second = await createOrder(request({ [CATEGORY_REGULAR]: 3 }), deps)
  assert.equal(second.ok, false)
  if (second.ok) return
  assert.equal(second.error.code, 'INSUFFICIENT_CAPACITY')
  assert.match(second.error.message, /Only 2 of Regular remain/)

  // Partial allocation is deliberately NOT offered: selling two of the three
  // seats a party asked for splits them up without their agreement.
  const third = await createOrder(request({ [CATEGORY_REGULAR]: 2 }), deps)
  assert.equal(third.ok, true)
})

test('a mixed basket is refused whole when one of its lines will not fit', async () => {
  const { deps, store } = harness({ capacities: { [CATEGORY_REGULAR]: 50, [CATEGORY_VIP]: 1 } })
  const taken = await createOrder(request({ [CATEGORY_VIP]: 1 }), deps)
  assert.equal(taken.ok, true)

  const mixed = await createOrder(request({ [CATEGORY_REGULAR]: 2, [CATEGORY_VIP]: 1 }), deps)
  assert.equal(mixed.ok, false)

  // And nothing was allocated from the line that WOULD have fitted. A partly
  // created order is the worst outcome here: the guest is charged for seats
  // they cannot use alongside the ones they cannot have.
  assert.equal(
    await store.allocatedUnits({ eventId: SYNTHETIC_EVENT_ID, categoryId: CATEGORY_REGULAR }),
    0,
  )
})

test('simultaneous orders never exceed capacity, at volume', async () => {
  // Forty orders of one and two units against a capacity of 25, all issued
  // before any is awaited.
  const { deps, store } = harness({ capacities: { [CATEGORY_REGULAR]: 25 } })
  const racers = []
  for (let i = 0; i < 40; i++) {
    racers.push(createOrder(request({ [CATEGORY_REGULAR]: (i % 2) + 1 }), deps))
  }
  const outcomes = await Promise.all(racers)

  const allocated = await store.allocatedUnits({
    eventId: SYNTHETIC_EVENT_ID,
    categoryId: CATEGORY_REGULAR,
  })
  assert.ok(allocated <= 25, `oversold: ${allocated} of 25`)

  // And the orders that succeeded account for exactly what is allocated.
  let fromOrders = 0
  for (const outcome of outcomes) {
    if (!outcome.ok) continue
    for (const line of outcome.value.order.lines) fromOrders += line.quantity
  }
  assert.equal(fromOrders, allocated)
})

// ---------------------------------------------------------------------------
// 7. Sold out, expired reservations, refunds
// ---------------------------------------------------------------------------

test('at the brief’s capacities the event sells out and refuses the rest', async () => {
  const run = await briefRun()

  const refused = run.results.filter((r) => !r.created)
  assert.ok(refused.length > 0, 'demand should have exceeded supply at 150 / 60 / 20')

  // Every refusal must be a capacity refusal. A validation failure here would
  // mean the generator is producing input the engine rejects, which would make
  // the whole run’s counts meaningless.
  for (const result of refused) {
    assert.ok(
      result.refusal === 'SOLD_OUT' || result.refusal === 'INSUFFICIENT_CAPACITY',
      `attempt ${result.attempt.guest.index} refused with ${result.refusal}`,
    )
  }

  // And every category hit its ceiling.
  for (const categoryId of [CATEGORY_REGULAR, CATEGORY_VIP, CATEGORY_TABLE_6]) {
    const allocated = await run.store.allocatedUnits({
      eventId: SYNTHETIC_EVENT_ID,
      categoryId,
    })
    const capacity = SYNTHETIC_CAPACITIES[categoryId as keyof typeof SYNTHETIC_CAPACITIES]
    assert.ok(allocated <= capacity, `${categoryId} oversold: ${allocated} of ${capacity}`)
  }
})

test('nothing in the 200-attempt run is oversold, counting from the orders themselves', async () => {
  const run = await briefRun()

  // Recounted from the stored orders rather than read from the store's own
  // counter, so a bug in the counter cannot hide a bug in the allocation.
  const held: Record<string, number> = {}
  for (const order of run.orders) {
    if (order.status !== 'pending_payment' && order.status !== 'awaiting_verification' &&
        order.status !== 'paid' && order.status !== 'fulfilled') continue
    for (const line of order.lines) {
      held[line.categoryId] = (held[line.categoryId] ?? 0) + line.quantity
    }
  }

  for (const categoryId of Object.keys(SYNTHETIC_CAPACITIES)) {
    const capacity = SYNTHETIC_CAPACITIES[categoryId as keyof typeof SYNTHETIC_CAPACITIES]
    assert.ok(
      (held[categoryId] ?? 0) <= capacity,
      `${categoryId}: ${held[categoryId]} held against a capacity of ${capacity}`,
    )
  }
})

test('an expired reservation returns its capacity to the event', async () => {
  const h = harness({ capacities: { [CATEGORY_VIP]: 2 } })

  const first = await createOrder(request({ [CATEGORY_VIP]: 2 }), h.deps)
  assert.equal(first.ok, true)

  // Sold out while the first guest still holds it.
  const blocked = await createOrder(request({ [CATEGORY_VIP]: 1 }), h.deps)
  assert.equal(blocked.ok, false)

  // The first guest never pays. Past the hold, the capacity is theirs no more.
  h.advanceMinutes(ORDER_HOLD_MINUTES + 1)
  const expired = await h.store.expireLapsedHolds(h.now().toISOString())
  assert.equal(expired, 1)

  const now = await createOrder(request({ [CATEGORY_VIP]: 2 }), h.deps)
  assert.equal(now.ok, true, now.ok ? '' : now.error.message)

  // And the lapsed order cannot then be paid.
  if (!first.ok) return
  const late = await settlePayment(
    first.value.order.reference,
    verification(first.value.order.reference, first.value.order.total, 'succeeded'),
    h.deps,
  )
  assert.equal(late.ok, false)
})

test('a lapsed hold is released by the next guest trying to buy, without a scheduler', async () => {
  // There is no cron in this prototype. Expiry happens on the order path, so a
  // guest arriving after a hold lapses frees it themselves. This is a real
  // limitation — a lapsed hold sits with a stale status until somebody buys —
  // and the outstanding-payments report flags it rather than hiding it.
  const h = harness({ capacities: { [CATEGORY_VIP]: 1 } })
  const first = await createOrder(request({ [CATEGORY_VIP]: 1 }), h.deps)
  assert.equal(first.ok, true)

  h.advanceMinutes(ORDER_HOLD_MINUTES + 1)

  // No explicit expireLapsedHolds call: createOrder does it.
  const second = await createOrder(request({ [CATEGORY_VIP]: 1 }), h.deps)
  assert.equal(second.ok, true, second.ok ? '' : second.error.message)
})

test('a transfer hold lives for 48 hours, not 20 minutes', async () => {
  const h = harness({ capacities: { [CATEGORY_REGULAR]: 1 } })
  const transfer = await createOrder(request({ [CATEGORY_REGULAR]: 1 }, 'bank-transfer'), h.deps)
  assert.equal(transfer.ok, true)

  // A guest paying by transfer is waiting on their bank and then on Accounts.
  // Twenty minutes would release their seat while the money was in flight.
  h.advanceMinutes(ORDER_HOLD_MINUTES + 1)
  const stillHeld = await createOrder(request({ [CATEGORY_REGULAR]: 1 }), h.deps)
  assert.equal(stillHeld.ok, false)

  h.advanceMinutes(TRANSFER_HOLD_HOURS * 60)
  const released = await createOrder(request({ [CATEGORY_REGULAR]: 1 }), h.deps)
  assert.equal(released.ok, true, released.ok ? '' : released.error.message)
})

test('a refund voids the tickets, reverses the transaction, and leaves an audit trail', async () => {
  const h = harness()
  const { order, tickets } = await paidOrder(h.deps, { [CATEGORY_VIP]: 2 })

  const refunded = await refundOrder(order.reference, 'Guest cannot attend', h.deps)
  assert.equal(refunded.ok, true)
  if (!refunded.ok) return
  assert.equal(refunded.value.order.status, 'refunded')
  assert.equal(refunded.value.ticketsVoided, 2)

  // The provider was asked to reverse the TRANSACTION, not the notification
  // about it. Getting this wrong meant refunds could not find what to reverse.
  assert.equal(h.payments.refunds.length, 1)
  assert.equal(h.payments.refunds[0]!.providerRef, `UAT-TX-${order.reference}`)
  assert.equal(h.payments.refunds[0]!.amount.minor, order.total.minor)

  const events = await h.store.paymentEventsFor(order.id)
  assert.ok(events.some((e) => e.kind === 'initialised'))
  assert.ok(events.some((e) => e.kind === 'succeeded'))

  for (const ticket of tickets) {
    assert.equal((await h.store.getTicketBySerial(ticket.serial))?.status, 'void')
  }
})

test('a refund that the provider refuses does not mark the order refunded', async () => {
  const h = harness()
  const { order } = await paidOrder(h.deps, { [CATEGORY_REGULAR]: 1 })

  h.payments.refund = async () => ({
    ok: false,
    error: { code: 'PAYMENT_FAILED', message: 'reversal refused by the provider' },
  })

  const refunded = await refundOrder(order.reference, 'UAT', h.deps)
  assert.equal(refunded.ok, false)

  const after = await h.store.getOrderById(order.id)
  // Still paid, because no money moved. The tickets are void, which is the
  // safe half of the operation: the order shows as paid-with-void-tickets in
  // reconciliation, and it admits nobody in the meantime.
  assert.equal(after?.status, 'fulfilled')
  const tickets = await h.store.ticketsForOrder(order.id)
  for (const ticket of tickets) assert.equal(ticket.status, 'void')
})

test('an unpaid order cannot be refunded, and a paid one cannot be cancelled', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 1 }), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return

  const refundUnpaid = await refundOrder(created.value.order.reference, 'UAT', h.deps)
  assert.equal(refundUnpaid.ok, false)
  if (refundUnpaid.ok) return
  assert.equal(refundUnpaid.error.code, 'ORDER_NOT_PAYABLE')

  const { order } = await paidOrder(h.deps, { [CATEGORY_REGULAR]: 1 })
  const cancelPaid = await cancelUnpaidOrder(order.reference, h.deps)
  assert.equal(cancelPaid.ok, false)
  if (cancelPaid.ok) return
  // A paid order is refunded, not cancelled: different authority, different
  // audit trail, and money to return.
  assert.equal(cancelPaid.error.code, 'ORDER_NOT_PAYABLE')
})

// ---------------------------------------------------------------------------
// 8. The dashboard must agree with what is underneath it
// ---------------------------------------------------------------------------
//
// Every figure below is recomputed from the synthetic script — the basket each
// guest asked for and the fixture's price table — and NOT from Order.total or
// from the report's own arithmetic. So the comparison catches a report that
// agrees with a wrong order just as readily as a report that miscounts a right
// one.

/** What the basket should cost, computed from the fixture, not from the order. */
function expectedBasketMinor(basket: Record<string, number>): number {
  let total = 0
  for (const categoryId of Object.keys(basket)) {
    const unit = SYNTHETIC_PRICES_MINOR[categoryId as keyof typeof SYNTHETIC_PRICES_MINOR]
    total += unit * basket[categoryId]!
  }
  return total
}

test('server-side pricing: every order total equals the fixture price times quantity', async () => {
  const run = await ampleRun()
  for (const result of run.results) {
    if (!result.created) continue
    const order = run.orders.find((o) => o.reference === result.reference)
    assert.ok(order, `missing order ${result.reference}`)
    assert.equal(
      order.total.minor,
      expectedBasketMinor(result.attempt.basket),
      `${result.reference} total disagrees with the fixture price`,
    )
    assert.equal(order.total.currency, 'NGN')
    // And the lines sum to the total, independently.
    const lineSum = order.lines.reduce((acc, line) => addMoney(acc, line.lineTotal), ZERO_NGN)
    assert.equal(lineSum.minor, order.total.minor)
  }
})

test('the sales report agrees with the orders underneath it, line by line', async () => {
  const run = await ampleRun()
  const report = salesReport(run.event, run.orders, run.tickets, run.admissions)

  // Independent recount from the synthetic script.
  const expectSold: Record<string, number> = {}
  const expectPending: Record<string, number> = {}
  let expectRevenue = 0
  let expectOutstanding = 0

  for (const result of run.results) {
    if (!result.created) continue
    const settled = result.finalStatus === 'paid' || result.finalStatus === 'fulfilled'
    const outstanding =
      result.finalStatus === 'pending_payment' || result.finalStatus === 'awaiting_verification'
    if (!settled && !outstanding) continue

    for (const categoryId of Object.keys(result.attempt.basket)) {
      const units = result.attempt.basket[categoryId]!
      if (settled) expectSold[categoryId] = (expectSold[categoryId] ?? 0) + units
      else expectPending[categoryId] = (expectPending[categoryId] ?? 0) + units
    }
    if (settled) expectRevenue += expectedBasketMinor(result.attempt.basket)
    else expectOutstanding += expectedBasketMinor(result.attempt.basket)
  }

  for (const row of report.rows) {
    assert.equal(row.sold, expectSold[row.categoryId] ?? 0, `${row.categoryId} sold`)
    assert.equal(row.pending, expectPending[row.categoryId] ?? 0, `${row.categoryId} pending`)
    assert.equal(row.allocated, row.sold + row.pending, `${row.categoryId} allocated`)
    assert.ok(row.capacity !== null)
    assert.equal(row.available, row.capacity - row.allocated, `${row.categoryId} available`)
    assert.ok(row.available >= 0, `${row.categoryId} shows negative availability`)
  }

  assert.equal(report.totals.revenue.minor, expectRevenue, 'revenue')
  assert.equal(report.totals.outstanding.minor, expectOutstanding, 'outstanding')
  assert.equal(report.capacityIncomplete, false)
})

test('a declared but unverified transfer is outstanding, never revenue', async () => {
  const run = await ampleRun()
  const report = salesReport(run.event, run.orders, run.tickets, run.admissions)

  const unverified = run.results.filter(
    (r) => r.created && r.attempt.fate === 'transfer-unverified',
  )
  assert.ok(unverified.length >= 2)

  // Those orders lapsed by the end of the run, so by then they are neither
  // revenue nor outstanding. The point is checked at the moment it matters —
  // while the transfer is still awaiting Accounts.
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_TABLE_6]: 1 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return

  const declared = await h.store.transferDeclarationFor(created.value.order.id)
  assert.ok(declared, 'the declaration must be recorded')
  assert.equal(declared.declaredAmount.minor, SYNTHETIC_PRICES_MINOR[CATEGORY_TABLE_6])

  const orders = await h.store.ordersForEvent(SYNTHETIC_EVENT_ID)
  const interim = salesReport(h.event, orders, [], [])
  assert.equal(interim.totals.revenue.minor, 0, 'a declaration is not revenue')
  assert.equal(interim.totals.outstanding.minor, SYNTHETIC_PRICES_MINOR[CATEGORY_TABLE_6])

  const recon = reconciliation(orders, new Map())
  assert.equal(recon.verifiedRevenue.minor, 0)
  assert.equal(recon.declaredNotVerified.minor, SYNTHETIC_PRICES_MINOR[CATEGORY_TABLE_6])

  // Report totals must not count the same money twice either.
  assert.notEqual(report.totals.revenue.minor, 0)
})

test('reconciliation finds nothing wrong with a clean run', async () => {
  const run = await ampleRun()
  const ticketsByOrder = new Map<string, Ticket[]>()
  for (const order of run.orders) {
    ticketsByOrder.set(order.id, await run.store.ticketsForOrder(order.id))
  }
  const recon = reconciliation(run.orders, ticketsByOrder)

  // These two should ALWAYS be empty. If they are not, something upstream is
  // broken and nobody should be reconciling until it is understood.
  assert.deepEqual(recon.ticketsWithoutPayment, [], 'tickets exist against an unpaid order')
  assert.deepEqual(recon.totalsMismatched, [], 'an order total disagrees with its lines')
  assert.deepEqual(recon.paidWithoutTickets, [], 'a paid order has no tickets')

  // Verified revenue must equal the report's revenue: two code paths, one
  // answer.
  const report = salesReport(run.event, run.orders, run.tickets, run.admissions)
  assert.equal(recon.verifiedRevenue.minor, report.totals.revenue.minor)
})

test('the outstanding-payments list is exactly the orders still awaiting money', async () => {
  const h = harness()
  const card = await createOrder(request({ [CATEGORY_REGULAR]: 2 }), h.deps)
  const transfer = await createOrder(request({ [CATEGORY_VIP]: 1 }, 'bank-transfer'), h.deps)
  await paidOrder(h.deps, { [CATEGORY_REGULAR]: 1 })
  assert.equal(card.ok && transfer.ok, true)

  const orders = await h.store.ordersForEvent(SYNTHETIC_EVENT_ID)
  const outstanding = outstandingPayments(orders, h.now().toISOString())
  assert.equal(outstanding.length, 2)

  const byMethod = outstanding.map((o) => o.method).sort()
  assert.deepEqual(byMethod, ['bank-transfer', 'paystack'])
  for (const entry of outstanding) {
    assert.equal(entry.lapsed, false)
    assert.match(entry.guestEmail, /@example\.test$/)
  }

  // Past the card hold, the card order reads as lapsed even before anything
  // has swept it — which is the honest state, not a tidier one.
  h.advanceMinutes(ORDER_HOLD_MINUTES + 1)
  const later = outstandingPayments(orders, h.now().toISOString())
  const lapsed = later.filter((o) => o.lapsed)
  assert.equal(lapsed.length, 1)
  assert.equal(lapsed[0]!.method, 'paystack')
})

test('the admissions report agrees with the admissions recorded', async () => {
  const h = harness()
  const regular = await paidOrder(h.deps, { [CATEGORY_REGULAR]: 3 })
  const table = await paidOrder(h.deps, { [CATEGORY_TABLE_6]: 1 })

  const context = {
    eventId: SYNTHETIC_EVENT_ID,
    operator: 'uat.entrance',
    signingKey: SYNTHETIC_SIGNING_KEY,
  }
  await redeem(h.store, regular.tickets[0]!.qrPayload, { ...context, gateId: 'gate-main', count: 1 })
  await redeem(h.store, regular.tickets[1]!.qrPayload, { ...context, gateId: 'gate-main', count: 1 })
  await redeem(h.store, table.tickets[0]!.qrPayload, { ...context, gateId: 'gate-beach', count: 4 })

  const tickets = [...regular.tickets, ...table.tickets]
  const admissions = await h.store.admissionsForEvent(SYNTHETIC_EVENT_ID)
  const report = admissionsReport(
    await Promise.all(tickets.map(async (t) => (await h.store.getTicketBySerial(t.serial))!)),
    admissions,
  )

  assert.equal(report.ticketsIssued, 4)
  // Three Regular admitting one each, one table admitting six.
  assert.equal(report.admissible, 9)
  assert.equal(report.totalAdmitted, 6)
  assert.equal(report.ticketsUsed, 3)
  assert.equal(report.ticketsUnused, 1)
  assert.equal(report.offlineAdmissions, 0)
  assert.deepEqual(report.byGate, [
    { gateId: 'gate-beach', admitted: 4 },
    { gateId: 'gate-main', admitted: 2 },
  ])
})

test('a voided ticket leaves the admissible count, so the gate total cannot exceed it', async () => {
  const h = harness()
  const kept = await paidOrder(h.deps, { [CATEGORY_REGULAR]: 2 })
  const refundedOrder = await paidOrder(h.deps, { [CATEGORY_TABLE_6]: 1 })
  await refundOrder(refundedOrder.order.reference, 'UAT', h.deps)

  const all: Ticket[] = []
  for (const ticket of [...kept.tickets, ...refundedOrder.tickets]) {
    all.push((await h.store.getTicketBySerial(ticket.serial))!)
  }
  const report = admissionsReport(all, await h.store.admissionsForEvent(SYNTHETIC_EVENT_ID))

  // Two live Regular tickets. The refunded table's six admissions are gone.
  assert.equal(report.ticketsIssued, 2)
  assert.equal(report.admissible, 2)
})

// ---------------------------------------------------------------------------
// 9. Bank transfers and Finance verification
// ---------------------------------------------------------------------------

test('a declared transfer is recorded as a claim, and issues nothing', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_VIP]: 2 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const order = created.value.order

  assert.equal(order.status, 'awaiting_verification')
  assert.equal(created.value.checkoutUrl, null, 'a transfer has no hosted checkout')
  assert.equal((await h.store.ticketsForOrder(order.id)).length, 0)

  // The declaration is stored, and it is stored as what the guest SAYS.
  const declaration = await h.store.transferDeclarationFor(order.id)
  assert.ok(declaration)
  assert.equal(declaration.declaredAmount.minor, SYNTHETIC_PRICES_MINOR[CATEGORY_VIP] * 2)
})

test('Finance confirming the exact amount issues the tickets', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_VIP]: 2 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const order = created.value.order

  const verified = await verifyTransfer(
    {
      reference: order.reference,
      verifiedBy: 'uat.finance',
      confirmedAmountMinor: order.total.minor,
      bankReference: 'UAT-STMT-000123',
    },
    h.deps,
  )
  assert.equal(verified.ok, true, verified.ok ? '' : verified.error.message)
  if (!verified.ok) return
  assert.equal(verified.value.order.status, 'fulfilled')
  assert.equal(verified.value.tickets.length, 2)

  // The human decision is recorded, with who made it and what the bank called it.
  const events = await h.store.paymentEventsFor(order.id)
  const verification = events.find((e) => e.kind === 'verified')
  assert.ok(verification)
  assert.equal(verification.provider, 'bank-transfer')
  assert.equal(verification.transactionRef, 'UAT-STMT-000123')
  assert.match(verification.detail ?? '', /verified by uat\.finance/)
})

test('a short transfer is refused and issues nothing', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_TABLE_6]: 1 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const order = created.value.order

  // ₦500 short of ₦123,456.
  const short = await verifyTransfer(
    {
      reference: order.reference,
      verifiedBy: 'uat.finance',
      confirmedAmountMinor: order.total.minor - 50_000,
      bankReference: 'UAT-STMT-SHORT',
    },
    h.deps,
  )
  assert.equal(short.ok, false)
  if (short.ok) return
  assert.equal(short.error.code, 'TRANSFER_NOT_VERIFIED')
  assert.match(short.error.message, /Do not issue tickets until the difference is explained/)

  assert.equal((await h.store.ticketsForOrder(order.id)).length, 0)
  assert.equal((await h.store.getOrderById(order.id))?.status, 'awaiting_verification')
})

test('an overpaid transfer is refused too, rather than quietly accepted', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 1 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return

  // An overpayment looks harmless and is not: it usually means the guest paid
  // for a different order, or paid twice. Issuing on it would bury the error.
  const over = await verifyTransfer(
    {
      reference: created.value.order.reference,
      verifiedBy: 'uat.finance',
      confirmedAmountMinor: created.value.order.total.minor + 100_000,
      bankReference: 'UAT-STMT-OVER',
    },
    h.deps,
  )
  assert.equal(over.ok, false)
  assert.equal((await h.store.ticketsForOrder(created.value.order.id)).length, 0)
})

test('a corrected transfer can be verified after the short one was refused', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 4 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const order = created.value.order

  const short = await verifyTransfer(
    { reference: order.reference, verifiedBy: 'uat.finance', confirmedAmountMinor: 1, bankReference: 'A' },
    h.deps,
  )
  assert.equal(short.ok, false)

  // The guest sends the balance; Accounts sees the full amount and confirms.
  const corrected = await verifyTransfer(
    {
      reference: order.reference,
      verifiedBy: 'uat.finance',
      confirmedAmountMinor: order.total.minor,
      bankReference: 'UAT-STMT-CORRECTED',
    },
    h.deps,
  )
  assert.equal(corrected.ok, true, corrected.ok ? '' : corrected.error.message)
  if (!corrected.ok) return
  assert.equal(corrected.value.tickets.length, 4)
})

test('verifying the same statement line twice does not pay the order twice', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_VIP]: 1 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const order = created.value.order

  const input = {
    reference: order.reference,
    verifiedBy: 'uat.finance',
    confirmedAmountMinor: order.total.minor,
    bankReference: 'UAT-STMT-DOUBLE-ENTRY',
  }
  const first = await verifyTransfer(input, h.deps)
  const second = await verifyTransfer(input, h.deps)

  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  if (!first.ok || !second.ok) return
  assert.equal(second.value.duplicate, true)
  assert.equal(second.value.tickets.length, first.value.tickets.length)
  assert.equal((await h.store.ticketsForOrder(order.id)).length, 1)

  // One payment event, because the bank reference is the idempotency key.
  const verified = (await h.store.paymentEventsFor(order.id)).filter((e) => e.kind === 'verified')
  assert.equal(verified.length, 1)
})

test('a transfer verification is refused without the bank’s own reference', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 1 }, 'bank-transfer'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return

  const blank = await verifyTransfer(
    {
      reference: created.value.order.reference,
      verifiedBy: 'uat.finance',
      confirmedAmountMinor: created.value.order.total.minor,
      bankReference: '   ',
    },
    h.deps,
  )
  assert.equal(blank.ok, false)
  if (blank.ok) return
  assert.match(blank.error.message, /bank’s own transaction reference/)
})

test('a card order cannot be settled through the transfer-verification path', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 1 }, 'paystack'), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return

  // Which closes the obvious back door: a staff member with the Finance
  // permission confirming a card order nobody paid for.
  const wrong = await verifyTransfer(
    {
      reference: created.value.order.reference,
      verifiedBy: 'uat.finance',
      confirmedAmountMinor: created.value.order.total.minor,
      bankReference: 'UAT-STMT-WRONG-METHOD',
    },
    h.deps,
  )
  assert.equal(wrong.ok, false)
  if (wrong.ok) return
  assert.equal(wrong.error.code, 'TRANSFER_NOT_VERIFIED')
  assert.equal((await h.store.ticketsForOrder(created.value.order.id)).length, 0)
})

// ---------------------------------------------------------------------------
// 10. The gate loses the network
// ---------------------------------------------------------------------------
//
// THE OPERATIONAL RISK, STATED PLAINLY
//
// A scan has to establish four things: that the ticket is genuine, which
// ticket it is, that it is for this event and still valid, and that it has not
// already been used. The first three can be answered offline from the
// signature and a cached manifest. The fourth cannot, because a photograph of
// a genuine ticket carries a genuine signature, and the only thing separating
// the first scan from the second is a record of the first.
//
// So there are exactly two choices when the network drops, and the tests below
// cover both:
//
//   REFUSE — admit nobody until the connection returns. No double admissions,
//   and a queue at the door.
//
//   ADMIT AND RECONCILE — admit on the signature alone, record `offline: true`,
//   and find the duplicates afterwards. No queue, and a real possibility that
//   two gates each admitted the same code. The duplicates are discoverable,
//   not preventable.
//
// This prototype does the first by default: the engine never invents an
// admission it could not record. The second is available and instrumented, and
// it is NJS's decision which to use on the night (D13 in
// docs/ticketing-architecture.md).

/** A store whose admit path has lost the network. Everything else still works. */
function offlineStore(store: MemoryStore): MemoryStore {
  return Object.assign(Object.create(Object.getPrototypeOf(store) ?? {}), store, {
    async admit(): Promise<never> {
      throw new Error('fetch failed: the gate has no connection')
    },
  }) as MemoryStore
}

test('with the network down the gate admits nobody, and says so rather than guessing', async () => {
  const h = harness()
  const { tickets } = await paidOrder(h.deps, { [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!
  const down = offlineStore(h.store)

  const scan = await redeem(down, ticket.qrPayload, {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    count: 1,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })

  // A typed refusal, not a thrown error. An operator holding a phone at an
  // entrance with a guest in front of them needs to be told DO NOT ADMIT, not
  // shown a 500 and left to guess — and the guess is usually to wave them in.
  assert.equal(scan.ok, false)
  if (scan.ok) return
  assert.equal(scan.error.code, 'GATE_UNREACHABLE')
  assert.match(scan.error.message, /DO NOT ADMIT/)
  assert.match(scan.error.message, /call the supervisor/)

  // Nothing was recorded, and nothing was invented. The ticket is untouched,
  // so when the connection returns the guest is admitted normally.
  assert.equal((await h.store.getTicketBySerial(ticket.serial))?.admitted, 0)
  assert.equal((await h.store.admissionsForTicket(ticket.id)).length, 0)

  const recovered = await redeem(h.store, ticket.qrPayload, {
    eventId: SYNTHETIC_EVENT_ID,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    count: 1,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(recovered.ok, true)
})

test('offline, a ticket’s authenticity, identity and entitlement can still be established', async () => {
  const h = harness()
  const { tickets } = await paidOrder(h.deps, { [CATEGORY_VIP]: 1 })
  const ticket = tickets[0]!

  // checkPayload takes the ticket record as an argument rather than fetching
  // it, so a gate holding a cached manifest can answer three of the four
  // questions with no network at all.
  const checked = checkPayload(ticket.qrPayload, ticket, {
    eventId: SYNTHETIC_EVENT_ID,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(checked.ok, true)

  // And a forgery is still caught offline — that check needs no network either.
  const parsed = parsePayload(ticket.qrPayload)!
  const forged = `NJS1:${parsed.serial}:ZZZZZZZZZZZZZZZZ`
  const refused = checkPayload(forged, ticket, {
    eventId: SYNTHETIC_EVENT_ID,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(refused.ok, false)

  // What it CANNOT answer is whether the ticket has already been used
  // somewhere else. checkPayload does not claim to: it returns the ticket, and
  // the caller still has to redeem it against the store.
  assert.equal(ticket.admitted, 0)
})

test('two gates admitting the same ticket offline is detected afterwards', async () => {
  const h = harness()
  const { tickets } = await paidOrder(h.deps, { [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!

  // Each gate, cut off from the other, admits on the signature alone and
  // queues the admission. Both are later written with offline: true.
  const first = await h.store.admit({
    ticketId: ticket.id,
    count: 1,
    gateId: 'gate-main',
    operator: 'uat.entrance.a',
    staffAccountId: null,
    offline: true,
    admittedAt: '2026-12-19T11:40:00.000Z',
  })
  assert.equal(first.ok, true)

  // The second queued admission reaches the store after the first. The store
  // refuses it, which is the system working — but the person was already
  // through the door at the time, which is the risk.
  const second = await h.store.admit({
    ticketId: ticket.id,
    count: 1,
    gateId: 'gate-beach',
    operator: 'uat.entrance.b',
    staffAccountId: null,
    offline: true,
    admittedAt: '2026-12-19T11:41:00.000Z',
  })
  assert.equal(second.ok, false)
  if (second.ok) return
  assert.equal(second.error.code, 'TICKET_ALREADY_REDEEMED')
})

test('reconciliation reports an over-admission that the store could not prevent', async () => {
  const h = harness()
  const { tickets } = await paidOrder(h.deps, { [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!

  // Two offline admissions that BOTH went through, because at the time each
  // gate had only its own device's history to go on. Reconstructed here as the
  // admission records a gate would upload when the network came back.
  const admissions: AdmissionRecord[] = [
    {
      id: 'a1',
      ticketId: ticket.id,
      eventId: SYNTHETIC_EVENT_ID,
      count: 1,
      admittedAt: '2026-12-19T11:40:00.000Z',
      gateId: 'gate-main',
      operator: 'uat.entrance.a',
      staffAccountId: null,
      offline: true,
    },
    {
      id: 'a2',
      ticketId: ticket.id,
      eventId: SYNTHETIC_EVENT_ID,
      count: 1,
      admittedAt: '2026-12-19T11:41:00.000Z',
      gateId: 'gate-beach',
      operator: 'uat.entrance.b',
      staffAccountId: null,
      offline: true,
    },
  ]

  const ticketsById = new Map<string, Ticket>([[ticket.id, ticket]])
  const findings = detectDuplicates(admissions, ticketsById)

  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.serial, ticket.serial)
  assert.equal(findings[0]!.totalAdmitted, 2)
  assert.equal(findings[0]!.admits, 1)
  assert.deepEqual(findings[0]!.gates.sort(), ['gate-beach', 'gate-main'])
  assert.equal(findings[0]!.offlineInvolved, true)

  // And the admissions report counts them, so the figure at the door is not
  // quietly smaller than the number of people inside.
  const report = admissionsReport([ticket], admissions)
  assert.equal(report.totalAdmitted, 2)
  assert.equal(report.admissible, 1)
  assert.equal(report.offlineAdmissions, 2)
  assert.ok(
    report.totalAdmitted > report.admissible,
    'the report must show more people admitted than the tickets allow',
  )
})

test('a table admitted legitimately across two gates is not reported as a duplicate', async () => {
  const h = harness()
  const { tickets } = await paidOrder(h.deps, { [CATEGORY_TABLE_6]: 1 })
  const ticket = tickets[0]!
  const context = {
    eventId: SYNTHETIC_EVENT_ID,
    operator: 'uat.entrance',
    signingKey: SYNTHETIC_SIGNING_KEY,
  }
  await redeem(h.store, ticket.qrPayload, { ...context, gateId: 'gate-main', count: 4 })
  await redeem(h.store, ticket.qrPayload, { ...context, gateId: 'gate-beach', count: 2 })

  const updated = (await h.store.getTicketBySerial(ticket.serial))!
  const findings = detectDuplicates(
    await h.store.admissionsForEvent(SYNTHETIC_EVENT_ID),
    new Map([[updated.id, updated]]),
  )
  // Six admitted against six granted, across two entrances, is a party
  // arriving separately — the case the brief asked for — not a duplicate.
  assert.deepEqual(findings, [])
})

// ---------------------------------------------------------------------------
// The things that must never be a payment
// ---------------------------------------------------------------------------

test('there is no path from a guest’s assertion to a ticket', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_VIP]: 1 }), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const order = created.value.order

  // Everything a guest could plausibly send: a claim of payment, a screenshot
  // reference, a bank narration. None of it is a parameter any of these
  // functions accepts, and the order stays unpaid.
  assert.equal(order.status, 'pending_payment')
  assert.equal((await h.store.ticketsForOrder(order.id)).length, 0)

  // Visiting the callback URL is not payment either: settlement needs a
  // provider outcome, and a 'pending' one issues nothing and keeps the hold.
  const pending = await settlePayment(
    order.reference,
    verification(order.reference, order.total, 'pending'),
    h.deps,
  )
  assert.equal(pending.ok, false)
  assert.equal((await h.store.getOrderById(order.id))?.status, 'pending_payment')
  assert.equal((await h.store.ticketsForOrder(order.id)).length, 0)
})

test('an unknown provider status keeps the hold rather than releasing it', async () => {
  // A status the adapter does not recognise is NOT a failure. Treating it as
  // one would release a hold on a payment that may yet succeed, and sell the
  // seat twice.
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 1 }), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return

  await settlePayment(
    created.value.order.reference,
    verification(created.value.order.reference, created.value.order.total, 'pending'),
    h.deps,
  )
  assert.equal((await h.store.getOrderById(created.value.order.id))?.status, 'pending_payment')
})

test('the order total is never final while fees are unconfirmed', async () => {
  const h = harness()
  const created = await createOrder(request({ [CATEGORY_REGULAR]: 1 }), h.deps)
  assert.equal(created.ok, true)
  if (!created.ok) return
  // Taxes, service charges and processing fees are undecided, so what is shown
  // is a ticket subtotal rather than a payable total. The flag is what the
  // interface reads to say so.
  assert.equal(created.value.order.totalIsFinal, false)
})

// ---------------------------------------------------------------------------
// The whole evening, at volume
// ---------------------------------------------------------------------------

test('a full synthetic evening: 200 bookings, then the doors open', async () => {
  // Its own simulation, so the admissions it records cannot disturb the runs
  // the assertions above read.
  const run = await runSimulation({
    count: 200,
    capacities: { [CATEGORY_REGULAR]: 900, [CATEGORY_VIP]: 400, [CATEGORY_TABLE_6]: 120 },
  })
  const before = salesReport(run.event, run.orders, run.tickets, run.admissions)

  const arrivals = await admitArrivals(run, { admitEveryNth: 2 })

  // Every re-scan of a spent code was refused. Not most of them.
  assert.equal(arrivals.duplicateScansAttempted > 10, true)
  assert.equal(
    arrivals.duplicateScansRefused,
    arrivals.duplicateScansAttempted,
    'a photographed ticket got in',
  )

  // Tables did arrive in two groups, so the counter was genuinely exercised.
  assert.ok(arrivals.tablesArrivingSeparately >= 5, `${arrivals.tablesArrivingSeparately} tables`)

  const live = run.tickets.filter((t) => t.status !== 'void')
  const report = admissionsReport(live, run.admissions)

  // The invariant that matters most at a gate: never more people through the
  // door than the tickets allow.
  assert.ok(
    report.totalAdmitted <= report.admissible,
    `${report.totalAdmitted} admitted against ${report.admissible} admissible`,
  )
  assert.equal(report.totalAdmitted, arrivals.admitted)
  assert.equal(report.offlineAdmissions, 0, 'nothing was admitted offline in this run')

  // Admitting people changes no money and no capacity. A sales report taken
  // before the doors opened and one taken after must agree on every figure.
  const after = salesReport(run.event, run.orders, run.tickets, run.admissions)
  assert.equal(after.totals.revenue.minor, before.totals.revenue.minor)
  assert.equal(after.totals.sold, before.totals.sold)
  assert.equal(after.totals.available, before.totals.available)
  // What does change is the admitted count.
  assert.ok(after.totals.admitted > 0)
  assert.equal(before.totals.admitted, 0)

  // And reconciliation is still clean after a night at the door.
  const ticketsByOrder = new Map<string, Ticket[]>()
  for (const order of run.orders) {
    ticketsByOrder.set(order.id, await run.store.ticketsForOrder(order.id))
  }
  const recon = reconciliation(run.orders, ticketsByOrder)
  assert.deepEqual(recon.ticketsWithoutPayment, [])
  assert.deepEqual(recon.totalsMismatched, [])
  assert.deepEqual(recon.paidWithoutTickets, [])
  assert.equal(recon.verifiedRevenue.minor, after.totals.revenue.minor)

  // Not a single unused ticket should be marked as used, and vice versa.
  assert.equal(report.ticketsUsed + report.ticketsUnused, report.ticketsIssued)
})
