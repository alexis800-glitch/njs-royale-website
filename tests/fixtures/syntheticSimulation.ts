// The synthetic simulation driver.
//
// Lives in fixtures rather than in the test file because two things run it:
// tests/ticketing-uat.test.ts, which asserts against it, and
// scripts/ticketing-uat-figures.ts, which prints the counts that go into
// docs/ticketing-uat-report.md. A report whose figures were transcribed from
// test output by hand would be a report nobody could check.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { createMemoryStore, type MemoryStore } from '../../lib/ticketing/memoryStore.ts'
import {
  cancelUnpaidOrder,
  createOrder,
  refundOrder,
  settlePayment,
  verifyTransfer,
  type ServiceDeps,
} from '../../lib/ticketing/service.ts'
import { ORDER_HOLD_MINUTES, TRANSFER_HOLD_HOURS } from '../../lib/ticketing/config.ts'
import type {
  AdmissionRecord,
  Money,
  Order,
  OrderStatus,
  Result,
  Ticket,
  TicketedEvent,
} from '../../lib/ticketing/types.ts'
import type {
  CreateSessionInput,
  PaymentProvider,
  PaymentSession,
  PaymentVerification,
  RefundOutcome,
  RefundRequest,
} from '../../lib/ticketing/payment.ts'
import {
  SYNTHETIC_EVENT_ID,
  SYNTHETIC_EVENT_SLUG,
  SYNTHETIC_SIGNING_KEY,
  syntheticCatalogue,
  syntheticEvent,
} from './syntheticEvent.ts'
import { syntheticRun, type PaymentFate, type SyntheticAttempt } from './syntheticGuests.ts'
import { redeem } from '../../lib/ticketing/gate.ts'

// ---------------------------------------------------------------------------
// A payment provider under the suite's control
// ---------------------------------------------------------------------------

/**
 * Sessions open, refunds succeed, and nothing reaches a network.
 *
 * verify() and parseWebhook() deliberately refuse: the simulation drives
 * settlement by handing settlePayment() a PaymentVerification directly, which
 * is exactly what the callback and webhook routes do once they have
 * authenticated one. Routing it through a fake verify() would test the fake.
 */
export function uatProvider(): PaymentProvider & { refunds: RefundRequest[]; sessions: CreateSessionInput[] } {
  const provider = {
    id: 'uat-synthetic',
    label: 'Synthetic UAT provider (no money moves)',
    capabilities: { hostedCheckout: true, webhooks: true, refunds: true, serverVerification: true },
    sessions: [] as CreateSessionInput[],
    refunds: [] as RefundRequest[],
    async createSession(input: CreateSessionInput): Promise<Result<PaymentSession>> {
      provider.sessions.push(input)
      return {
        ok: true,
        value: {
          provider: provider.id,
          providerRef: `UAT-TX-${input.orderReference}`,
          checkoutUrl: `https://uat.invalid/pay/${input.orderReference}`,
          expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
          amount: input.amount,
        },
      }
    },
    async verify(): Promise<Result<PaymentVerification>> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'driven directly' } }
    },
    parseWebhook(): Result<PaymentVerification> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'driven directly' } }
    },
    async refund(request: RefundRequest): Promise<Result<RefundOutcome>> {
      provider.refunds.push(request)
      return {
        ok: true,
        value: { providerRef: request.providerRef, status: 'pending', eventId: `UAT-RF-${request.providerRef}` },
      }
    },
  }
  return provider
}

/** A provider outcome, as the callback route would hand one to the service. */
export function verification(
  orderReference: string,
  amount: Money | null,
  status: PaymentVerification['status'],
): PaymentVerification {
  const providerRef = `UAT-TX-${orderReference}`
  return {
    providerRef,
    status,
    amount,
    // Stable per transaction and per outcome, which is what makes a
    // redelivered webhook recognisable rather than a second payment.
    eventId: `UAT-EVT-${providerRef}-${status}`,
    rawStatus: status,
  }
}

// ---------------------------------------------------------------------------
// The simulation
// ---------------------------------------------------------------------------

export interface AttemptResult {
  attempt: SyntheticAttempt
  /** Whether an order was created at all. */
  created: boolean
  /** The error code when it was not, so refusals can be counted by reason. */
  refusal: string | null
  reference: string | null
  orderId: string | null
  /** The order's status at the end of the run. */
  finalStatus: OrderStatus | null
  tickets: Ticket[]
  /** The verification outcome the simulation applied, where it applied one. */
  settlementRefusal: string | null
}

export interface Simulation {
  event: TicketedEvent
  store: MemoryStore
  provider: ReturnType<typeof uatProvider>
  results: AttemptResult[]
  orders: Order[]
  tickets: Ticket[]
  admissions: AdmissionRecord[]
  /** The clock at the end of the run, after holds were expired. */
  endedAt: string
}

export const START = new Date('2026-12-05T09:00:00.000Z')

export async function runSimulation(options: {
  count: number
  capacities?: Partial<Record<string, number>>
  seed?: number
}): Promise<Simulation> {
  const store = createMemoryStore()
  const provider = uatProvider()
  const catalogue = syntheticCatalogue({ capacities: options.capacities })
  let clock = new Date(START)

  const deps: ServiceDeps = {
    store,
    payments: provider,
    catalogue,
    now: () => clock,
    signingKey: SYNTHETIC_SIGNING_KEY,
    log: () => {},
  }

  const attempts = syntheticRun(options.count, options.seed)
  const results: AttemptResult[] = []

  for (const attempt of attempts) {
    // One second between attempts: distinct createdAt values for ordering,
    // and the whole wave still lands well inside the shortest hold, so no
    // order expires for a reason the simulation did not intend.
    clock = new Date(clock.getTime() + 1_000)

    const created = await createOrder(
      {
        eventSlug: SYNTHETIC_EVENT_SLUG,
        method: attempt.method,
        submissionId: randomUUID(),
        callbackUrl: 'https://uat.invalid/api/ticketing/callback',
        fields: {
          fullName: attempt.guest.fullName,
          email: attempt.guest.email,
          phone: attempt.guest.phone,
          partyName: attempt.guest.partyName,
          quantities: attempt.basket,
        },
      },
      deps,
    )

    if (!created.ok) {
      results.push({
        attempt,
        created: false,
        refusal: created.error.code,
        reference: null,
        orderId: null,
        finalStatus: null,
        tickets: [],
        settlementRefusal: null,
      })
      continue
    }

    const order = created.value.order
    const settlementRefusal = await applyFate(attempt.fate, order, deps)

    results.push({
      attempt,
      created: true,
      refusal: null,
      reference: order.reference,
      orderId: order.id,
      finalStatus: null,
      tickets: [],
      settlementRefusal,
    })
  }

  // ── Holds lapse ──────────────────────────────────────────────────────────
  // Past the longest hold, so both the 20-minute card hold and the 48-hour
  // transfer hold are evaluated the way they would be days later.
  clock = new Date(clock.getTime() + (TRANSFER_HOLD_HOURS * 60 + ORDER_HOLD_MINUTES + 1) * 60_000)
  await store.expireLapsedHolds(clock.toISOString())

  // ── Read the final state back ────────────────────────────────────────────
  for (const result of results) {
    if (!result.orderId) continue
    const order = await store.getOrderById(result.orderId)
    result.finalStatus = order?.status ?? null
    result.tickets = await store.ticketsForOrder(result.orderId)
  }

  const orders = await store.ordersForEvent(SYNTHETIC_EVENT_ID)
  const tickets: Ticket[] = []
  for (const order of orders) tickets.push(...(await store.ticketsForOrder(order.id)))

  return {
    event: syntheticEvent(
      options.capacities
        ? {
            categories: syntheticEvent().categories.map((c) => {
              const override = options.capacities?.[c.id]
              return override === undefined ? c : { ...c, capacity: override }
            }),
          }
        : {},
    ),
    store,
    provider,
    results,
    orders,
    tickets,
    admissions: await store.admissionsForEvent(SYNTHETIC_EVENT_ID),
    endedAt: clock.toISOString(),
  }
}

/** Applies the scripted payment fate. Returns an error code where one was expected. */
async function applyFate(fate: PaymentFate, order: Order, deps: ServiceDeps): Promise<string | null> {
  const ref = order.reference

  switch (fate) {
    case 'card-succeeded': {
      const settled = await settlePayment(ref, verification(ref, order.total, 'succeeded'), deps)
      return settled.ok ? null : settled.error.code
    }
    case 'card-succeeded-duplicate-webhook': {
      const outcome = verification(ref, order.total, 'succeeded')
      const first = await settlePayment(ref, outcome, deps)
      // The identical event, redelivered. Must not pay twice or issue twice.
      const second = await settlePayment(ref, outcome, deps)
      if (!first.ok) return first.error.code
      if (!second.ok) return second.error.code
      assert.equal(second.value.duplicate, true, 'a redelivered webhook must be recognised')
      assert.equal(
        second.value.tickets.length,
        first.value.tickets.length,
        'a redelivered webhook must not issue a second set of tickets',
      )
      return null
    }
    case 'card-failed': {
      const settled = await settlePayment(ref, verification(ref, order.total, 'failed'), deps)
      return settled.ok ? null : settled.error.code
    }
    case 'card-abandoned': {
      const settled = await settlePayment(ref, verification(ref, order.total, 'abandoned'), deps)
      return settled.ok ? null : settled.error.code
    }
    case 'card-left-pending':
      return null
    case 'card-refunded': {
      const settled = await settlePayment(ref, verification(ref, order.total, 'succeeded'), deps)
      if (!settled.ok) return settled.error.code
      const refunded = await refundOrder(ref, 'UAT synthetic refund', deps)
      return refunded.ok ? null : refunded.error.code
    }
    case 'card-cancelled': {
      const cancelled = await cancelUnpaidOrder(ref, deps)
      return cancelled.ok ? null : cancelled.error.code
    }
    case 'transfer-verified': {
      const verified = await verifyTransfer(
        {
          reference: ref,
          verifiedBy: 'uat.finance',
          confirmedAmountMinor: order.total.minor,
          bankReference: `UAT-STMT-${ref}`,
        },
        deps,
      )
      return verified.ok ? null : verified.error.code
    }
    case 'transfer-wrong-amount': {
      // ₦500 short. Accounts types what the statement says, not what the order
      // says, and the service must refuse rather than issue a full set.
      const verified = await verifyTransfer(
        {
          reference: ref,
          verifiedBy: 'uat.finance',
          confirmedAmountMinor: order.total.minor - 50_000,
          bankReference: `UAT-STMT-SHORT-${ref}`,
        },
        deps,
      )
      return verified.ok ? null : verified.error.code
    }
    case 'transfer-unverified':
      return null
  }
}


// ---------------------------------------------------------------------------
// Arrivals at the gate
// ---------------------------------------------------------------------------

export interface ArrivalSummary {
  /** People admitted. A table admitted in twos counts as two, then two more. */
  admitted: number
  /** Scans refused. Each one is a scan that should have been refused. */
  refused: number
  /** Re-scans of a code already used up — the photographed-ticket case. */
  duplicateScansAttempted: number
  /** Re-scans that were refused. Must equal duplicateScansAttempted. */
  duplicateScansRefused: number
  /** Tables admitted in more than one group. */
  tablesArrivingSeparately: number
}

/**
 * Walks the run's live tickets through the entrance, deterministically.
 *
 * Not every ticket holder turns up — an attendance rate of 1.0 would be the
 * one distribution a real event never produces, and it would hide any bug that
 * only appears when the admissions count is below the admissible count.
 *
 * Single tickets are admitted once. Tables are admitted in two groups, which
 * is the case the brief asked about and the case the gate's counter exists for.
 * Every fifth admitted ticket is then scanned a second time, so the
 * photographed-ticket refusal is exercised at volume rather than once.
 */
export async function admitArrivals(
  run: Simulation,
  options: { admitEveryNth?: number; gates?: string[]; now?: string } = {},
): Promise<ArrivalSummary> {
  const everyNth = options.admitEveryNth ?? 1
  const gates = options.gates ?? ['gate-main', 'gate-beach', 'gate-west']
  const at = options.now ?? '2026-12-19T12:00:00.000Z'

  const summary: ArrivalSummary = {
    admitted: 0,
    refused: 0,
    duplicateScansAttempted: 0,
    duplicateScansRefused: 0,
    tablesArrivingSeparately: 0,
  }

  const live = run.tickets.filter((t) => t.status === 'valid')

  for (let i = 0; i < live.length; i++) {
    const ticket = live[i]!
    // A deterministic stand-in for "not everybody came".
    if (i % everyNth !== 0) continue
    const gateId = gates[i % gates.length]!

    const context = {
      eventId: SYNTHETIC_EVENT_ID,
      gateId,
      operator: `uat.entrance.${i % 4}`,
      signingKey: SYNTHETIC_SIGNING_KEY,
      now: at,
    }

    if (ticket.admits > 1) {
      // Two of the party, then the rest at a different entrance later.
      const firstGroup = 2
      const rest = ticket.admits - firstGroup
      const a = await redeem(run.store, ticket.qrPayload, { ...context, count: firstGroup })
      if (a.ok) summary.admitted += firstGroup
      else summary.refused += 1
      const b = await redeem(run.store, ticket.qrPayload, {
        ...context,
        gateId: gates[(i + 1) % gates.length]!,
        count: rest,
      })
      if (b.ok) summary.admitted += rest
      else summary.refused += 1
      if (a.ok && b.ok) summary.tablesArrivingSeparately += 1
    } else {
      const scan = await redeem(run.store, ticket.qrPayload, { ...context, count: 1 })
      if (scan.ok) summary.admitted += 1
      else summary.refused += 1
    }

    // The same code again. Genuine signature, already spent.
    if (i % 5 === 0) {
      summary.duplicateScansAttempted += 1
      const again = await redeem(run.store, ticket.qrPayload, {
        ...context,
        gateId: gates[(i + 2) % gates.length]!,
        count: 1,
      })
      if (!again.ok) summary.duplicateScansRefused += 1
    }
  }

  // Refresh the run's view, so a report built afterwards sees the admissions.
  run.admissions = await run.store.admissionsForEvent(SYNTHETIC_EVENT_ID)
  const refreshed: Ticket[] = []
  for (const order of run.orders) refreshed.push(...(await run.store.ticketsForOrder(order.id)))
  run.tickets = refreshed

  return summary
}
