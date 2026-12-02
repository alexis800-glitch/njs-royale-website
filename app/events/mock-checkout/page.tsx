import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import MockCheckout from '@/components/ticketing/MockCheckout'
import { PAYMENT_PROVIDER, TICKETING_ENABLED } from '@/lib/ticketing/config'

// The mock provider's hosted checkout.
//
// It stands in for the page a guest is sent to by a real provider, and it
// exists to rehearse the part of the flow that is actually risky: the guest
// LEAVES the site, something happens elsewhere, and they come back. A mock that
// resolved instantly in the same request would skip exactly that.
//
// Unreachable unless the mock provider is selected, which is never on
// production.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Mock Checkout',
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
}

export default async function MockCheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string; return?: string }>
}) {
  if (!TICKETING_ENABLED || PAYMENT_PROVIDER !== 'mock') notFound()

  const { ref, return: returnTo } = await searchParams
  if (!ref) notFound()

  return <MockCheckout providerRef={ref} returnTo={returnTo ?? ''} />
}
