import { PAYMENT_PROVIDER, TICKETING_ENABLED } from '@/lib/ticketing/config'
import { mockPaymentProvider } from '@/lib/ticketing/server'
import { clientIp, bucketKey, isSameOrigin, json, rateLimit, readJsonBody, tooManyRequests } from '@/lib/ticketing/http'
import { mockSignature } from '@/lib/ticketing/payments/mock'

// The mock checkout's own endpoint: records which outcome the reviewer chose.
//
// THIS IS THE ONE PLACE IN THE SYSTEM WHERE A PAYMENT OUTCOME IS SET RATHER
// THAN DISCOVERED, and it exists only inside the mock provider. It is
// unreachable unless the mock provider is selected, which is never on
// production, and it has no counterpart in the Paystack adapter. The route
// returns the mock's webhook signature alongside its answer so the mock
// checkout page can then exercise the real webhook path rather than bypassing
// it.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const OUTCOMES = ['succeeded', 'failed', 'abandoned'] as const

export async function POST(request: Request) {
  if (!TICKETING_ENABLED || PAYMENT_PROVIDER !== 'mock') {
    return json(404, { ok: false, message: 'Not found.' })
  }
  if (!isSameOrigin(request, request.headers.get('host'))) {
    return json(403, { ok: false, message: 'This request could not be accepted.' })
  }

  const limit = rateLimit(bucketKey('mock-decide', clientIp(request)))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const body = await readJsonBody(request)
  if (!body.ok) return body.response

  const provider = mockPaymentProvider()
  if (!provider) return json(404, { ok: false, message: 'Not found.' })

  const providerRef = typeof body.value.providerRef === 'string' ? body.value.providerRef : ''
  const outcome = body.value.outcome
  if (!providerRef || typeof outcome !== 'string' || OUTCOMES.indexOf(outcome as never) === -1) {
    return json(400, { ok: false, message: 'That request could not be read.' })
  }

  const decided = provider.decide(providerRef, outcome as (typeof OUTCOMES)[number])
  if (!decided.ok) {
    return json(404, { ok: false, code: decided.error.code, message: decided.error.message })
  }

  // The body the mock webhook would deliver, and its signature, so the page can
  // post it to /api/ticketing/webhook and exercise that path for real.
  const webhookBody = JSON.stringify({ providerRef, outcome })
  return json(200, {
    ok: true,
    status: decided.value.status,
    webhookBody,
    webhookSignature: mockSignature(webhookBody),
  })
}
