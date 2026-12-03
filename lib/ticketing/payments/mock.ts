// The mock payment provider.
//
// It behaves like a hosted checkout without being one: createSession returns a
// URL on our own site, that page offers the three outcomes a real checkout can
// produce, and the outcome is recorded here so that verify() answers
// consistently afterwards.
//
// Why a page rather than an immediate result: the thing most worth rehearsing
// about hosted checkout is that the guest LEAVES the site and comes back, and
// that the server must not believe their return. A mock that resolves instantly
// in the same request would skip exactly the part that is risky.
//
// No money moves. No card is collected. Nothing here reaches a network.

import { createHash } from 'node:crypto'
import { fail, ok, type Money, type Result } from '../types.ts'
import type {
  CreateSessionInput,
  PaymentProvider,
  PaymentSession,
  PaymentVerification,
  RefundOutcome,
  RefundRequest,
} from '../payment.ts'

/** How the reviewer can make the mock behave. Chosen on the mock checkout page. */
export type MockOutcome = 'succeeded' | 'failed' | 'abandoned'

interface MockRecord {
  providerRef: string
  amount: Money
  status: 'pending' | MockOutcome
  /** Set when the outcome is chosen, so verify() is stable afterwards. */
  decidedAt: string | null
}

/** Sessions this process issued. Per-instance, like everything else in the prototype. */
const sessions = new Map<string, MockRecord>()

export const MOCK_SESSION_MINUTES = 30

export interface MockPaymentProvider extends PaymentProvider {
  /**
   * What the mock checkout page calls when the reviewer picks an outcome.
   *
   * Server-side only, and reachable only while the mock provider is selected,
   * which is never on production. It is the one place in the whole system where
   * an outcome is set rather than discovered — which is precisely why it lives
   * in the mock and has no counterpart in the Paystack adapter.
   */
  decide(providerRef: string, outcome: MockOutcome): Result<PaymentVerification>
  /** Tests only. */
  reset(): void
}

export function createMockPaymentProvider(): MockPaymentProvider {
  return {
    id: 'mock',
    label: 'Mock payment provider (no money moves)',
    capabilities: {
      hostedCheckout: true,
      webhooks: true,
      refunds: true,
      serverVerification: true,
    },

    async createSession(input: CreateSessionInput): Promise<Result<PaymentSession>> {
      if (input.amount.minor <= 0) {
        return fail('PAYMENT_FAILED', 'That amount cannot be charged.')
      }
      const providerRef = `MOCK-${input.orderReference}`
      sessions.set(providerRef, {
        providerRef,
        amount: input.amount,
        status: 'pending',
        decidedAt: null,
      })

      // Our own page, carrying the reference and where to return. Relative, so
      // it works on localhost and on a preview deployment alike.
      const checkoutUrl = `/events/mock-checkout?ref=${encodeURIComponent(providerRef)}&return=${encodeURIComponent(input.callbackUrl)}`

      return ok({
        provider: 'mock',
        providerRef,
        checkoutUrl,
        expiresAt: new Date(Date.now() + MOCK_SESSION_MINUTES * 60_000).toISOString(),
        amount: input.amount,
      })
    },

    async verify(providerRef: string): Promise<Result<PaymentVerification>> {
      const record = sessions.get(providerRef)
      if (!record) {
        return fail('PAYMENT_NOT_VERIFIED', 'That payment could not be found.')
      }
      return ok(toVerification(record))
    },

    parseWebhook(rawBody: string, signature: string | null): Result<PaymentVerification> {
      // The mock still checks a signature, because a webhook route that works
      // without one in development is a webhook route nobody notices is
      // unauthenticated in production.
      const expected = mockSignature(rawBody)
      if (!signature || signature !== expected) {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be authenticated.')
      }
      let parsed: { providerRef?: unknown; outcome?: unknown }
      try {
        parsed = JSON.parse(rawBody)
      } catch {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be read.')
      }
      if (typeof parsed.providerRef !== 'string') {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be read.')
      }
      const record = sessions.get(parsed.providerRef)
      if (!record) {
        return fail('PAYMENT_NOT_VERIFIED', 'That payment could not be found.')
      }
      return ok(toVerification(record))
    },

    async refund(request: RefundRequest): Promise<Result<RefundOutcome>> {
      const record = sessions.get(request.providerRef)
      if (!record) return fail('PAYMENT_NOT_VERIFIED', 'That payment could not be found.')
      if (record.status !== 'succeeded') {
        return fail('PAYMENT_NOT_VERIFIED', 'That payment has not been taken, so it cannot be refunded.')
      }
      return ok({
        providerRef: request.providerRef,
        // Pending, like a real provider: a refund is initiated, not instant.
        status: 'pending',
        eventId: `MOCKREFUND-${request.providerRef}`,
      })
    },

    decide(providerRef: string, outcome: MockOutcome): Result<PaymentVerification> {
      const record = sessions.get(providerRef)
      if (!record) return fail('PAYMENT_NOT_VERIFIED', 'That payment could not be found.')
      // First decision wins, so a reviewer cannot un-fail a payment and so the
      // mock models a provider that does not revisit a settled transaction.
      if (record.status === 'pending') {
        record.status = outcome
        record.decidedAt = new Date().toISOString()
        sessions.set(providerRef, record)
      }
      return ok(toVerification(record))
    },

    reset() {
      sessions.clear()
    },
  }
}

function toVerification(record: MockRecord): PaymentVerification {
  return {
    providerRef: record.providerRef,
    status: record.status,
    // The amount this transaction was FOR, whatever became of it — which is
    // what a real provider reports, and what the audit record should hold for a
    // declined attempt. It is not a claim that money moved: the service checks
    // `status` before it ever looks at `amount`, so a failed payment cannot be
    // settled on the strength of a matching figure.
    amount: record.amount,
    // Stable per reference and per outcome, so replaying a webhook is detected
    // as a duplicate rather than processed twice.
    eventId: `MOCKEVT-${record.providerRef}-${record.status}`,
    rawStatus: record.status,
  }
}

/**
 * The mock's webhook signature: a digest of the body and a fixed development
 * key. Not a secret and not pretending to be — it exists so the webhook route's
 * authentication path is exercised rather than bypassed in development.
 */
export function mockSignature(rawBody: string): string {
  return createHash('sha256').update(`mock-webhook-key|${rawBody}`).digest('hex')
}
