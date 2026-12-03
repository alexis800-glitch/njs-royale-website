import { TICKETING_ENABLED } from '@/lib/ticketing/config'
import { settlePayment } from '@/lib/ticketing/service'
import { paymentProvider, serviceDeps } from '@/lib/ticketing/server'
import { json } from '@/lib/ticketing/http'

// Where the payment provider returns the guest.
//
// =========================================================================
// ARRIVING HERE IS NOT PROOF OF PAYMENT
// =========================================================================
//
// This URL is attacker controlled: anyone can visit it with any reference.
// Paystack's own documentation says so explicitly. So this route does exactly
// one thing with the reference it is given — it ASKS THE PROVIDER what
// happened — and it never reads a status, an amount or a success flag from the
// query string.
//
// The guest is then redirected to the order page, which shows whatever the
// server concluded. A failed verification redirects there too, with the
// outcome in the path rather than an error page, because a guest who has just
// been charged needs to see their order, not a stack trace.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }

  const url = new URL(request.url)
  // Paystack appends `reference` (and `trxref`); the mock provider does the same.
  const providerRef = url.searchParams.get('reference') ?? url.searchParams.get('trxref')
  if (!providerRef) {
    return Response.redirect(new URL('/events/phase-one-opening', url.origin), 303)
  }

  // The order reference is DERIVED from the provider reference rather than read
  // from a separate query parameter. We set Paystack's `reference` to our own
  // order reference at initialisation, and the mock prefixes it with MOCK-, so
  // the provider hands it back to us either way. A second parameter carrying
  // the order would be a parameter an attacker could vary independently of the
  // one the provider signed for — pointing a genuine payment at somebody
  // else's order.
  const orderReference = providerRef.replace(/^MOCK-/, '')

  const destination = new URL(`/events/phase-one-opening/order/${encodeURIComponent(orderReference)}`, url.origin)

  const provider = paymentProvider()
  const verification = await provider.verify(providerRef)
  if (!verification.ok) {
    destination.searchParams.set('outcome', 'unconfirmed')
    return Response.redirect(destination, 303)
  }

  const settled = await settlePayment(orderReference, verification.value, serviceDeps())
  destination.searchParams.set('outcome', settled.ok ? 'paid' : 'unconfirmed')
  return Response.redirect(destination, 303)
}
