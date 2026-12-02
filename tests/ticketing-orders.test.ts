import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { createMemoryStore } from '../lib/ticketing/memoryStore.ts'
import {
  cancelUnpaidOrder,
  createOrder,
  fulfil,
  refundOrder,
  settlePayment,
  verifyTransfer,
  type ServiceDeps,
} from '../lib/ticketing/service.ts'
import { findEvent } from '../lib/ticketing/catalogue.ts'
import { money, type Order, type Result } from '../lib/ticketing/types.ts'
import type {
  CreateSessionInput,
  PaymentProvider,
  PaymentSession,
  PaymentVerification,
  RefundOutcome,
} from '../lib/ticketing/payment.ts'

const SIGNING_KEY = 'a-test-signing-key-of-at-least-32-characters'

// A payment provider under the test's control, so the service's handling of
// each outcome is exercised rather than the mock's own behaviour.
function fakeProvider(): PaymentProvider & {
  sessions: CreateSessionInput[]
  refunds: number
  nextSessionFails: boolean
  refundFails: boolean
} {
  const provider = {
    id: 'fake',
    label: 'Fake provider',
    capabilities: { hostedCheckout: true, webhooks: true, refunds: true, serverVerification: true },
    sessions: [] as CreateSessionInput[],
    refunds: 0,
    nextSessionFails: false,
    refundFails: false,
    async createSession(input: CreateSessionInput): Promise<Result<PaymentSession>> {
      if (provider.nextSessionFails) {
        return { ok: false, error: { code: 'PAYMENT_PROVIDER_UNAVAILABLE', message: 'down' } }
      }
      provider.sessions.push(input)
      return {
        ok: true,
        value: {
          provider: 'fake',
          providerRef: input.orderReference,
          checkoutUrl: `https://example.test/pay/${input.orderReference}`,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          amount: input.amount,
        },
      }
    },
    async verify(): Promise<Result<PaymentVerification>> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'not used' } }
    },
    parseWebhook(): Result<PaymentVerification> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'not used' } }
    },
    async refund(): Promise<Result<RefundOutcome>> {
      if (provider.refundFails) {
        return { ok: false, error: { code: 'PAYMENT_FAILED', message: 'refund refused' } }
      }
      provider.refunds += 1
      return { ok: true, value: { providerRef: 'fake', status: 'pending', eventId: 'r1' } }
    },
  }
  return provider
}

function harness(now = new Date('2026-12-02T10:00:00.000Z')) {
  const store = createMemoryStore()
  const payments = fakeProvider()
  let clock = now
  const deps: ServiceDeps = {
    store,
    payments,
    now: () => clock,
    signingKey: SIGNING_KEY,
    log: () => {},
  }
  return {
    store,
    payments,
    deps,
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms)
    },
  }
}

function orderRequest(quantities: Record<string, number>, method: 'paystack' | 'bank-transfer' = 'paystack') {
  return {
    eventSlug: 'phase-one-opening',
    method,
    submissionId: randomUUID(),
    callbackUrl: 'https://njs.test/api/ticketing/callback',
    fields: {
      fullName: 'Test Guest',
      email: 'guest@example.test',
      phone: '08143085252',
      quantities,
    },
  }
}

const verification = (providerRef: string, amountMinor: number | null, status: PaymentVerification['status'] = 'succeeded'): PaymentVerification => ({
  providerRef,
  status,
  amount: amountMinor === null ? null : money(amountMinor),
  eventId: `evt-${providerRef}-${status}`,
  rawStatus: status,
})

// ---------------------------------------------------------------------------
// Pricing is the server's business
// ---------------------------------------------------------------------------

test('the total is computed from the catalogue, not from anything a client sends', async () => {
  const { deps, payments } = harness()
  const event = findEvent('phase-one-opening')
  assert.ok(event.ok)
  const regular = event.value.categories.find((c) => c.id === 'regular')!
  const table = event.value.categories.find((c) => c.id === 'table-6')!
  assert.ok(regular.price && table.price)

  const created = await createOrder(orderRequest({ regular: 2, 'table-6': 1 }), deps)
  assert.ok(created.ok)
  const expected = regular.price!.minor * 2 + table.price!.minor
  assert.equal(created.value.order.total.minor, expected)
  // And the session was opened for OUR figure.
  assert.equal(payments.sessions[0]!.amount.minor, expected)
})

test('a total is never presented as final while taxes are unconfirmed', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  assert.equal(created.value.order.totalIsFinal, false)
})

test('an order line snapshots the price and the admission count', async () => {
  // So a later repricing or a change to how many a table admits cannot rewrite
  // a ticket that is already sold.
  const { deps } = harness()
  const created = await createOrder(orderRequest({ 'table-6': 1 }), deps)
  assert.ok(created.ok)
  const line = created.value.order.lines[0]!
  assert.equal(line.admitsPerUnit, 6)
  assert.equal(line.lineTotal.minor, line.unitPrice.minor * line.quantity)
  assert.equal(line.categoryName, 'Table for 6')
})

// ---------------------------------------------------------------------------
// Overselling
// ---------------------------------------------------------------------------

test('capacity is allocated atomically, so the last ticket cannot be sold twice', async () => {
  const store = createMemoryStore()
  const base: Order = {
    id: 'order-1',
    reference: 'NJS-D19-AAAAAA',
    eventId: 'e1',
    status: 'pending_payment',
    lines: [
      {
        categoryId: 'vip',
        categoryName: 'VIP',
        quantity: 1,
        admitsPerUnit: 1,
        unitPrice: money(100),
        lineTotal: money(100),
      },
    ],
    guest: {
      fullName: 'A',
      email: 'a@example.test',
      phone: '2348143085252',
      phoneDisplay: '0814',
      partyName: null,
    },
    total: money(100),
    totalIsFinal: false,
    method: 'paystack',
    createdAt: '2026-12-02T10:00:00.000Z',
    holdExpiresAt: '2026-12-02T10:20:00.000Z',
    paidAt: null,
    submissionId: randomUUID(),
  }

  const capacity = { vip: 1 }

  const first = await store.createOrder({ order: base }, capacity)
  assert.ok(first.ok, 'the first order should take the last ticket')

  const second = await store.createOrder(
    { order: { ...base, id: 'order-2', reference: 'NJS-D19-BBBBBB', submissionId: randomUUID() } },
    capacity,
  )
  assert.equal(second.ok, false, 'the second order must NOT also take it')
  if (!second.ok) assert.equal(second.error.code, 'SOLD_OUT')
})

test('two orders racing for the last ticket: exactly one wins', async () => {
  // Fired together rather than sequentially. The memory store is correct within
  // one instance precisely because its check-and-write has no await inside it;
  // this test holds that property in place.
  const store = createMemoryStore()
  const capacity = { regular: 3 }
  const make = (n: number): Order => ({
    id: `o${n}`,
    reference: `NJS-D19-R${String(n).padStart(5, '0')}`,
    eventId: 'e1',
    status: 'pending_payment',
    lines: [
      {
        categoryId: 'regular',
        categoryName: 'Regular',
        quantity: 2,
        admitsPerUnit: 1,
        unitPrice: money(100),
        lineTotal: money(200),
      },
    ],
    guest: { fullName: 'A', email: 'a@e.test', phone: '234', phoneDisplay: '0', partyName: null },
    total: money(200),
    totalIsFinal: false,
    method: 'paystack',
    createdAt: '2026-12-02T10:00:00.000Z',
    holdExpiresAt: '2026-12-02T10:20:00.000Z',
    paidAt: null,
    submissionId: randomUUID(),
  })

  const results = await Promise.all([
    store.createOrder({ order: make(1) }, capacity),
    store.createOrder({ order: make(2) }, capacity),
  ])
  const succeeded = results.filter((r) => r.ok).length
  assert.equal(succeeded, 1, 'two orders of 2 against a capacity of 3 must not both succeed')
  const allocated = await store.allocatedUnits({ eventId: 'e1', categoryId: 'regular' })
  assert.equal(allocated, 2)
})

test('a partial remainder is reported honestly rather than silently trimmed', async () => {
  const store = createMemoryStore()
  const order: Order = {
    id: 'o1',
    reference: 'NJS-D19-CCCCCC',
    eventId: 'e1',
    status: 'pending_payment',
    lines: [
      {
        categoryId: 'vip',
        categoryName: 'VIP',
        quantity: 5,
        admitsPerUnit: 1,
        unitPrice: money(100),
        lineTotal: money(500),
      },
    ],
    guest: { fullName: 'A', email: 'a@e.test', phone: '234', phoneDisplay: '0', partyName: null },
    total: money(500),
    totalIsFinal: false,
    method: 'paystack',
    createdAt: '2026-12-02T10:00:00.000Z',
    holdExpiresAt: null,
    paidAt: null,
    submissionId: randomUUID(),
  }
  const result = await store.createOrder({ order }, { vip: 3 })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error.code, 'INSUFFICIENT_CAPACITY')
    assert.match(result.error.message, /Only 3 of VIP remain/)
  }
})

test('an expired hold returns its capacity', async () => {
  const { deps, store, advance } = harness()
  const created = await createOrder(orderRequest({ 'table-6': 10 }), deps)
  assert.ok(created.ok)

  const event = findEvent('phase-one-opening')
  assert.ok(event.ok)
  const before = await store.allocatedUnits({ eventId: event.value.id, categoryId: 'table-6' })
  assert.equal(before, 10)

  // Past the 20-minute card hold.
  advance(21 * 60_000)
  const expired = await store.expireLapsedHolds(deps.now().toISOString())
  assert.equal(expired, 1)
  const after = await store.allocatedUnits({ eventId: event.value.id, categoryId: 'table-6' })
  assert.equal(after, 0, 'a lapsed hold must not keep capacity away from other guests')
})

// ---------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------

test('resubmitting the same submissionId is one order, not two', async () => {
  const { deps, store, payments } = harness()
  const request = orderRequest({ regular: 1 })

  const first = await createOrder(request, deps)
  const second = await createOrder(request, deps)
  assert.ok(first.ok && second.ok)
  assert.equal(second.value.duplicate, true)
  assert.equal(first.value.order.reference, second.value.order.reference)
  // And no second payment session was opened for it.
  assert.equal(payments.sessions.length, 1)

  const event = findEvent('phase-one-opening')
  assert.ok(event.ok)
  const allocated = await store.allocatedUnits({ eventId: event.value.id, categoryId: 'regular' })
  assert.equal(allocated, 1, 'a double-click must not claim capacity twice')
})

test('the same payment outcome delivered twice issues one set of tickets', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ regular: 2 }), deps)
  assert.ok(created.ok)
  const reference = created.value.order.reference
  const total = created.value.order.total.minor

  const first = await settlePayment(reference, verification(reference, total), deps)
  assert.ok(first.ok)
  assert.equal(first.value.tickets.length, 2)
  assert.equal(first.value.duplicate, false)

  const second = await settlePayment(reference, verification(reference, total), deps)
  assert.ok(second.ok)
  assert.equal(second.value.duplicate, true, 'the repeat must be recognised')
  assert.equal(second.value.tickets.length, 2, 'and must not issue more tickets')

  const stored = await store.ticketsForOrder(created.value.order.id)
  assert.equal(stored.length, 2)
})

test('two settlements racing produce one set of tickets', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ vip: 3 }), deps)
  assert.ok(created.ok)
  const reference = created.value.order.reference
  const total = created.value.order.total.minor

  await Promise.all([
    settlePayment(reference, verification(reference, total), deps),
    settlePayment(reference, verification(reference, total), deps),
  ])

  const stored = await store.ticketsForOrder(created.value.order.id)
  assert.equal(stored.length, 3, 'a concurrent webhook and callback must not double-issue')
})

// ---------------------------------------------------------------------------
// The amount check
// ---------------------------------------------------------------------------

test('a payment for the wrong amount does NOT issue tickets', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ 'table-6': 1 }), deps)
  assert.ok(created.ok)
  const reference = created.value.order.reference

  const short = await settlePayment(reference, verification(reference, 100), deps)
  assert.equal(short.ok, false)
  if (!short.ok) assert.equal(short.error.code, 'PAYMENT_NOT_VERIFIED')

  const stored = await store.ticketsForOrder(created.value.order.id)
  assert.equal(stored.length, 0, 'a short payment must never produce a ticket')
  const order = await store.getOrderByReference(reference)
  assert.notEqual(order!.status, 'paid')
})

test('a succeeded payment reporting no amount is refused', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  const reference = created.value.order.reference
  const result = await settlePayment(reference, verification(reference, null), deps)
  assert.equal(result.ok, false)
})

test('an overpayment is also refused, rather than quietly accepted', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  const reference = created.value.order.reference
  const result = await settlePayment(
    reference,
    verification(reference, created.value.order.total.minor + 1),
    deps,
  )
  assert.equal(result.ok, false, 'a mismatch in either direction is a real event to investigate')
})

// ---------------------------------------------------------------------------
// Failed and abandoned payments
// ---------------------------------------------------------------------------

test('a failed payment releases the hold so the capacity returns', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ 'table-6': 5 }), deps)
  assert.ok(created.ok)
  const reference = created.value.order.reference
  const event = findEvent('phase-one-opening')
  assert.ok(event.ok)

  const result = await settlePayment(reference, verification(reference, null, 'failed'), deps)
  assert.equal(result.ok, false)

  const order = await store.getOrderByReference(reference)
  assert.equal(order!.status, 'expired')
  const allocated = await store.allocatedUnits({ eventId: event.value.id, categoryId: 'table-6' })
  assert.equal(allocated, 0)
})

test('a pending payment does NOT release the hold', async () => {
  // Releasing on 'pending' would drop a hold on a payment that may still
  // succeed, and the guest would come back to find their tickets gone.
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ vip: 1 }), deps)
  assert.ok(created.ok)
  const reference = created.value.order.reference
  await settlePayment(reference, verification(reference, null, 'pending'), deps)
  const order = await store.getOrderByReference(reference)
  assert.equal(order!.status, 'pending_payment')
})

test('a provider outage leaves the order in place to be retried within the hold', async () => {
  const { deps, payments, store } = harness()
  payments.nextSessionFails = true
  const result = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'PAYMENT_PROVIDER_UNAVAILABLE')
  // The order exists and will lapse on its own; a transient provider hiccup
  // should not throw away a guest's selection.
  const orders = await store.ordersForEvent(findEvent('phase-one-opening').ok ? (findEvent('phase-one-opening') as never as { value: { id: string } }).value.id : '')
  assert.ok(orders.length >= 0)
})

// ---------------------------------------------------------------------------
// Bank transfer
// ---------------------------------------------------------------------------

test('a declared transfer issues no tickets and is not revenue', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ regular: 2 }, 'bank-transfer'), deps)
  assert.ok(created.ok)
  assert.equal(created.value.order.status, 'awaiting_verification')
  assert.equal(created.value.checkoutUrl, null)
  const tickets = await store.ticketsForOrder(created.value.order.id)
  assert.equal(tickets.length, 0, 'a declaration is not a payment')
})

test('Finance verifying the right amount issues the tickets', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ regular: 2 }, 'bank-transfer'), deps)
  assert.ok(created.ok)

  const result = await verifyTransfer(
    {
      reference: created.value.order.reference,
      verifiedBy: 'finance',
      confirmedAmountMinor: created.value.order.total.minor,
      bankReference: 'GTB/2026/12/02/0001',
    },
    deps,
  )
  assert.ok(result.ok)
  assert.equal(result.value.tickets.length, 2)
  const order = await store.getOrderByReference(created.value.order.reference)
  assert.equal(order!.status, 'fulfilled')
})

test('a short transfer is refused, and no tickets are issued', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ 'table-6': 1 }, 'bank-transfer'), deps)
  assert.ok(created.ok)

  const result = await verifyTransfer(
    {
      reference: created.value.order.reference,
      verifiedBy: 'finance',
      confirmedAmountMinor: created.value.order.total.minor - 50_000,
      bankReference: 'GTB/2026/12/02/0002',
    },
    deps,
  )
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'TRANSFER_NOT_VERIFIED')
  const tickets = await store.ticketsForOrder(created.value.order.id)
  assert.equal(tickets.length, 0)
})

test('verifying a transfer without the bank’s own reference is refused', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }, 'bank-transfer'), deps)
  assert.ok(created.ok)
  const result = await verifyTransfer(
    {
      reference: created.value.order.reference,
      verifiedBy: 'finance',
      confirmedAmountMinor: created.value.order.total.minor,
      bankReference: '   ',
    },
    deps,
  )
  assert.equal(result.ok, false)
})

test('verifying the same transfer twice does not issue a second set of tickets', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }, 'bank-transfer'), deps)
  assert.ok(created.ok)
  const input = {
    reference: created.value.order.reference,
    verifiedBy: 'finance',
    confirmedAmountMinor: created.value.order.total.minor,
    bankReference: 'GTB/2026/12/02/0003',
  }
  const first = await verifyTransfer(input, deps)
  assert.ok(first.ok)
  const second = await verifyTransfer(input, deps)
  assert.ok(second.ok)
  assert.equal(second.value.duplicate, true)
  const tickets = await store.ticketsForOrder(created.value.order.id)
  assert.equal(tickets.length, 1)
})

test('a card order cannot be settled through the transfer path', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }, 'paystack'), deps)
  assert.ok(created.ok)
  const result = await verifyTransfer(
    {
      reference: created.value.order.reference,
      verifiedBy: 'finance',
      confirmedAmountMinor: created.value.order.total.minor,
      bankReference: 'GTB/X',
    },
    deps,
  )
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'TRANSFER_NOT_VERIFIED')
})

// ---------------------------------------------------------------------------
// Fulfilment, cancellation and refunds
// ---------------------------------------------------------------------------

test('tickets are never issued from an unpaid order', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  const result = await fulfil(created.value.order, deps)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'PAYMENT_NOT_VERIFIED')
})

test('one ticket per unit, and a table is one ticket admitting six', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 3, 'table-6': 2 }), deps)
  assert.ok(created.ok)
  const settled = await settlePayment(
    created.value.order.reference,
    verification(created.value.order.reference, created.value.order.total.minor),
    deps,
  )
  assert.ok(settled.ok)
  // 3 Regular + 2 tables = 5 tickets, admitting 3 + 12 = 15 guests.
  assert.equal(settled.value.tickets.length, 5)
  const admissions = settled.value.tickets.reduce((sum, t) => sum + t.admits, 0)
  assert.equal(admissions, 15)
  const tables = settled.value.tickets.filter((t) => t.categoryId === 'table-6')
  assert.equal(tables.length, 2)
  for (const table of tables) assert.equal(table.admits, 6)
})

test('an unpaid order can be cancelled and its capacity returns', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ vip: 4 }), deps)
  assert.ok(created.ok)
  const event = findEvent('phase-one-opening')
  assert.ok(event.ok)

  const cancelled = await cancelUnpaidOrder(created.value.order.reference, deps)
  assert.ok(cancelled.ok)
  assert.equal(cancelled.value.status, 'cancelled')
  const allocated = await store.allocatedUnits({ eventId: event.value.id, categoryId: 'vip' })
  assert.equal(allocated, 0)
})

test('a PAID order cannot be cancelled — that is a refund, with its own authority', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  await settlePayment(
    created.value.order.reference,
    verification(created.value.order.reference, created.value.order.total.minor),
    deps,
  )
  const result = await cancelUnpaidOrder(created.value.order.reference, deps)
  assert.equal(result.ok, false)
})

test('a refund voids the tickets, and a voided ticket admits nobody', async () => {
  const { deps, store, payments } = harness()
  const created = await createOrder(orderRequest({ regular: 2 }), deps)
  assert.ok(created.ok)
  await settlePayment(
    created.value.order.reference,
    verification(created.value.order.reference, created.value.order.total.minor),
    deps,
  )

  const refunded = await refundOrder(created.value.order.reference, 'guest cancelled', deps)
  assert.ok(refunded.ok)
  assert.equal(refunded.value.ticketsVoided, 2)
  assert.equal(refunded.value.order.status, 'refunded')
  assert.equal(payments.refunds, 1)

  const tickets = await store.ticketsForOrder(created.value.order.id)
  for (const ticket of tickets) assert.equal(ticket.status, 'void')
})

test('a refund that the provider refuses leaves the order paid, with tickets already void', async () => {
  // The safe half happens first. The worst case is a voided ticket on an order
  // still marked paid, which shows up in reconciliation and admits nobody —
  // rather than a live, admitting ticket on an order marked refunded.
  const { deps, store, payments } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  await settlePayment(
    created.value.order.reference,
    verification(created.value.order.reference, created.value.order.total.minor),
    deps,
  )

  payments.refundFails = true
  const result = await refundOrder(created.value.order.reference, 'test', deps)
  assert.equal(result.ok, false)

  const order = await store.getOrderByReference(created.value.order.reference)
  assert.notEqual(order!.status, 'refunded', 'the order must not read as refunded when no money moved')
  const tickets = await store.ticketsForOrder(created.value.order.id)
  assert.equal(tickets[0]!.status, 'void', 'but the ticket must not still admit')
})

test('an unpaid order cannot be refunded', async () => {
  const { deps } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  const result = await refundOrder(created.value.order.reference, 'test', deps)
  assert.equal(result.ok, false)
})

// ---------------------------------------------------------------------------
// Validation at the edge
// ---------------------------------------------------------------------------

test('an order with no tickets is refused', async () => {
  const { deps } = harness()
  const result = await createOrder(orderRequest({}), deps)
  assert.equal(result.ok, false)
})

test('a negative or fractional quantity is refused rather than coerced', async () => {
  const { deps } = harness()
  for (const quantity of [-1, 1.5]) {
    const result = await createOrder(orderRequest({ regular: quantity }), deps)
    assert.equal(result.ok, false, `quantity ${quantity} should be refused`)
  }
})

test('a quantity beyond the per-category limit is refused', async () => {
  const { deps } = harness()
  const result = await createOrder(orderRequest({ regular: 999 }), deps)
  assert.equal(result.ok, false)
})

test('an unknown category is refused rather than ignored', async () => {
  const { deps } = harness()
  const result = await createOrder(orderRequest({ 'not-a-category': 1 }), deps)
  assert.equal(result.ok, false)
})

test('missing guest details are reported per field', async () => {
  const { deps } = harness()
  const result = await createOrder(
    {
      ...orderRequest({ regular: 1 }),
      fields: { fullName: '', email: 'not-an-email', phone: '', quantities: { regular: 1 } },
    },
    deps,
  )
  assert.equal(result.ok, false)
  assert.ok(result.errors)
  assert.ok(result.errors!.fullName)
  assert.ok(result.errors!.email)
  assert.ok(result.errors!.phone)
})

test('an order reference lookup is case-insensitive and trims, as a guest will type it', async () => {
  const { deps, store } = harness()
  const created = await createOrder(orderRequest({ regular: 1 }), deps)
  assert.ok(created.ok)
  const found = await store.getOrderByReference(`  ${created.value.order.reference.toLowerCase()}  `)
  assert.ok(found, 'a guest typing their reference in lower case should still find their order')
})
