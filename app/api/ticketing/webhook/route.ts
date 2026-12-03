import { PAYMENT_PROVIDER, TICKETING_ENABLED } from '@/lib/ticketing/config'
import { settlePayment } from '@/lib/ticketing/service'
import { paymentProvider, serviceDeps } from '@/lib/ticketing/server'
import { json, MAX_BODY_BYTES } from '@/lib/ticketing/http'

// The payment webhook.
//
// =========================================================================
// WHY THE RAW BODY MATTERS
// =========================================================================
//
// A signature covers exact bytes. `await request.json()` throws them away, and
// re-serialising the parsed object does not reproduce them: key order,
// whitespace and number formatting can all differ. So this route reads
// request.text() and hands the string to the adapter, which does the HMAC
// itself. An adapter that accepted a parsed object could not verify a signature
// properly, which is why PaymentProvider.parseWebhook takes a string.
//
// NO SAME-ORIGIN CHECK HERE, deliberately. A provider's server is not
// same-origin; its authenticity comes from the signature instead. That is the
// one route in this subsystem where that is true, and it is why the signature
// check has no bypass — not in development, not for the mock.
//
// Paystack is moving to a newer signing scheme whose exact header name could
// not be confirmed from its documentation (the page refuses automated clients).
// Until NJS confirms it, the legacy `x-paystack-signature` header is read and
// the modern verifier in payments/paystack.ts stands ready but unwired. See
// docs/ticketing-architecture.md.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Header names a signature may arrive in, by provider. */
const SIGNATURE_HEADERS: Record<string, string> = {
  paystack: 'x-paystack-signature',
  mock: 'x-mock-signature',
}

export async function POST(request: Request) {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }

  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES * 8) {
    return json(413, { ok: false, message: 'That notification was too large.' })
  }

  let raw: string
  try {
    raw = await request.text()
  } catch {
    return json(400, { ok: false, message: 'That notification could not be read.' })
  }

  const provider = paymentProvider()
  const headerName = SIGNATURE_HEADERS[PAYMENT_PROVIDER] ?? 'x-signature'
  const signature = request.headers.get(headerName)

  const parsed = provider.parseWebhook(raw, signature)
  if (!parsed.ok) {
    // 401, and no detail. A webhook endpoint that explains why a signature
    // failed is a tool for forging one.
    console.warn(JSON.stringify({ event: 'ticketing_webhook_rejected', code: parsed.error.code }))
    return json(401, { ok: false, message: 'Unauthorised.' })
  }

  // The provider reference is our order reference for Paystack (we set it at
  // initialisation) and MOCK-<reference> for the mock.
  const orderReference = parsed.value.providerRef.replace(/^MOCK-/, '')

  const settled = await settlePayment(orderReference, parsed.value, serviceDeps())

  // 200 even when settling failed, as long as the notification was authentic
  // and understood. A provider that gets a 500 retries, and retrying will not
  // fix an amount mismatch — it will just repeat it every few minutes. The
  // failure is logged for a human instead.
  if (!settled.ok) {
    console.error(
      JSON.stringify({ event: 'ticketing_webhook_not_settled', code: settled.error.code }),
    )
    return json(200, { ok: true, settled: false })
  }

  return json(200, { ok: true, settled: true, duplicate: settled.value.duplicate })
}
