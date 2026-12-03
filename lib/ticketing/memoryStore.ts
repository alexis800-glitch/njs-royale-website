// The in-memory store — a development and test fixture, not a deployable one.
//
// =========================================================================
// WHAT THIS IS SAFE FOR AND WHAT IT IS NOT
// =========================================================================
//
// Safe for: walking the journey locally, exercising the engine in tests,
// demonstrating the prototype on a preview deployment where one instance is
// serving one reviewer.
//
// NOT safe for selling a ticket. Two reasons, both structural:
//
//   1. It is per-instance. Vercel runs many serverless instances and each gets
//      its own module memory. Two guests on two instances both see the last VIP
//      ticket as available, and both buy it. No amount of care inside this file
//      fixes that; it needs one shared transactional store.
//
//   2. It is not durable. A cold start loses every order, every ticket and
//      every admission. An event where the gate forgets who has been admitted
//      is worse than no gate at all.
//
// Within a single instance it IS correctly serialised, and that is deliberate
// rather than accidental: every check-and-write below runs to completion with
// no `await` inside it. JavaScript is single-threaded per instance, so a
// synchronous critical section cannot interleave. Introducing an `await`
// between a capacity check and its allocation would reintroduce the race even
// here, which is why the methods are written synchronously and merely return
// resolved promises. A test holds this behaviour in place.

import {
  CAPACITY_HOLDING_STATUSES,
  ZERO_NGN,
  addMoney,
  fail,
  money,
  ok,
  type AdmissionRecord,
  type Money,
  type Order,
  type OrderStatus,
  type PaymentMethod,
  type Result,
  type Ticket,
} from './types.ts'
import { newId } from './identity.ts'
import type {
  AdmitInput,
  AllocationQuery,
  CreateOrderInput,
  PaymentEventRecord,
  TicketingStore,
  TransferDeclaration,
  VerifyTransferInput,
} from './store.ts'

interface State {
  orders: Map<string, Order>
  ordersByReference: Map<string, string>
  ordersBySubmission: Map<string, string>
  paymentEvents: PaymentEventRecord[]
  paymentRefs: Set<string>
  transfers: Map<string, TransferDeclaration>
  verifications: Map<string, VerifyTransferInput>
  ticketsByOrder: Map<string, Ticket[]>
  ticketsBySerial: Map<string, Ticket>
  admissions: AdmissionRecord[]
}

function emptyState(): State {
  return {
    orders: new Map(),
    ordersByReference: new Map(),
    ordersBySubmission: new Map(),
    paymentEvents: [],
    paymentRefs: new Set(),
    transfers: new Map(),
    verifications: new Map(),
    ticketsByOrder: new Map(),
    ticketsBySerial: new Map(),
    admissions: [],
  }
}

export interface MemoryStore extends TicketingStore {
  /** Tests only: discard everything. */
  reset(): void
  /** Tests only: read the whole state for assertions. */
  snapshot(): State
}

export function createMemoryStore(): MemoryStore {
  let state = emptyState()

  function holdsCapacity(status: OrderStatus): boolean {
    return CAPACITY_HOLDING_STATUSES.indexOf(status) !== -1
  }

  function allocatedSync(eventId: string, categoryId: string): number {
    let total = 0
    state.orders.forEach((order) => {
      if (order.eventId !== eventId) return
      if (!holdsCapacity(order.status)) return
      for (const line of order.lines) {
        if (line.categoryId === categoryId) total += line.quantity
      }
    })
    return total
  }

  function expireSync(now: string): number {
    let expired = 0
    state.orders.forEach((order, id) => {
      if (order.status !== 'pending_payment' && order.status !== 'awaiting_verification') return
      if (!order.holdExpiresAt) return
      if (order.holdExpiresAt > now) return
      state.orders.set(id, { ...order, status: 'expired', holdExpiresAt: null })
      expired += 1
    })
    return expired
  }

  return {
    reset() {
      state = emptyState()
    },

    snapshot() {
      return state
    },

    // ── Orders ──────────────────────────────────────────────────────────────

    async createOrder(
      input: CreateOrderInput,
      capacityByCategory: Record<string, number>,
    ): Promise<Result<{ order: Order; duplicate: boolean }>> {
      const { order } = input

      // Idempotency first: a retried submission is the same order, and must not
      // be treated as a second claim on capacity.
      const seen = state.ordersBySubmission.get(order.submissionId)
      if (seen) {
        const existing = state.orders.get(seen)
        if (existing) return ok({ order: existing, duplicate: true })
      }

      // Return lapsed holds before judging capacity, so an event does not read
      // as sold out because of orders nobody is going to pay for.
      expireSync(order.createdAt)

      // ── Critical section: no await from here to the write below. ──────────
      for (const line of order.lines) {
        const capacity = capacityByCategory[line.categoryId]
        if (capacity === undefined) {
          return fail('CAPACITY_NOT_SET', 'Ticket availability for this event has not been confirmed yet.')
        }
        const already = allocatedSync(order.eventId, line.categoryId)
        if (already + line.quantity > capacity) {
          const remaining = Math.max(0, capacity - already)
          if (remaining === 0) {
            return fail('SOLD_OUT', `${line.categoryName} is no longer available.`)
          }
          return fail(
            'INSUFFICIENT_CAPACITY',
            `Only ${remaining} of ${line.categoryName} ${remaining === 1 ? 'remains' : 'remain'}.`,
          )
        }
      }

      state.orders.set(order.id, order)
      state.ordersByReference.set(order.reference, order.id)
      state.ordersBySubmission.set(order.submissionId, order.id)
      // ── End critical section. ────────────────────────────────────────────

      return ok({ order, duplicate: false })
    },

    async getOrderById(id: string): Promise<Order | null> {
      return state.orders.get(id) ?? null
    },

    async getOrderByReference(reference: string): Promise<Order | null> {
      const id = state.ordersByReference.get(reference.trim().toUpperCase())
      if (!id) return null
      return state.orders.get(id) ?? null
    },

    async transitionOrder(
      orderId: string,
      expectedFrom: readonly OrderStatus[],
      to: OrderStatus,
      patch?: { paidAt?: string; method?: PaymentMethod; holdExpiresAt?: string | null },
    ): Promise<Order | null> {
      // Compare-and-set, synchronously. Two concurrent webhooks both read the
      // order as pending_payment only if something awaits between the read and
      // the write; nothing does.
      const current = state.orders.get(orderId)
      if (!current) return null
      if (expectedFrom.indexOf(current.status) === -1) return null

      const next: Order = {
        ...current,
        status: to,
        paidAt: patch?.paidAt ?? current.paidAt,
        method: patch?.method ?? current.method,
        holdExpiresAt: patch?.holdExpiresAt !== undefined ? patch.holdExpiresAt : current.holdExpiresAt,
      }
      state.orders.set(orderId, next)
      return next
    },

    async expireLapsedHolds(now: string): Promise<number> {
      return expireSync(now)
    },

    async allocatedUnits(query: AllocationQuery): Promise<number> {
      return allocatedSync(query.eventId, query.categoryId)
    },

    // ── Payments ────────────────────────────────────────────────────────────

    async recordPaymentEvent(event: PaymentEventRecord): Promise<{ duplicate: boolean }> {
      const key = `${event.provider}:${event.providerRef}`
      if (state.paymentRefs.has(key)) return { duplicate: true }
      state.paymentRefs.add(key)
      state.paymentEvents.push(event)
      return { duplicate: false }
    },

    async paymentEventsFor(orderId: string): Promise<PaymentEventRecord[]> {
      return state.paymentEvents.filter((e) => e.orderId === orderId)
    },

    async declareTransfer(declaration: TransferDeclaration): Promise<void> {
      state.transfers.set(declaration.orderId, declaration)
    },

    async transferDeclarationFor(orderId: string): Promise<TransferDeclaration | null> {
      return state.transfers.get(orderId) ?? null
    },

    async verifyTransfer(input: VerifyTransferInput): Promise<void> {
      state.verifications.set(input.orderId, input)
    },

    // ── Tickets ─────────────────────────────────────────────────────────────

    async saveTickets(
      orderId: string,
      tickets: Ticket[],
    ): Promise<{ duplicate: boolean; tickets: Ticket[] }> {
      const existing = state.ticketsByOrder.get(orderId)
      if (existing && existing.length > 0) return { duplicate: true, tickets: existing }
      state.ticketsByOrder.set(orderId, tickets)
      for (const ticket of tickets) state.ticketsBySerial.set(ticket.serial, ticket)
      return { duplicate: false, tickets }
    },

    async ticketsForOrder(orderId: string): Promise<Ticket[]> {
      return state.ticketsByOrder.get(orderId) ?? []
    },

    async getTicketBySerial(serial: string): Promise<Ticket | null> {
      return state.ticketsBySerial.get(serial.trim().toUpperCase()) ?? null
    },

    async voidTicketsForOrder(orderId: string): Promise<number> {
      const tickets = state.ticketsByOrder.get(orderId)
      if (!tickets) return 0
      const voided = tickets.map((t): Ticket => ({ ...t, status: 'void' }))
      state.ticketsByOrder.set(orderId, voided)
      for (const ticket of voided) state.ticketsBySerial.set(ticket.serial, ticket)
      return voided.length
    },

    // ── Admissions ──────────────────────────────────────────────────────────

    async admit(input: AdmitInput): Promise<Result<{ ticket: Ticket; admission: AdmissionRecord }>> {
      // ── Critical section: no await. ──────────────────────────────────────
      let found: Ticket | undefined
      state.ticketsBySerial.forEach((ticket) => {
        if (ticket.id === input.ticketId) found = ticket
      })
      if (!found) return fail('TICKET_NOT_FOUND', 'That ticket could not be found.')

      if (found.status === 'void') {
        return fail('TICKET_VOID', 'That ticket has been withdrawn and does not admit.')
      }
      if (input.count <= 0) {
        return fail('INVALID_QUANTITY', 'Admit at least one guest.')
      }
      if (found.admitted + input.count > found.admits) {
        const remaining = found.admits - found.admitted
        if (remaining <= 0) {
          return fail(
            found.admits === 1 ? 'TICKET_ALREADY_REDEEMED' : 'TICKET_FULLY_ADMITTED',
            found.admits === 1
              ? 'That ticket has already been used.'
              : 'Every admission on that ticket has been used.',
          )
        }
        return fail(
          'TICKET_FULLY_ADMITTED',
          `Only ${remaining} of that ticket's ${found.admits} admissions ${remaining === 1 ? 'remains' : 'remain'}.`,
        )
      }

      const updated: Ticket = {
        ...found,
        admitted: found.admitted + input.count,
        status: found.admitted + input.count >= found.admits ? 'fully_admitted' : 'valid',
      }
      state.ticketsBySerial.set(updated.serial, updated)
      const bucket = state.ticketsByOrder.get(updated.orderId)
      if (bucket) {
        state.ticketsByOrder.set(
          updated.orderId,
          bucket.map((t) => (t.id === updated.id ? updated : t)),
        )
      }

      const admission: AdmissionRecord = {
        id: newId(),
        ticketId: updated.id,
        eventId: updated.eventId,
        count: input.count,
        admittedAt: input.admittedAt,
        gateId: input.gateId,
        operator: input.operator,
        staffAccountId: input.staffAccountId ?? null,
        offline: input.offline,
      }
      state.admissions.push(admission)
      // ── End critical section. ───────────────────────────────────────────

      return ok({ ticket: updated, admission })
    },

    async admissionsForTicket(ticketId: string): Promise<AdmissionRecord[]> {
      return state.admissions.filter((a) => a.ticketId === ticketId)
    },

    async admissionsForEvent(eventId: string): Promise<AdmissionRecord[]> {
      return state.admissions.filter((a) => a.eventId === eventId)
    },

    // ── Reports ─────────────────────────────────────────────────────────────

    async ordersForEvent(eventId: string): Promise<Order[]> {
      const out: Order[] = []
      state.orders.forEach((order) => {
        if (order.eventId === eventId) out.push(order)
      })
      return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    },
  }
}

/** Sum of money values, for report rows. Empty sums to zero naira. */
export function sumMoney(values: Money[]): Money {
  if (values.length === 0) return ZERO_NGN
  return values.reduce((a, b) => addMoney(a, b), money(0, values[0]!.currency))
}
