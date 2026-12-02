import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  admissionsReport,
  outstandingPayments,
  reconciliation,
  salesReport,
} from '../lib/ticketing/reports.ts'
import { money, type AdmissionRecord, type Order, type OrderStatus, type Ticket, type TicketedEvent } from '../lib/ticketing/types.ts'

const NOW = '2026-12-19T18:00:00.000Z'

const EVENT: TicketedEvent = {
  id: 'e1',
  slug: 'e1',
  name: 'Opening',
  tagline: '',
  description: '',
  dateIso: '2026-12-19',
  dateDisplay: '19 December 2026',
  timeDisplay: '11:00',
  venueName: 'NJS',
  venueLines: [],
  salesStatus: 'on-sale',
  categories: [
    {
      id: 'regular',
      name: 'Regular',
      summary: '',
      admits: 1,
      price: money(10_000),
      capacity: 100,
      benefits: [],
      rank: 1,
    },
    {
      id: 'table-6',
      name: 'Table for 6',
      summary: '',
      admits: 6,
      price: money(300_000),
      // Unapproved capacity, on purpose: the reports must handle it.
      capacity: null,
      benefits: [],
      rank: 2,
    },
  ],
}

function order(
  reference: string,
  status: OrderStatus,
  lines: { categoryId: string; categoryName: string; quantity: number; admits: number; unit: number }[],
  method: Order['method'] = 'paystack',
  holdExpiresAt: string | null = null,
): Order {
  const built = lines.map((line) => ({
    categoryId: line.categoryId,
    categoryName: line.categoryName,
    quantity: line.quantity,
    admitsPerUnit: line.admits,
    unitPrice: money(line.unit),
    lineTotal: money(line.unit * line.quantity),
  }))
  return {
    id: `id-${reference}`,
    reference,
    eventId: 'e1',
    status,
    lines: built,
    guest: {
      fullName: 'Guest',
      email: 'g@example.test',
      phone: '234',
      phoneDisplay: '0',
      partyName: null,
    },
    total: money(built.reduce((sum, l) => sum + l.lineTotal.minor, 0)),
    totalIsFinal: false,
    method,
    createdAt: NOW,
    holdExpiresAt,
    paidAt: status === 'paid' || status === 'fulfilled' ? NOW : null,
    submissionId: `sub-${reference}`,
  }
}

const REGULAR = { categoryId: 'regular', categoryName: 'Regular', admits: 1, unit: 10_000 }

test('a declared bank transfer is OUTSTANDING, never revenue', () => {
  // The single most damaging thing a ticketing report can do is show NJS money
  // it does not have.
  const orders = [
    order('A', 'fulfilled', [{ ...REGULAR, quantity: 2 }]),
    order('B', 'awaiting_verification', [{ ...REGULAR, quantity: 3 }], 'bank-transfer'),
  ]
  const report = salesReport(EVENT, orders, [], [])
  const regular = report.rows.find((r) => r.categoryId === 'regular')!

  assert.equal(regular.sold, 2)
  assert.equal(regular.pending, 3)
  assert.equal(regular.revenue.minor, 20_000, 'only the verified order counts as revenue')
  assert.equal(regular.outstanding.minor, 30_000)
})

test('cancelled, expired and refunded orders count as neither sold nor pending', () => {
  const orders = [
    order('A', 'cancelled', [{ ...REGULAR, quantity: 5 }]),
    order('B', 'expired', [{ ...REGULAR, quantity: 5 }]),
    order('C', 'refunded', [{ ...REGULAR, quantity: 5 }]),
  ]
  const report = salesReport(EVENT, orders, [], [])
  const regular = report.rows.find((r) => r.categoryId === 'regular')!
  assert.equal(regular.sold, 0)
  assert.equal(regular.pending, 0)
  assert.equal(regular.revenue.minor, 0)
  assert.equal(regular.allocated, 0, 'and they must not hold capacity')
})

test('an unknown capacity reports null availability rather than a guess', () => {
  const report = salesReport(EVENT, [order('A', 'paid', [{ ...REGULAR, quantity: 1 }])], [], [])
  const table = report.rows.find((r) => r.categoryId === 'table-6')!
  assert.equal(table.capacity, null)
  assert.equal(table.available, null, 'showing 0 or a large number would both be inventions')

  assert.equal(report.capacityIncomplete, true)
  assert.equal(report.totals.capacity, null, 'a total containing an unknown is itself unknown')
  assert.equal(report.totals.available, null)
})

test('availability is capacity less everything holding it', () => {
  const orders = [
    order('A', 'fulfilled', [{ ...REGULAR, quantity: 10 }]),
    order('B', 'pending_payment', [{ ...REGULAR, quantity: 5 }]),
  ]
  const report = salesReport(EVENT, orders, [], [])
  const regular = report.rows.find((r) => r.categoryId === 'regular')!
  assert.equal(regular.allocated, 15)
  assert.equal(regular.available, 85, 'an unpaid hold still keeps a ticket from another guest')
})

test('voided tickets drop out of the admissible count', () => {
  const tickets: Ticket[] = [
    {
      id: 't1',
      serial: 'T-1',
      orderId: 'id-A',
      eventId: 'e1',
      categoryId: 'regular',
      categoryName: 'Regular',
      admits: 1,
      admitted: 0,
      status: 'valid',
      issuedAt: NOW,
      qrPayload: 'x',
    },
    {
      id: 't2',
      serial: 'T-2',
      orderId: 'id-A',
      eventId: 'e1',
      categoryId: 'regular',
      categoryName: 'Regular',
      admits: 1,
      admitted: 0,
      status: 'void',
      issuedAt: NOW,
      qrPayload: 'x',
    },
  ]
  const report = salesReport(EVENT, [order('A', 'fulfilled', [{ ...REGULAR, quantity: 2 }])], tickets, [])
  const regular = report.rows.find((r) => r.categoryId === 'regular')!
  assert.equal(regular.admissible, 1)
})

test('an empty event reports zeroes rather than failing', () => {
  const report = salesReport(EVENT, [], [], [])
  assert.equal(report.totals.sold, 0)
  assert.equal(report.totals.revenue.minor, 0)
  assert.equal(report.totals.revenue.currency, 'NGN')
})

test('a lapsed hold is flagged, because the prototype has no sweeper', () => {
  const orders = [
    order('A', 'pending_payment', [{ ...REGULAR, quantity: 1 }], 'paystack', '2026-12-19T17:00:00.000Z'),
    order('B', 'pending_payment', [{ ...REGULAR, quantity: 1 }], 'paystack', '2026-12-19T19:00:00.000Z'),
  ]
  const entries = outstandingPayments(orders, NOW)
  assert.equal(entries.length, 2)
  assert.equal(entries.find((e) => e.reference === 'A')!.lapsed, true)
  assert.equal(entries.find((e) => e.reference === 'B')!.lapsed, false)
})

test('paid orders are not listed as outstanding', () => {
  const entries = outstandingPayments([order('A', 'fulfilled', [{ ...REGULAR, quantity: 1 }])], NOW)
  assert.deepEqual(entries, [])
})

test('the admissions report separates tickets used from guests admitted', () => {
  // They are different numbers: one table ticket can admit six guests.
  const tickets: Ticket[] = [
    {
      id: 't1',
      serial: 'T-1',
      orderId: 'o',
      eventId: 'e1',
      categoryId: 'table-6',
      categoryName: 'Table for 6',
      admits: 6,
      admitted: 4,
      status: 'valid',
      issuedAt: NOW,
      qrPayload: 'x',
    },
    {
      id: 't2',
      serial: 'T-2',
      orderId: 'o',
      eventId: 'e1',
      categoryId: 'regular',
      categoryName: 'Regular',
      admits: 1,
      admitted: 0,
      status: 'valid',
      issuedAt: NOW,
      qrPayload: 'x',
    },
  ]
  const admissions: AdmissionRecord[] = [
    {
      id: 'a1',
      ticketId: 't1',
      eventId: 'e1',
      count: 4,
      admittedAt: NOW,
      gateId: 'west',
      operator: 'entrance',
      staffAccountId: null,
      offline: false,
    },
  ]
  const report = admissionsReport(tickets, admissions)
  assert.equal(report.totalAdmitted, 4)
  assert.equal(report.admissible, 7)
  assert.equal(report.ticketsIssued, 2)
  assert.equal(report.ticketsUsed, 1)
  assert.equal(report.ticketsUnused, 1)
  assert.equal(report.offlineAdmissions, 0)
  assert.deepEqual(report.byGate, [{ gateId: 'west', admitted: 4 }])
})

test('offline admissions are counted separately for reconciliation', () => {
  const tickets: Ticket[] = [
    {
      id: 't1',
      serial: 'T-1',
      orderId: 'o',
      eventId: 'e1',
      categoryId: 'regular',
      categoryName: 'Regular',
      admits: 1,
      admitted: 1,
      status: 'fully_admitted',
      issuedAt: NOW,
      qrPayload: 'x',
    },
  ]
  const report = admissionsReport(tickets, [
    {
      id: 'a1',
      ticketId: 't1',
      eventId: 'e1',
      count: 1,
      admittedAt: NOW,
      gateId: 'west',
      operator: 'entrance',
      staffAccountId: null,
      offline: true,
    },
  ])
  assert.equal(report.offlineAdmissions, 1)
})

test('reconciliation separates verified money from declared money', () => {
  const orders = [
    order('A', 'fulfilled', [{ ...REGULAR, quantity: 1 }]),
    order('B', 'awaiting_verification', [{ ...REGULAR, quantity: 2 }], 'bank-transfer'),
  ]
  const tickets = new Map<string, Ticket[]>([
    [
      'id-A',
      [
        {
          id: 't1',
          serial: 'T-1',
          orderId: 'id-A',
          eventId: 'e1',
          categoryId: 'regular',
          categoryName: 'Regular',
          admits: 1,
          admitted: 0,
          status: 'valid',
          issuedAt: NOW,
          qrPayload: 'x',
        },
      ],
    ],
  ])
  const report = reconciliation(orders, tickets)
  assert.equal(report.verifiedRevenue.minor, 10_000)
  assert.equal(report.declaredNotVerified.minor, 20_000)
  assert.deepEqual(report.paidWithoutTickets, [])
  assert.deepEqual(report.ticketsWithoutPayment, [])
  assert.deepEqual(report.totalsMismatched, [])
})

test('a paid order with no tickets is reported so fulfilment can be retried', () => {
  const report = reconciliation([order('A', 'paid', [{ ...REGULAR, quantity: 1 }])], new Map())
  assert.deepEqual(report.paidWithoutTickets, ['A'])
})

test('tickets against an unpaid order are reported — this should never happen', () => {
  const unpaid = order('A', 'pending_payment', [{ ...REGULAR, quantity: 1 }])
  const tickets = new Map<string, Ticket[]>([
    [
      'id-A',
      [
        {
          id: 't1',
          serial: 'T-1',
          orderId: 'id-A',
          eventId: 'e1',
          categoryId: 'regular',
          categoryName: 'Regular',
          admits: 1,
          admitted: 0,
          status: 'valid',
          issuedAt: NOW,
          qrPayload: 'x',
        },
      ],
    ],
  ])
  const report = reconciliation([unpaid], tickets)
  assert.deepEqual(report.ticketsWithoutPayment, ['A'])
})

test('an order whose total disagrees with its lines is reported', () => {
  // Computed even though it should be impossible: a report that only shows what
  // is expected cannot tell you when something unexpected has happened.
  const tampered = { ...order('A', 'paid', [{ ...REGULAR, quantity: 2 }]), total: money(1) }
  const report = reconciliation([tampered], new Map())
  assert.deepEqual(report.totalsMismatched, ['A'])
})

test('a refunded order with voided tickets is not flagged as tickets-without-payment', () => {
  const refunded = order('A', 'refunded', [{ ...REGULAR, quantity: 1 }])
  const tickets = new Map<string, Ticket[]>([
    [
      'id-A',
      [
        {
          id: 't1',
          serial: 'T-1',
          orderId: 'id-A',
          eventId: 'e1',
          categoryId: 'regular',
          categoryName: 'Regular',
          admits: 1,
          admitted: 0,
          status: 'void',
          issuedAt: NOW,
          qrPayload: 'x',
        },
      ],
    ],
  ])
  const report = reconciliation([refunded], tickets)
  assert.deepEqual(report.ticketsWithoutPayment, [])
})
