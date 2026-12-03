// Reports.
//
// Pure functions over records the caller has already fetched, so each one can
// be tested against a fixed set of orders rather than against a database.
//
// One rule runs through all of them: MONEY IS ONLY COUNTED ONCE IT IS VERIFIED.
// `revenue` means orders the server marked paid. A declared bank transfer is
// NOT revenue — it is outstanding, and it stays outstanding until Accounts has
// seen it on the statement. A report that mixed the two would show NJS money it
// does not have, which is the single most damaging thing a ticketing report can
// do.

import {
  ZERO_NGN,
  addMoney,
  type AdmissionRecord,
  type Money,
  type Order,
  type OrderStatus,
  type Ticket,
  type TicketedEvent,
} from './types.ts'
import type { ReportRow } from './store.ts'

/** Orders whose money has arrived and been verified. */
const SETTLED: readonly OrderStatus[] = ['paid', 'fulfilled']

/** Orders holding capacity but not yet paid for. */
const OUTSTANDING: readonly OrderStatus[] = ['pending_payment', 'awaiting_verification']

function isIn(statuses: readonly OrderStatus[], status: OrderStatus): boolean {
  return statuses.indexOf(status) !== -1
}

export interface SalesReport {
  eventId: string
  rows: ReportRow[]
  totals: {
    allocated: number
    sold: number
    pending: number
    revenue: Money
    outstanding: Money
    capacity: number | null
    available: number | null
    admitted: number
    admissible: number
  }
  /** True where any category has no approved capacity, so totals are incomplete. */
  capacityIncomplete: boolean
}

export function salesReport(
  event: TicketedEvent,
  orders: Order[],
  tickets: Ticket[],
  admissions: AdmissionRecord[],
): SalesReport {
  const admittedByTicket = new Map<string, number>()
  for (const admission of admissions) {
    admittedByTicket.set(
      admission.ticketId,
      (admittedByTicket.get(admission.ticketId) ?? 0) + admission.count,
    )
  }

  const rows: ReportRow[] = event.categories
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .map((category) => {
      let allocated = 0
      let sold = 0
      let pending = 0
      let revenue: Money = ZERO_NGN
      let outstanding: Money = ZERO_NGN

      for (const order of orders) {
        for (const line of order.lines) {
          if (line.categoryId !== category.id) continue
          if (isIn(SETTLED, order.status)) {
            allocated += line.quantity
            sold += line.quantity
            revenue = addMoney(revenue, line.lineTotal)
          } else if (isIn(OUTSTANDING, order.status)) {
            allocated += line.quantity
            pending += line.quantity
            outstanding = addMoney(outstanding, line.lineTotal)
          }
        }
      }

      const categoryTickets = tickets.filter((t) => t.categoryId === category.id && t.status !== 'void')
      const admissible = categoryTickets.reduce((sum, t) => sum + t.admits, 0)
      const admitted = categoryTickets.reduce(
        (sum, t) => sum + (admittedByTicket.get(t.id) ?? 0),
        0,
      )

      return {
        categoryId: category.id,
        categoryName: category.name,
        allocated,
        sold,
        pending,
        revenue,
        outstanding,
        capacity: category.capacity,
        // Null, not a guess: an unknown capacity has an unknown remainder, and
        // showing 0 or a large number would both be inventions.
        available: category.capacity === null ? null : category.capacity - allocated,
        admitted,
        admissible,
      }
    })

  const capacityIncomplete = rows.some((row) => row.capacity === null)

  return {
    eventId: event.id,
    rows,
    totals: {
      allocated: sum(rows, (r) => r.allocated),
      sold: sum(rows, (r) => r.sold),
      pending: sum(rows, (r) => r.pending),
      revenue: rows.reduce((acc, r) => addMoney(acc, r.revenue), ZERO_NGN),
      outstanding: rows.reduce((acc, r) => addMoney(acc, r.outstanding), ZERO_NGN),
      capacity: capacityIncomplete ? null : sum(rows, (r) => r.capacity ?? 0),
      available: capacityIncomplete ? null : sum(rows, (r) => r.available ?? 0),
      admitted: sum(rows, (r) => r.admitted),
      admissible: sum(rows, (r) => r.admissible),
    },
    capacityIncomplete,
  }
}

function sum<T>(items: T[], read: (item: T) => number): number {
  return items.reduce((total, item) => total + read(item), 0)
}

// ---------------------------------------------------------------------------
// Outstanding payments
// ---------------------------------------------------------------------------

export interface OutstandingEntry {
  reference: string
  guestName: string
  guestEmail: string
  method: Order['method']
  amount: Money
  status: OrderStatus
  createdAt: string
  holdExpiresAt: string | null
  /** True where the hold has already lapsed, so the capacity should have returned. */
  lapsed: boolean
}

/**
 * Orders awaiting money, for Finance to chase.
 *
 * `lapsed` is computed rather than trusted: this prototype expires holds on the
 * order path rather than from a scheduler, so an order can be sitting past its
 * expiry with a stale status until somebody next tries to buy. Showing that
 * plainly is better than a report that quietly disagrees with the database.
 */
export function outstandingPayments(orders: Order[], now: string): OutstandingEntry[] {
  return orders
    .filter((order) => isIn(OUTSTANDING, order.status))
    .map((order) => ({
      reference: order.reference,
      guestName: order.guest.fullName,
      guestEmail: order.guest.email,
      method: order.method,
      amount: order.total,
      status: order.status,
      createdAt: order.createdAt,
      holdExpiresAt: order.holdExpiresAt,
      lapsed: order.holdExpiresAt !== null && order.holdExpiresAt <= now,
    }))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
}

// ---------------------------------------------------------------------------
// Admissions
// ---------------------------------------------------------------------------

export interface AdmissionsReport {
  totalAdmitted: number
  admissible: number
  /** Tickets issued and not voided. */
  ticketsIssued: number
  /** Tickets with at least one admission. */
  ticketsUsed: number
  /** Tickets with no admission yet. */
  ticketsUnused: number
  /** Admissions taken while the gate was offline, which reconciliation must check. */
  offlineAdmissions: number
  byGate: { gateId: string; admitted: number }[]
}

export function admissionsReport(tickets: Ticket[], admissions: AdmissionRecord[]): AdmissionsReport {
  const live = tickets.filter((t) => t.status !== 'void')
  const byTicket = new Map<string, number>()
  const byGate = new Map<string, number>()
  let offline = 0

  for (const admission of admissions) {
    byTicket.set(admission.ticketId, (byTicket.get(admission.ticketId) ?? 0) + admission.count)
    byGate.set(admission.gateId, (byGate.get(admission.gateId) ?? 0) + admission.count)
    if (admission.offline) offline += admission.count
  }

  const used = live.filter((t) => (byTicket.get(t.id) ?? 0) > 0).length
  const gates: { gateId: string; admitted: number }[] = []
  byGate.forEach((admitted, gateId) => gates.push({ gateId, admitted }))
  gates.sort((a, b) => b.admitted - a.admitted)

  return {
    totalAdmitted: admissions.reduce((sum, a) => sum + a.count, 0),
    admissible: live.reduce((sum, t) => sum + t.admits, 0),
    ticketsIssued: live.length,
    ticketsUsed: used,
    ticketsUnused: live.length - used,
    offlineAdmissions: offline,
    byGate: gates,
  }
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export interface ReconciliationReport {
  /** Money the server verified. */
  verifiedRevenue: Money
  /** Money guests say they sent but Accounts has not confirmed. */
  declaredNotVerified: Money
  /** Orders paid but with no tickets issued — a delivery failure to chase. */
  paidWithoutTickets: string[]
  /** Tickets issued against an order that is not paid. Should always be empty. */
  ticketsWithoutPayment: string[]
  /** Orders whose stored total does not equal the sum of their lines. */
  totalsMismatched: string[]
}

/**
 * The checks worth running before anyone signs off an event.
 *
 * `ticketsWithoutPayment` and `totalsMismatched` should both always be empty.
 * They are computed anyway, because a report that only shows what is expected
 * cannot tell you when something unexpected has happened. If either is ever
 * non-empty, something upstream is broken and no one should be reconciling
 * until it is understood.
 */
export function reconciliation(
  orders: Order[],
  ticketsByOrder: Map<string, Ticket[]>,
): ReconciliationReport {
  let verified: Money = ZERO_NGN
  let declared: Money = ZERO_NGN
  const paidWithoutTickets: string[] = []
  const ticketsWithoutPayment: string[] = []
  const totalsMismatched: string[] = []

  for (const order of orders) {
    const lineSum = order.lines.reduce((acc, line) => addMoney(acc, line.lineTotal), ZERO_NGN)
    if (lineSum.minor !== order.total.minor) totalsMismatched.push(order.reference)

    const tickets = ticketsByOrder.get(order.id) ?? []

    if (isIn(SETTLED, order.status)) {
      verified = addMoney(verified, order.total)
      if (tickets.length === 0) paidWithoutTickets.push(order.reference)
    } else if (order.status === 'awaiting_verification') {
      declared = addMoney(declared, order.total)
    }

    if (tickets.length > 0 && !isIn(SETTLED, order.status) && order.status !== 'refunded') {
      ticketsWithoutPayment.push(order.reference)
    }
  }

  return {
    verifiedRevenue: verified,
    declaredNotVerified: declared,
    paidWithoutTickets,
    ticketsWithoutPayment,
    totalsMismatched,
  }
}
