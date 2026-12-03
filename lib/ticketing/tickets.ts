// Ticket issuance.
//
// =========================================================================
// WHEN A TICKET MAY BE ISSUED
// =========================================================================
//
// Only from an order the SERVER has already recorded as paid. `issueTickets`
// takes an Order and refuses any status other than 'paid', so there is no path
// from a guest's assertion, a callback URL, a screenshot or a declared transfer
// to a ticket. Verifying the payment is the order service's job; this module's
// job is to refuse to act before that has happened.
//
// =========================================================================
// HOW MANY TICKETS
// =========================================================================
//
// One ticket per UNIT ordered, not per admission. Three Regular tickets are
// three tickets admitting one each. One Table for 6 is ONE ticket admitting
// six, because the table is the thing sold and the party should not need to
// distribute six separate codes among themselves to sit at it. The gate counts
// admissions against `admits`, so a table party may arrive together or in
// twos — which is the realistic case and the reason this is modelled as a
// counter rather than a boolean.

import { newId, ticketPayload, ticketSerial, type SignedTicketFields } from './identity.ts'
import { fail, ok, type Order, type Result, type Ticket } from './types.ts'

export interface IssueOptions {
  /** Injected for tests, so a fixed key gives deterministic payloads. */
  signingKey?: string
  /** Injected for tests. */
  now?: string
  /** Injected for tests, so serials are predictable. */
  newSerial?: () => string
}

/**
 * Builds the tickets for a paid order.
 *
 * Pure: it writes nothing. The caller stores the result, and the store is
 * idempotent on the order, so a retried fulfilment cannot produce a second set.
 * Keeping issuance pure is what makes that retry safe to attempt at all.
 */
export function issueTickets(order: Order, options: IssueOptions = {}): Result<Ticket[]> {
  if (order.status !== 'paid') {
    return fail(
      'PAYMENT_NOT_VERIFIED',
      'Tickets are issued once payment has been confirmed.',
    )
  }

  const issuedAt = options.now ?? new Date().toISOString()
  const makeSerial = options.newSerial ?? ticketSerial
  const tickets: Ticket[] = []

  for (const line of order.lines) {
    for (let i = 0; i < line.quantity; i++) {
      const serial = makeSerial()
      const fields: SignedTicketFields = {
        serial,
        eventId: order.eventId,
        categoryId: line.categoryId,
        // From the ORDER LINE's snapshot, not from the live catalogue. A later
        // change to how many a table admits must not silently change what an
        // already-sold ticket admits.
        admits: line.admitsPerUnit,
      }
      tickets.push({
        id: newId(),
        serial,
        orderId: order.id,
        eventId: order.eventId,
        categoryId: line.categoryId,
        categoryName: line.categoryName,
        admits: line.admitsPerUnit,
        admitted: 0,
        status: 'valid',
        issuedAt,
        qrPayload: ticketPayload(fields, options.signingKey),
      })
    }
  }

  if (tickets.length === 0) {
    return fail('ORDER_NOT_FOUND', 'That order has no tickets to issue.')
  }
  return ok(tickets)
}

/** Total admissions a set of tickets grants. For the confirmation page and reports. */
export function totalAdmissions(tickets: Ticket[]): number {
  return tickets.reduce((sum, ticket) => sum + ticket.admits, 0)
}
