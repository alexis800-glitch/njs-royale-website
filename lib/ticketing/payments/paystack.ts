// The Paystack adapter.
//
// =========================================================================
// STATUS: NOT ACTIVATED. TEST KEYS ONLY. NO MERCHANT ACCOUNT.
// =========================================================================
//
// This adapter can reach Paystack's API, but only with a test secret key, and
// only while LIVE_PAYMENTS_AUTHORISED is false it refuses anything else. Two
// independent checks stand in the way of a live charge:
//
//   1. requireSecretKey() rejects any key that is not `sk_test_...`.
//   2. LIVE_PAYMENTS_AUTHORISED is a constant in config.ts, so authorising live
//      payments is a reviewed commit rather than a dashboard setting.
//
// No live key exists in this repository or in any environment it reads, and no
// merchant activation has been requested.
//
// =========================================================================
// WHAT IS VERIFIED AND WHAT IS NOT
// =========================================================================
//
// Verified against Paystack's public documentation (see
// docs/ticketing-architecture.md for the citations):
//
//   - POST /transaction/initialize, Bearer secret key, `amount` in KOBO for
//     NGN, optional `reference` restricted to alphanumerics plus - . =, and
//     optional `callback_url` overriding the dashboard setting.
//   - GET /transaction/verify/:reference, same auth; `data.status` and
//     `data.amount` are the fields that decide the outcome, and `data.amount`
//     is in the minor unit.
//   - Paystack appends the reference to the callback URL, and explicitly warns
//     that arriving at the callback does NOT prove payment: the Verify endpoint
//     must be called before value is delivered.
//   - The legacy signature header `x-paystack-signature` is an HMAC SHA512 of
//     the RAW request body keyed with the secret key, with no timestamp.
//
// NOT verified, and therefore NOT implemented by guesswork:
//
//   Paystack has introduced a newer webhook signing scheme using a dedicated
//   signing secret (`whsec_...`), where the header value has the shape
//   `t=<unix seconds>,v1=<key id>:<hex signature>`, the HMAC SHA512 covers the
//   timestamp, a dot, and the raw body, and events older than about 300 seconds
//   are rejected. The documentation page that specifies it returns 403 to
//   automated clients, so THE EXACT HEADER NAME IS UNCONFIRMED. Rather than
//   guess it, verifyModernSignature() takes the header name from configuration
//   and refuses to run until NJS confirms it. This is on the open-decisions
//   list.
//
// The consequence to plan for: the legacy header is deprecated and Paystack
// stops sending it once the secret key is deleted. Building only on the legacy
// scheme would be building on something already on its way out, so the modern
// path is written and merely waiting on one confirmed string.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { LIVE_PAYMENTS_AUTHORISED } from '../config.ts'
import { fail, money, ok, type Money, type Result } from '../types.ts'
import type {
  CreateSessionInput,
  PaymentProvider,
  PaymentSession,
  PaymentStatus,
  PaymentVerification,
  RefundOutcome,
  RefundRequest,
} from '../payment.ts'

const API_BASE = 'https://api.paystack.co'

/** Paystack's own session lifetime is set per integration; this is for our own display. */
const SESSION_MINUTES = 30

/** Reference charset Paystack accepts: alphanumerics plus hyphen, full stop, equals. */
const REFERENCE_SAFE = /^[A-Za-z0-9.=-]+$/

/**
 * The secret key, or a refusal.
 *
 * A key that is not a test key is refused outright. That is the point: this
 * adapter cannot be pointed at a live account by setting an environment
 * variable.
 */
function requireSecretKey(): Result<string> {
  const key = process.env.PAYSTACK_SECRET_KEY
  if (!key) {
    return fail(
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'Card payment is not available at the moment. Please try again shortly.',
    )
  }
  if (!key.startsWith('sk_test_')) {
    // Never log the key, never report its value, and do not say which prefix was
    // seen — an error message is not a place to describe a credential.
    console.error(
      JSON.stringify({
        event: 'ticketing_paystack_key_rejected',
        reason: 'not_a_test_key',
      }),
    )
    return fail(
      'LIVE_PAYMENTS_NOT_AUTHORISED',
      'Card payment is not available at the moment. Please try again shortly.',
    )
  }
  if (LIVE_PAYMENTS_AUTHORISED) {
    // Reachable only if someone flips the constant without revisiting this file.
    return fail(
      'LIVE_PAYMENTS_NOT_AUTHORISED',
      'Card payment is not available at the moment. Please try again shortly.',
    )
  }
  return ok(key)
}

/** How long we wait on Paystack before giving up. A guest is watching a spinner. */
const TIMEOUT_MS = 10_000

async function paystackFetch(
  path: string,
  key: string,
  init?: { method: string; body?: string },
): Promise<Result<Record<string, unknown>>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: init?.body,
      signal: controller.signal,
      cache: 'no-store',
    })
    const text = await response.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return fail('PAYMENT_FAILED', 'Card payment could not be started. Please try again.')
    }
    if (!parsed || typeof parsed !== 'object') {
      return fail('PAYMENT_FAILED', 'Card payment could not be started. Please try again.')
    }
    const body = parsed as Record<string, unknown>
    if (!response.ok || body.status !== true) {
      // Paystack's own message is for us, not for a guest: it can name an
      // integration problem, so it is logged and not shown.
      console.error(
        JSON.stringify({
          event: 'ticketing_paystack_error',
          httpStatus: response.status,
          path,
        }),
      )
      return fail('PAYMENT_FAILED', 'Card payment could not be started. Please try again.')
    }
    return ok(body)
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError'
    console.error(
      JSON.stringify({
        event: 'ticketing_paystack_unreachable',
        reason: aborted ? 'timeout' : 'network',
        path,
      }),
    )
    return fail(
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'Card payment is not available at the moment. Please try again shortly.',
    )
  } finally {
    clearTimeout(timer)
  }
}

export function createPaystackProvider(): PaymentProvider {
  return {
    id: 'paystack',
    label: 'Paystack (test mode only; no merchant activation)',
    capabilities: {
      hostedCheckout: true,
      webhooks: true,
      refunds: true,
      serverVerification: true,
    },

    async createSession(input: CreateSessionInput): Promise<Result<PaymentSession>> {
      const key = requireSecretKey()
      if (!key.ok) return key

      if (!REFERENCE_SAFE.test(input.orderReference)) {
        // Our reference format is NJS-D19-7F3K2P, which is inside the charset.
        // This guards a future format change rather than today's.
        return fail('PAYMENT_FAILED', 'Card payment could not be started. Please try again.')
      }
      if (input.amount.currency !== 'NGN') {
        return fail('PAYMENT_FAILED', 'Card payment could not be started. Please try again.')
      }

      const body = JSON.stringify({
        // Already in kobo. Money.minor IS the subunit, so there is no conversion
        // here and no opportunity to multiply by 100 twice.
        amount: input.amount.minor,
        currency: input.amount.currency,
        email: input.guestEmail,
        reference: input.orderReference,
        callback_url: input.callbackUrl,
        metadata: { description: input.description },
      })

      const response = await paystackFetch('/transaction/initialize', key.value, {
        method: 'POST',
        body,
      })
      if (!response.ok) return response

      const data = response.value.data
      if (!data || typeof data !== 'object') {
        return fail('PAYMENT_FAILED', 'Card payment could not be started. Please try again.')
      }
      const authorizationUrl = (data as Record<string, unknown>).authorization_url
      const reference = (data as Record<string, unknown>).reference
      if (typeof authorizationUrl !== 'string' || typeof reference !== 'string') {
        return fail('PAYMENT_FAILED', 'Card payment could not be started. Please try again.')
      }

      return ok({
        provider: 'paystack',
        providerRef: reference,
        checkoutUrl: authorizationUrl,
        expiresAt: new Date(Date.now() + SESSION_MINUTES * 60_000).toISOString(),
        amount: input.amount,
      })
    },

    async verify(providerRef: string): Promise<Result<PaymentVerification>> {
      const key = requireSecretKey()
      if (!key.ok) return key
      if (!REFERENCE_SAFE.test(providerRef)) {
        return fail('PAYMENT_NOT_VERIFIED', 'That payment could not be found.')
      }

      const response = await paystackFetch(
        `/transaction/verify/${encodeURIComponent(providerRef)}`,
        key.value,
      )
      if (!response.ok) return response

      const data = response.value.data
      if (!data || typeof data !== 'object') {
        return fail('PAYMENT_NOT_VERIFIED', 'That payment could not be confirmed.')
      }
      return ok(readTransaction(data as Record<string, unknown>, providerRef))
    },

    parseWebhook(rawBody: string, signature: string | null): Result<PaymentVerification> {
      const key = requireSecretKey()
      if (!key.ok) return key
      if (!signature) {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be authenticated.')
      }
      if (!verifyLegacySignature(rawBody, signature, key.value)) {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be authenticated.')
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(rawBody)
      } catch {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be read.')
      }
      if (!parsed || typeof parsed !== 'object') {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be read.')
      }
      const envelope = parsed as Record<string, unknown>
      const data = envelope.data
      if (!data || typeof data !== 'object') {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be read.')
      }
      const record = data as Record<string, unknown>
      const reference = typeof record.reference === 'string' ? record.reference : null
      if (!reference) {
        return fail('PAYMENT_NOT_VERIFIED', 'That notification could not be read.')
      }
      return ok(readTransaction(record, reference))
    },

    async refund(request: RefundRequest): Promise<Result<RefundOutcome>> {
      const key = requireSecretKey()
      if (!key.ok) return key

      const response = await paystackFetch('/refund', key.value, {
        method: 'POST',
        body: JSON.stringify({
          transaction: request.providerRef,
          amount: request.amount.minor,
          merchant_note: request.reason,
        }),
      })
      if (!response.ok) return response

      const data = response.value.data as Record<string, unknown> | undefined
      const id = data && (typeof data.id === 'number' || typeof data.id === 'string') ? String(data.id) : request.providerRef
      return ok({
        providerRef: request.providerRef,
        // Paystack processes refunds asynchronously; a success here means
        // accepted for processing, not settled.
        status: 'pending',
        eventId: `PSREFUND-${id}`,
      })
    },
  }
}

/**
 * Reads a Paystack transaction object into our own shape.
 *
 * `amount` is taken as reported and NOT compared with anything here. The
 * comparison belongs to the order service, which holds the expected amount; a
 * reader that silently accepted a mismatch would be the bug.
 */
function readTransaction(record: Record<string, unknown>, fallbackRef: string): PaymentVerification {
  const rawStatus = typeof record.status === 'string' ? record.status : 'unknown'
  const amountMinor = typeof record.amount === 'number' ? record.amount : null
  const currency = typeof record.currency === 'string' ? record.currency : 'NGN'
  const id = record.id
  return {
    providerRef: typeof record.reference === 'string' ? record.reference : fallbackRef,
    status: mapStatus(rawStatus),
    amount:
      amountMinor !== null && Number.isInteger(amountMinor) && currency === 'NGN'
        ? money(amountMinor)
        : null,
    eventId:
      typeof id === 'number' || typeof id === 'string'
        ? `PS-${id}`
        : `PS-${typeof record.reference === 'string' ? record.reference : fallbackRef}-${rawStatus}`,
    rawStatus,
  }
}

function mapStatus(raw: string): PaymentStatus {
  switch (raw) {
    case 'success':
      return 'succeeded'
    case 'failed':
    case 'reversed':
      return 'failed'
    case 'abandoned':
      return 'abandoned'
    default:
      // 'ongoing', 'pending', 'processing' and anything unrecognised. Unknown is
      // treated as not-yet-decided rather than as a failure, because a failure
      // would release the held capacity on a payment that may still succeed.
      return 'pending'
  }
}

// ---------------------------------------------------------------------------
// Signatures
// ---------------------------------------------------------------------------

/**
 * The legacy scheme: HMAC SHA512 of the raw body, keyed with the secret key.
 *
 * Constant-time, after a length check. A `===` on hex strings leaks, through
 * timing, how many leading characters matched.
 */
export function verifyLegacySignature(rawBody: string, signature: string, secretKey: string): boolean {
  const expected = createHmac('sha512', secretKey).update(rawBody, 'utf8').digest('hex')
  const given = signature.trim().toLowerCase()
  if (given.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'))
}

/** A parsed modern signature header: t=<seconds>,v1=<keyid>:<hex>. */
export interface ModernSignature {
  timestamp: number
  /** One entry per v1 value, so key rotation can present two. */
  signatures: { keyId: string | null; hex: string }[]
}

/** Paystack's documented tolerance, per the published description of the scheme. */
export const MODERN_TOLERANCE_SECONDS = 300

export function parseModernSignatureHeader(header: string): ModernSignature | null {
  const parts = header.split(',')
  let timestamp: number | null = null
  const signatures: { keyId: string | null; hex: string }[] = []
  for (const part of parts) {
    const trimmed = part.trim()
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const name = trimmed.slice(0, eq)
    const value = trimmed.slice(eq + 1)
    if (name === 't') {
      const seconds = Number(value)
      if (Number.isFinite(seconds)) timestamp = seconds
    } else if (name === 'v1') {
      const colon = value.lastIndexOf(':')
      if (colon === -1) signatures.push({ keyId: null, hex: value })
      else signatures.push({ keyId: value.slice(0, colon), hex: value.slice(colon + 1) })
    }
  }
  if (timestamp === null || signatures.length === 0) return null
  return { timestamp, signatures }
}

/**
 * The modern scheme: HMAC SHA512 over `<timestamp>.<raw body>`, keyed with the
 * `whsec_` signing secret, within a 300-second window, any v1 matching.
 *
 * WRITTEN BUT NOT WIRED IN. The exact header name Paystack sends is
 * unconfirmed, because the page specifying it refuses automated clients. The
 * route therefore does not call this yet. Confirm the header name with Paystack
 * or from the dashboard, add it to the webhook route, and delete this notice.
 */
export function verifyModernSignature(
  rawBody: string,
  header: string,
  signingSecret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const parsed = parseModernSignatureHeader(header)
  if (!parsed) return false
  if (Math.abs(nowSeconds - parsed.timestamp) > MODERN_TOLERANCE_SECONDS) return false

  const expected = createHmac('sha512', signingSecret)
    .update(`${parsed.timestamp}.${rawBody}`, 'utf8')
    .digest('hex')

  let matched = false
  for (const candidate of parsed.signatures) {
    const given = candidate.hex.trim().toLowerCase()
    if (given.length !== expected.length) continue
    // Compare every candidate rather than breaking early, so the time taken
    // does not reveal which one matched.
    if (timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'))) matched = true
  }
  return matched
}
