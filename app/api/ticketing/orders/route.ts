import { randomUUID } from 'node:crypto'
import { TICKETING_ENABLED } from '@/lib/ticketing/config'
import { createOrder } from '@/lib/ticketing/service'
import { serviceDeps } from '@/lib/ticketing/server'
import {
  bucketKey,
  clientIp,
  failureResponse,
  isSameOrigin,
  json,
  rateLimit,
  readJsonBody,
  tooManyRequests,
} from '@/lib/ticketing/http'
import type { PaymentMethod } from '@/lib/ticketing/types'

// Creates a ticket order and, for a card payment, a payment session.
//
// Nothing is cached and nothing runs at the edge: the handler needs Node for
// hashing and signing, and every request must be evaluated fresh.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const METHODS: PaymentMethod[] = ['paystack', 'bank-transfer']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: Request) {
  // 404 rather than 403 on production: the feature does not exist there, and
  // saying "forbidden" would advertise that it exists somewhere.
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, code: 'TICKETING_DISABLED', message: 'Not found.' })
  }

  const host = request.headers.get('host')
  if (!isSameOrigin(request, host)) {
    return json(403, { ok: false, message: 'This request could not be accepted.' })
  }

  const ip = clientIp(request)
  const limit = rateLimit(bucketKey('orders', ip))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const body = await readJsonBody(request)
  if (!body.ok) return body.response
  const payload = body.value

  const eventSlug = typeof payload.eventSlug === 'string' ? payload.eventSlug : ''
  if (!eventSlug) {
    return json(400, { ok: false, message: 'That request could not be read.' })
  }

  const method = payload.method
  if (typeof method !== 'string' || METHODS.indexOf(method as PaymentMethod) === -1) {
    return json(400, { ok: false, message: 'Choose how you would like to pay.' })
  }

  const submissionId = payload.submissionId
  if (typeof submissionId !== 'string' || !UUID.test(submissionId)) {
    return json(400, {
      ok: false,
      message: 'This form could not be identified. Please reload the page and try again.',
    })
  }

  const fields = payload.fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return json(400, { ok: false, message: 'No ticket details were received.' })
  }

  // The callback URL is built from OUR host, never taken from the request. A
  // caller-supplied callback is an open redirect, and on a payment flow it is a
  // way to send a guest somewhere that looks like a confirmation page.
  const proto = request.headers.get('x-forwarded-proto') ?? 'https'
  const callbackUrl = `${proto}://${host}/api/ticketing/callback`

  let result
  try {
    result = await createOrder(
      {
        eventSlug,
        fields: fields as Record<string, unknown>,
        method: method as PaymentMethod,
        submissionId,
        callbackUrl,
      },
      serviceDeps(),
    )
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'ticketing_order_failed',
        category: error instanceof Error ? error.name : 'unknown',
      }),
    )
    return json(503, {
      ok: false,
      code: 'STORAGE_UNAVAILABLE',
      message: 'We could not take that order just now. Please try again shortly.',
    })
  }

  if (!result.ok) return failureResponse(result)

  const { order, checkoutUrl, duplicate } = result.value
  return json(200, {
    ok: true,
    reference: order.reference,
    status: order.status,
    totalMinor: order.total.minor,
    currency: order.total.currency,
    totalIsFinal: order.totalIsFinal,
    method: order.method,
    holdExpiresAt: order.holdExpiresAt,
    checkoutUrl,
    duplicate,
  })
}

/** A new idempotency key for a form instance. Handy for the client, trivial here. */
export async function GET() {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }
  return json(200, { ok: true, submissionId: randomUUID() })
}
