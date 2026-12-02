import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMemoryStore } from '../lib/ticketing/memoryStore.ts'
import { checkPayload, detectDuplicates, redeem } from '../lib/ticketing/gate.ts'
import { issueTickets } from '../lib/ticketing/tickets.ts'
import { ticketPayload } from '../lib/ticketing/identity.ts'
import { money, type AdmissionRecord, type Order, type Ticket } from '../lib/ticketing/types.ts'

const KEY = 'a-test-signing-key-of-at-least-32-characters'
const EVENT = 'njs-phase-one-opening-2026-12-19'
const NOW = '2026-12-19T18:00:00.000Z'

function paidOrder(lines: { categoryId: string; categoryName: string; quantity: number; admits: number }[]): Order {
  return {
    id: 'order-1',
    reference: 'NJS-D19-AAAAAA',
    eventId: EVENT,
    status: 'paid',
    lines: lines.map((line) => ({
      categoryId: line.categoryId,
      categoryName: line.categoryName,
      quantity: line.quantity,
      admitsPerUnit: line.admits,
      unitPrice: money(1000),
      lineTotal: money(1000 * line.quantity),
    })),
    guest: {
      fullName: 'Test Guest',
      email: 'g@example.test',
      phone: '2348143085252',
      phoneDisplay: '0814 308 5252',
      partyName: null,
    },
    total: money(1000),
    totalIsFinal: false,
    method: 'paystack',
    createdAt: NOW,
    holdExpiresAt: null,
    paidAt: NOW,
    submissionId: '00000000-0000-4000-8000-000000000000',
  }
}

async function setup(
  lines: { categoryId: string; categoryName: string; quantity: number; admits: number }[],
) {
  const store = createMemoryStore()
  const order = paidOrder(lines)
  const issued = issueTickets(order, { signingKey: KEY, now: NOW })
  assert.ok(issued.ok)
  await store.saveTickets(order.id, issued.value)
  return { store, order, tickets: issued.value }
}

const context = (overrides: Partial<Parameters<typeof redeem>[2]> = {}) => ({
  eventId: EVENT,
  gateId: 'gate-1',
  operator: 'entrance',
  count: 1,
  now: NOW,
  signingKey: KEY,
  ...overrides,
})

// ---------------------------------------------------------------------------
// Single use
// ---------------------------------------------------------------------------

test('a single-admission ticket admits once, and the second scan is refused', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  const payload = tickets[0]!.qrPayload

  const first = await redeem(store, payload, context())
  assert.ok(first.ok)
  assert.equal(first.value.remaining, 0)
  assert.equal(first.value.ticket.status, 'fully_admitted')

  const second = await redeem(store, payload, context())
  assert.equal(second.ok, false, 'a copied code must not admit a second person')
  if (!second.ok) assert.equal(second.error.code, 'TICKET_ALREADY_REDEEMED')
})

test('the same code at two gates at once admits exactly once', async () => {
  // The check and the increment are one operation in the store. A
  // read-decide-write would let both gates see "unused" and both admit.
  const { store, tickets } = await setup([
    { categoryId: 'vip', categoryName: 'VIP', quantity: 1, admits: 1 },
  ])
  const payload = tickets[0]!.qrPayload

  const results = await Promise.all([
    redeem(store, payload, context({ gateId: 'gate-1' })),
    redeem(store, payload, context({ gateId: 'gate-2' })),
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)

  const admissions = await store.admissionsForTicket(tickets[0]!.id)
  assert.equal(admissions.reduce((sum, a) => sum + a.count, 0), 1)
})

// ---------------------------------------------------------------------------
// Table for 6
// ---------------------------------------------------------------------------

test('a table admits its party in instalments and then stops', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'table-6', categoryName: 'Table for 6', quantity: 1, admits: 6 },
  ])
  const payload = tickets[0]!.qrPayload
  assert.equal(tickets.length, 1, 'a table is ONE ticket, not six')

  const four = await redeem(store, payload, context({ count: 4 }))
  assert.ok(four.ok)
  assert.equal(four.value.ticket.admitted, 4)
  assert.equal(four.value.remaining, 2)
  assert.equal(four.value.ticket.status, 'valid', 'still valid: two of the party are to come')
  assert.match(four.value.headline, /2 of 6 still to come/)

  const two = await redeem(store, payload, context({ count: 2 }))
  assert.ok(two.ok)
  assert.equal(two.value.remaining, 0)
  assert.equal(two.value.ticket.status, 'fully_admitted')
  assert.match(two.value.headline, /table complete/)

  const extra = await redeem(store, payload, context({ count: 1 }))
  assert.equal(extra.ok, false, 'a seventh guest must not be admitted on a table for six')
})

test('admitting more than remain is refused outright, not clamped', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'table-6', categoryName: 'Table for 6', quantity: 1, admits: 6 },
  ])
  const payload = tickets[0]!.qrPayload
  await redeem(store, payload, context({ count: 5 }))

  const over = await redeem(store, payload, context({ count: 3 }))
  assert.equal(over.ok, false)
  if (!over.ok) {
    assert.equal(over.error.code, 'TICKET_FULLY_ADMITTED')
    // The operator is told the real number rather than being silently given
    // fewer admissions than they asked for.
    assert.match(over.error.message, /Only 1 of that ticket's 6 admissions remains/)
  }
  const after = await store.getTicketBySerial(tickets[0]!.serial)
  assert.equal(after!.admitted, 5, 'nothing should have been admitted by the refused scan')
})

test('admitting zero or a negative number is refused', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'table-6', categoryName: 'Table for 6', quantity: 1, admits: 6 },
  ])
  for (const count of [0, -3]) {
    const result = await redeem(store, tickets[0]!.qrPayload, context({ count }))
    assert.equal(result.ok, false)
  }
})

// ---------------------------------------------------------------------------
// Authenticity
// ---------------------------------------------------------------------------

test('a forged signature is refused', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  const forged = `NJS1:${tickets[0]!.serial}:AAAAAAAAAAAAAAAA`
  const result = await redeem(store, forged, context())
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'TICKET_INVALID_SIGNATURE')
})

test('a ticket signed for another category does not admit to this one', async () => {
  // A Regular holder editing the category to reach the VIP area.
  const { store, tickets } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  const upgraded = ticketPayload(
    { serial: tickets[0]!.serial, eventId: EVENT, categoryId: 'vip', admits: 1 },
    KEY,
  )
  const result = await redeem(store, upgraded, context())
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'TICKET_INVALID_SIGNATURE')
})

test('a ticket signed to admit more people than it was sold does not admit them', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  const inflated = ticketPayload(
    { serial: tickets[0]!.serial, eventId: EVENT, categoryId: 'regular', admits: 50 },
    KEY,
  )
  const result = await redeem(store, inflated, context())
  assert.equal(result.ok, false)
})

test('a ticket for another event is refused', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  const result = await redeem(store, tickets[0]!.qrPayload, context({ eventId: 'some-other-event' }))
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'TICKET_WRONG_EVENT')
})

test('an unknown serial and a bad signature give the SAME message', async () => {
  // Telling a forger which half they got right is free help.
  const { store, tickets } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  const unknown = checkPayload('NJS1:T-ZZZZZZZZ:AAAAAAAAAAAAAAAA', null, { eventId: EVENT, signingKey: KEY })
  const badSig = checkPayload(
    `NJS1:${tickets[0]!.serial}:AAAAAAAAAAAAAAAA`,
    tickets[0]!,
    { eventId: EVENT, signingKey: KEY },
  )
  assert.equal(unknown.ok, false)
  assert.equal(badSig.ok, false)
  if (!unknown.ok && !badSig.ok) {
    // Different codes for our logs, equally uninformative messages for a scanner.
    assert.ok(!unknown.error.message.includes('signature'))
    assert.ok(!badSig.error.message.includes('found'))
  }
})

test('nonsense scanned at a gate gets a clear refusal, not a crash', async () => {
  const { store } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  for (const payload of ['', 'hello', 'NJS1:', '{"json":true}']) {
    const result = await redeem(store, payload, context())
    assert.equal(result.ok, false)
  }
})

test('a voided ticket does not admit', async () => {
  const { store, order, tickets } = await setup([
    { categoryId: 'regular', categoryName: 'Regular', quantity: 1, admits: 1 },
  ])
  await store.voidTicketsForOrder(order.id)
  const result = await redeem(store, tickets[0]!.qrPayload, context())
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'TICKET_VOID')
})

test('checking a ticket does not admit anybody', async () => {
  // The reason Check and Admit are separate: at a gate, a look-up that consumed
  // an admission would turn guests away on a double-tap.
  const { store, tickets } = await setup([
    { categoryId: 'table-6', categoryName: 'Table for 6', quantity: 1, admits: 6 },
  ])
  const ticket = await store.getTicketBySerial(tickets[0]!.serial)
  for (let i = 0; i < 5; i++) {
    const checked = checkPayload(tickets[0]!.qrPayload, ticket, { eventId: EVENT, signingKey: KEY })
    assert.ok(checked.ok)
  }
  const after = await store.getTicketBySerial(tickets[0]!.serial)
  assert.equal(after!.admitted, 0)
})

// ---------------------------------------------------------------------------
// The audit trail
// ---------------------------------------------------------------------------

test('every admission records the gate, the operator and the time', async () => {
  const { store, tickets } = await setup([
    { categoryId: 'table-6', categoryName: 'Table for 6', quantity: 1, admits: 6 },
  ])
  await redeem(store, tickets[0]!.qrPayload, context({ count: 2, gateId: 'west-gate', operator: 'entrance' }))
  const admissions = await store.admissionsForTicket(tickets[0]!.id)
  assert.equal(admissions.length, 1)
  assert.equal(admissions[0]!.gateId, 'west-gate')
  assert.equal(admissions[0]!.operator, 'entrance')
  assert.equal(admissions[0]!.count, 2)
  assert.equal(admissions[0]!.admittedAt, NOW)
  assert.equal(admissions[0]!.offline, false)
})

// ---------------------------------------------------------------------------
// Duplicate detection
// ---------------------------------------------------------------------------

function admission(overrides: Partial<AdmissionRecord>): AdmissionRecord {
  return {
    id: 'a1',
    ticketId: 't1',
    eventId: EVENT,
    count: 1,
    admittedAt: NOW,
    gateId: 'gate-1',
    operator: 'entrance',
    staffAccountId: null,
    offline: false,
    ...overrides,
  }
}

function ticketStub(overrides: Partial<Ticket>): Ticket {
  return {
    id: 't1',
    serial: 'T-AAAAAAAA',
    orderId: 'o1',
    eventId: EVENT,
    categoryId: 'regular',
    categoryName: 'Regular',
    admits: 1,
    admitted: 1,
    status: 'fully_admitted',
    issuedAt: NOW,
    qrPayload: 'x',
    ...overrides,
  }
}

test('one admission on a single ticket is not a duplicate', () => {
  const tickets = new Map([['t1', ticketStub({})]])
  assert.deepEqual(detectDuplicates([admission({})], tickets), [])
})

test('a single-admission ticket used at two gates is reported', () => {
  // The counts can still add up to one each while one person entered twice.
  const tickets = new Map([['t1', ticketStub({})]])
  const findings = detectDuplicates(
    [
      admission({ id: 'a1', gateId: 'gate-1', offline: true }),
      admission({ id: 'a2', gateId: 'gate-2', offline: true }),
    ],
    tickets,
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.serial, 'T-AAAAAAAA')
  assert.deepEqual(findings[0]!.gates, ['gate-1', 'gate-2'])
  assert.equal(findings[0]!.offlineInvolved, true)
})

test('a table admitted beyond its allowance is reported', () => {
  const tickets = new Map([['t1', ticketStub({ admits: 6, admitted: 6 })]])
  const findings = detectDuplicates(
    [admission({ id: 'a1', count: 6 }), admission({ id: 'a2', count: 2, gateId: 'gate-2' })],
    tickets,
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.totalAdmitted, 8)
  assert.equal(findings[0]!.admits, 6)
})

test('a table admitted in instalments at one gate is not a duplicate', () => {
  const tickets = new Map([['t1', ticketStub({ admits: 6, admitted: 6 })]])
  const findings = detectDuplicates(
    [admission({ id: 'a1', count: 4 }), admission({ id: 'a2', count: 2 })],
    tickets,
  )
  assert.deepEqual(findings, [], 'arriving in twos is the normal case, not an anomaly')
})
