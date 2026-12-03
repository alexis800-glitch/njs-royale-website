// Order orchestration: the payment-to-ticket journey.
//
// =========================================================================
// THE ORDER OF OPERATIONS, AND WHY IT IS THIS ORDER
// =========================================================================
//
// 1. Validate the request.
// 2. Read prices and capacities from the SERVER's catalogue. A browser may say
//    which categories and how many; it may never say what they cost.
// 3. Create the order and allocate capacity in ONE store operation, so two
//    guests cannot both take the last ticket.
// 4. Start a payment session for the amount the SERVER computed.
// 5. On a provider outcome — fetched from the provider, or from a signed
//    webhook, never from a browser — mark the order paid, but only from an
//    expected prior status, so a repeated webhook cannot pay it twice.
// 6. Issue tickets, idempotently on the order.
//
// Steps 5 and 6 are separate, and the order is deliberate: a guest whose
// payment succeeded but whose tickets failed to generate is in state 'paid',
// not 'failed'. They have paid. Fulfilment can be retried; a lie about their
// payment cannot be taken back.
//
// =========================================================================
// WHAT A CLIENT CANNOT DO
// =========================================================================
//
// There is no parameter anywhere in this module through which a browser can
// supply an amount, a payment status, a ticket, or another guest's reference as
// something to act on. The amount is derived in step 2 and re-read from the
// stored order in step 5; the status comes from the provider.

import {
  ORDER_HOLD_MINUTES,
  TICKETING_ENABLED,
  TRANSFER_HOLD_HOURS,
} from './config.ts'
import { capacityFor, findCategory, findEvent, priceFor } from './catalogue.ts'
import { newId, orderReference } from './identity.ts'
import { issueTickets } from './tickets.ts'
import { validateOrderRequest, type FieldErrors, type OrderRequestFields } from './validate.ts'
import {
  ZERO_NGN,
  addMoney,
  fail,
  multiplyMoney,
  ok,
  type Money,
  type Order,
  type OrderLine,
  type PaymentMethod,
  type Result,
  type Ticket,
  type TicketedEvent,
} from './types.ts'
import type { PaymentEventRecord, TicketingStore } from './store.ts'
import type { PaymentProvider, PaymentVerification } from './payment.ts'

/**
 * Where the server reads events, prices and capacities from.
 *
 * Defaults to the approved catalogue. It exists so that the synthetic UAT
 * suite can exercise the engine against fictional prices and capacities
 * without those figures being written into catalogue.ts, where they would
 * become indistinguishable from an approved price and would have to be found
 * and removed again later. The figures themselves live in
 * tests/fixtures/syntheticEvent.ts and are deliberately not repeated here —
 * a test asserts they appear nowhere outside tests/, and it caught this very
 * comment quoting one.
 *
 * WHY THIS IS NOT A WAY ROUND THE PRICING SAFEGUARDS
 *
 *   - The default is the approved catalogue. A caller that supplies nothing
 *     gets prices and capacities NJS has approved, which today are null.
 *   - priceFor() and capacityFor() still refuse a null, so an injected
 *     catalogue cannot sell against an unknown price any more than the real
 *     one can.
 *   - No route, page or component passes it. Only tests do, and a test in
 *     tests/ticketing-uat.test.ts asserts that, by searching the application
 *     source for the field. If a route ever starts supplying its own
 *     catalogue, that test fails.
 *   - It changes which numbers the engine reads, never whether an amount may
 *     be shown to a guest. That remains PRICES_APPROVED in config.ts.
 */
export interface EventSource {
  findEvent(idOrSlug: string): Result<TicketedEvent>
}

/** The approved catalogue, as an EventSource. The default for every caller. */
export const APPROVED_CATALOGUE: EventSource = { findEvent }

export interface ServiceDeps {
  store: TicketingStore
  payments: PaymentProvider
  /** Defaults to the approved catalogue. See EventSource above. */
  catalogue?: EventSource
  /** Injected so tests can fix the clock and so a server render and a request agree. */
  now: () => Date
  /** Operational logging only: never a name, an email, a reference or a secret. */
  log?: (entry: Record<string, unknown>) => void
  /** Injected for tests. */
  signingKey?: string
}

export interface CreateOrderRequest {
  eventSlug: string
  fields: OrderRequestFields
  method: PaymentMethod
  /** One per form instance, so a double-click is one order. */
  submissionId: string
  /** Where the provider should return the guest. Built by the route from its own origin. */
  callbackUrl: string
}

export interface CreatedOrder {
  order: Order
  /** Present for a card payment; null for a bank transfer. */
  checkoutUrl: string | null
  duplicate: boolean
}

export type OrderFailure = { errors?: FieldErrors }

// ---------------------------------------------------------------------------
// Creating an order
// ---------------------------------------------------------------------------

export async function createOrder(
  request: CreateOrderRequest,
  deps: ServiceDeps,
): Promise<Result<CreatedOrder> & OrderFailure> {
  const log = deps.log ?? (() => {})

  if (!TICKETING_ENABLED) {
    return fail('TICKETING_DISABLED', 'Ticket sales are not open yet.')
  }

  const found = (deps.catalogue ?? APPROVED_CATALOGUE).findEvent(request.eventSlug)
  if (!found.ok) return found
  const event = found.value

  if (event.salesStatus !== 'on-sale') {
    return fail(
      'ORDER_NOT_PAYABLE',
      event.salesStatus === 'sold-out'
        ? 'This event is sold out.'
        : 'Tickets for this event are not on sale yet.',
    )
  }

  const validation = validateOrderRequest(request.fields, event.categories)
  if (!validation.ok) {
    log({ event: 'ticketing_order_rejected', reason: 'validation' })
    return {
      ok: false,
      error: {
        code: 'INVALID_GUEST_DETAILS',
        message: validation.message ?? 'Please check the details above.',
      },
      errors: validation.errors,
    }
  }

  // ── Prices and capacities come from here, never from the request ──────────
  const lines: OrderLine[] = []
  const capacityByCategory: Record<string, number> = {}
  let total: Money = ZERO_NGN

  for (const wanted of validation.value.quantities) {
    const category = findCategory(event, wanted.categoryId)
    if (!category.ok) return category

    const price = priceFor(category.value)
    if (!price.ok) return price

    const capacity = capacityFor(category.value)
    if (!capacity.ok) return capacity
    capacityByCategory[category.value.id] = capacity.value

    const lineTotal = multiplyMoney(price.value, wanted.quantity)
    lines.push({
      categoryId: category.value.id,
      categoryName: category.value.name,
      quantity: wanted.quantity,
      admitsPerUnit: category.value.admits,
      unitPrice: price.value,
      lineTotal,
    })
    total = addMoney(total, lineTotal)
  }

  const now = deps.now()
  const holdMinutes =
    request.method === 'bank-transfer' ? TRANSFER_HOLD_HOURS * 60 : ORDER_HOLD_MINUTES

  const order: Order = {
    id: newId(),
    reference: orderReference(eventPrefix(event)),
    eventId: event.id,
    status: request.method === 'bank-transfer' ? 'awaiting_verification' : 'pending_payment',
    lines,
    guest: validation.value.guest,
    total,
    // Taxes, service charges and processing fees are unconfirmed, so what is
    // shown is a ticket subtotal rather than a final payable amount.
    totalIsFinal: false,
    method: request.method,
    createdAt: now.toISOString(),
    holdExpiresAt: new Date(now.getTime() + holdMinutes * 60_000).toISOString(),
    paidAt: null,
    submissionId: request.submissionId,
  }

  const created = await deps.store.createOrder({ order }, capacityByCategory)
  if (!created.ok) {
    log({ event: 'ticketing_order_rejected', reason: created.error.code })
    return created
  }

  if (created.value.duplicate) {
    // The same submission already created this order. Do not start a second
    // payment session for it.
    log({ event: 'ticketing_order_duplicate' })
    return ok({ order: created.value.order, checkoutUrl: null, duplicate: true })
  }

  log({
    event: 'ticketing_order_created',
    method: request.method,
    units: lines.reduce((sum, l) => sum + l.quantity, 0),
  })

  // ── Bank transfer: nothing to charge now ─────────────────────────────────
  if (request.method === 'bank-transfer') {
    await deps.store.declareTransfer({
      orderId: order.id,
      declaredAmount: total,
      declaredReference: null,
      declaredAt: now.toISOString(),
    })
    return ok({ order: created.value.order, checkoutUrl: null, duplicate: false })
  }

  // ── Card: open a session for the amount WE computed ──────────────────────
  const session = await deps.payments.createSession({
    orderReference: order.reference,
    amount: total,
    callbackUrl: request.callbackUrl,
    guestEmail: order.guest.email,
    description: `${event.name} — ${lines.map((l) => `${l.quantity} x ${l.categoryName}`).join(', ')}`,
  })
  if (!session.ok) {
    // The order exists and holds capacity; it will lapse on its own if the
    // guest gives up. Deliberately not cancelled here: a provider hiccup is
    // usually transient and the guest may well retry within the hold.
    log({ event: 'ticketing_session_failed', reason: session.error.code })
    return session
  }

  await deps.store.recordPaymentEvent({
    id: newId(),
    orderId: order.id,
    // Prefixed, so initialising a session does not occupy the key that the
    // provider's own success event will need.
    providerRef: `init:${session.value.providerRef}`,
    transactionRef: session.value.providerRef,
    provider: session.value.provider,
    kind: 'initialised',
    amount: total,
    recordedAt: now.toISOString(),
    detail: null,
  })

  return ok({
    order: created.value.order,
    checkoutUrl: session.value.checkoutUrl,
    duplicate: false,
  })
}

/** 'D19' for the opening. A short, sortable event tag inside a reference. */
function eventPrefix(event: TicketedEvent): string {
  const [, month, day] = event.dateIso.split('-')
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
  const index = Number(month) - 1
  const letter = MONTHS[index]?.charAt(0) ?? 'X'
  return `${letter}${Number(day)}`
}

// ---------------------------------------------------------------------------
// Settling a card payment
// ---------------------------------------------------------------------------

export interface SettleResult {
  order: Order
  tickets: Ticket[]
  /** True where this outcome had already been processed. */
  duplicate: boolean
}

/**
 * Applies a provider outcome to an order.
 *
 * The one entry point for "a payment happened", used by both the callback route
 * and the webhook route, so the two cannot drift. `verification` must have come
 * from the provider — either from provider.verify() or from a signature-checked
 * webhook. Nothing here re-checks where it came from, which is why both callers
 * are written to make that impossible to get wrong.
 */
export async function settlePayment(
  reference: string,
  verification: PaymentVerification,
  deps: ServiceDeps,
): Promise<Result<SettleResult>> {
  const log = deps.log ?? (() => {})
  const now = deps.now()

  const order = await deps.store.getOrderByReference(reference)
  if (!order) return fail('ORDER_NOT_FOUND', 'That order could not be found.')

  // Idempotency, before anything else. A provider that retries a webhook must
  // not be able to drive this twice.
  const recorded = await deps.store.recordPaymentEvent({
    id: newId(),
    orderId: order.id,
    // The provider's own event id, which is what makes a redelivered webhook
    // recognisable as the same event rather than a second payment.
    providerRef: verification.eventId,
    transactionRef: verification.providerRef,
    provider: deps.payments.id,
    kind: verification.status,
    amount: verification.amount,
    recordedAt: now.toISOString(),
    detail: verification.rawStatus,
  })

  if (verification.status !== 'succeeded') {
    log({ event: 'ticketing_payment_not_succeeded', status: verification.status })
    if (verification.status === 'failed' || verification.status === 'abandoned') {
      // Release the hold so the capacity returns to the event rather than
      // waiting out the full expiry on a payment we know will not arrive.
      await deps.store.transitionOrder(order.id, ['pending_payment'], 'expired', {
        holdExpiresAt: null,
      })
    }
    return fail('PAYMENT_NOT_VERIFIED', 'That payment was not completed.')
  }

  // ── The amount check ─────────────────────────────────────────────────────
  // Against the STORED order, not against anything in the request. A provider
  // reporting a different amount is a real event: a partial payment, a currency
  // mix-up, or a tampered session. None of them may issue a ticket.
  if (verification.amount === null || verification.amount.minor !== order.total.minor) {
    log({
      event: 'ticketing_payment_amount_mismatch',
      expectedMinor: order.total.minor,
      reportedMinor: verification.amount?.minor ?? null,
    })
    return fail(
      'PAYMENT_NOT_VERIFIED',
      'The amount paid does not match this order. Please contact us and quote your reference.',
    )
  }

  const paid = await deps.store.transitionOrder(
    order.id,
    ['pending_payment', 'awaiting_verification'],
    'paid',
    { paidAt: now.toISOString(), holdExpiresAt: null },
  )

  if (!paid) {
    // Somebody else got there. Either this is a repeat of an outcome already
    // applied — in which case the tickets exist and the guest should see
    // them — or the order is in a state from which payment cannot apply.
    const current = await deps.store.getOrderById(order.id)
    if (current && (current.status === 'paid' || current.status === 'fulfilled')) {
      const tickets = await deps.store.ticketsForOrder(current.id)
      return ok({ order: current, tickets, duplicate: true })
    }
    return fail('ORDER_NOT_PAYABLE', 'That order can no longer be paid for.')
  }

  log({ event: 'ticketing_payment_settled', duplicateEvent: recorded.duplicate })
  return fulfil(paid, deps)
}

// ---------------------------------------------------------------------------
// Verifying a bank transfer
// ---------------------------------------------------------------------------

export interface VerifyTransferRequest {
  reference: string
  /** The staff account verifying it. Recorded, because this is a human decision. */
  verifiedBy: string
  /**
   * The staff account id, where a named account verified it.
   *
   * Null under the preview's shared keys. Confirming a transfer moves money
   * into NJS's books on one person's word, so it is the action where knowing
   * WHICH person matters most — see docs/ticketing-staff-accounts.md.
   */
  staffAccountId?: string | null
  /** What Accounts found on the statement, in minor units. */
  confirmedAmountMinor: number
  /** The bank's own transaction reference, from the statement. */
  bankReference: string
}

/**
 * Confirms a transfer that Accounts has seen on the company statement.
 *
 * `confirmedAmountMinor` is what Accounts actually found, and it is checked
 * against the order rather than assumed to match. A short payment must not
 * quietly issue a full set of tickets, and the person best placed to notice is
 * the one typing the number in — so the refusal names the discrepancy.
 */
export async function verifyTransfer(
  request: VerifyTransferRequest,
  deps: ServiceDeps,
): Promise<Result<SettleResult>> {
  const now = deps.now()
  const order = await deps.store.getOrderByReference(request.reference)
  if (!order) return fail('ORDER_NOT_FOUND', 'That order could not be found.')
  if (order.method !== 'bank-transfer') {
    return fail('TRANSFER_NOT_VERIFIED', 'That order was not placed for payment by transfer.')
  }
  if (order.status === 'paid' || order.status === 'fulfilled') {
    const tickets = await deps.store.ticketsForOrder(order.id)
    return ok({ order, tickets, duplicate: true })
  }
  if (order.status !== 'awaiting_verification') {
    return fail('ORDER_NOT_PAYABLE', 'That order is not awaiting verification.')
  }
  if (request.confirmedAmountMinor !== order.total.minor) {
    return fail(
      'TRANSFER_NOT_VERIFIED',
      `The confirmed amount does not match the order total. Do not issue tickets until the difference is explained.`,
    )
  }
  if (!request.bankReference.trim()) {
    return fail('TRANSFER_NOT_VERIFIED', 'Record the bank’s own transaction reference.')
  }

  await deps.store.verifyTransfer({
    orderId: order.id,
    verifiedBy: request.verifiedBy,
    staffAccountId: request.staffAccountId ?? null,
    confirmedAmount: { minor: request.confirmedAmountMinor, currency: order.total.currency },
    bankReference: request.bankReference.trim(),
    verifiedAt: now.toISOString(),
  })

  await deps.store.recordPaymentEvent({
    id: newId(),
    orderId: order.id,
    // The bank reference is the idempotency key: entering the same statement
    // line twice is the mistake this guards.
    providerRef: `BANK-${request.bankReference.trim()}`,
    transactionRef: request.bankReference.trim(),
    provider: 'bank-transfer',
    kind: 'verified',
    amount: { minor: request.confirmedAmountMinor, currency: order.total.currency },
    recordedAt: now.toISOString(),
    detail: `verified by ${request.verifiedBy}`,
  })

  const paid = await deps.store.transitionOrder(order.id, ['awaiting_verification'], 'paid', {
    paidAt: now.toISOString(),
    holdExpiresAt: null,
  })
  if (!paid) return fail('ORDER_NOT_PAYABLE', 'That order can no longer be paid for.')

  return fulfil(paid, deps)
}

// ---------------------------------------------------------------------------
// Fulfilment
// ---------------------------------------------------------------------------

/**
 * Issues and stores tickets for a paid order, then marks it fulfilled.
 *
 * Idempotent through the store, so a retry after a failure part-way does not
 * produce a second set of tickets. If issuance fails the order STAYS 'paid' —
 * the guest has paid, and fulfilment is retried rather than their payment being
 * disowned.
 */
export async function fulfil(order: Order, deps: ServiceDeps): Promise<Result<SettleResult>> {
  const log = deps.log ?? (() => {})

  const existing = await deps.store.ticketsForOrder(order.id)
  if (existing.length > 0) {
    return ok({ order, tickets: existing, duplicate: true })
  }

  const issued = issueTickets(order, {
    signingKey: deps.signingKey,
    now: deps.now().toISOString(),
  })
  if (!issued.ok) {
    log({ event: 'ticketing_issue_failed', reason: issued.error.code })
    return issued
  }

  const saved = await deps.store.saveTickets(order.id, issued.value)
  const fulfilled = await deps.store.transitionOrder(order.id, ['paid'], 'fulfilled')

  log({ event: 'ticketing_fulfilled', tickets: saved.tickets.length })
  return ok({
    order: fulfilled ?? order,
    tickets: saved.tickets,
    duplicate: saved.duplicate,
  })
}

// ---------------------------------------------------------------------------
// Cancellation and refunds
// ---------------------------------------------------------------------------

/**
 * Cancels an unpaid order, returning its capacity.
 *
 * Refuses a paid order: that is a refund, which is a different decision with a
 * different authority and a different audit trail.
 */
export async function cancelUnpaidOrder(
  reference: string,
  deps: ServiceDeps,
): Promise<Result<Order>> {
  const order = await deps.store.getOrderByReference(reference)
  if (!order) return fail('ORDER_NOT_FOUND', 'That order could not be found.')
  const cancelled = await deps.store.transitionOrder(
    order.id,
    ['pending_payment', 'awaiting_verification'],
    'cancelled',
    { holdExpiresAt: null },
  )
  if (!cancelled) {
    return fail('ORDER_NOT_PAYABLE', 'That order cannot be cancelled.')
  }
  return ok(cancelled)
}

/**
 * Refunds a paid order and voids its tickets.
 *
 * The tickets are voided FIRST. If the order were marked refunded first and
 * voiding then failed, live tickets would exist against a refunded order — and
 * they would admit. Voiding first means the worst case is a voided ticket on an
 * order still marked paid, which is visible in the reconciliation report and
 * admits nobody.
 */
export async function refundOrder(
  reference: string,
  reason: string,
  deps: ServiceDeps,
): Promise<Result<{ order: Order; ticketsVoided: number }>> {
  const order = await deps.store.getOrderByReference(reference)
  if (!order) return fail('ORDER_NOT_FOUND', 'That order could not be found.')
  if (order.status !== 'paid' && order.status !== 'fulfilled') {
    return fail('ORDER_NOT_PAYABLE', 'That order has not been paid, so it cannot be refunded.')
  }

  const voided = await deps.store.voidTicketsForOrder(order.id)

  const events = await deps.store.paymentEventsFor(order.id)
  const succeeded = events.find((e) => e.kind === 'succeeded')
  if (succeeded?.transactionRef && deps.payments.capabilities.refunds) {
    const outcome = await deps.payments.refund({
      // The TRANSACTION reference, not the event id: a refund reverses a
      // transaction, not a notification about one.
      providerRef: succeeded.transactionRef,
      amount: order.total,
      reason,
    })
    if (!outcome.ok) {
      // The tickets are already void, which is the safe half. Report the
      // failure rather than marking the order refunded when no money moved.
      return outcome
    }
  }

  const refunded = await deps.store.transitionOrder(order.id, ['paid', 'fulfilled'], 'refunded')
  return ok({ order: refunded ?? order, ticketsVoided: voided })
}

/** Re-exported so routes have one import for the record shape they log. */
export type { PaymentEventRecord }
