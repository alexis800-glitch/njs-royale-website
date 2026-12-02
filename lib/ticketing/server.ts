// The server side of the ticketing boundary.
//
// Everything that must never reach a browser lives behind this module: the
// store, the payment provider, the signing key, and the decision about whether
// a payment succeeded.
//
// It throws if it is ever imported into a browser bundle. There is no
// `server-only` package in this project's dependencies, so the guard is a
// runtime check rather than a build-time one — it still fails loudly, in
// development, the first time somebody makes that mistake.

import { PAYMENT_PROVIDER, TICKETING_ENABLED, type PaymentProviderId } from './config.ts'
import { createMemoryStore, type MemoryStore } from './memoryStore.ts'
import { createMockPaymentProvider, type MockPaymentProvider } from './payments/mock.ts'
import { createPaystackProvider } from './payments/paystack.ts'
import { NO_PAYMENT_PROVIDER, type PaymentProvider } from './payment.ts'
import type { TicketingStore } from './store.ts'
import type { ServiceDeps } from './service.ts'

if (typeof window !== 'undefined') {
  throw new Error(
    'lib/ticketing/server.ts was imported into a browser bundle. It must stay server-side.',
  )
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/**
 * One store per process, kept on globalThis so a hot-reloaded module in
 * development does not silently start a second empty one mid-journey.
 *
 * This is the in-memory adapter. It is a development and demonstration fixture
 * and CANNOT sell a ticket — see the long note in memoryStore.ts. The Postgres
 * adapter is a prerequisite for a real sale and its migration is written and
 * unapplied in migrations/001_ticketing.sql.
 */
const globalForTicketing = globalThis as unknown as {
  njsTicketingStore?: MemoryStore
  njsTicketingPayments?: Map<PaymentProviderId, PaymentProvider>
}

export function ticketingStore(): TicketingStore {
  const existing = globalForTicketing.njsTicketingStore
  if (existing) return existing
  const created = createMemoryStore()
  globalForTicketing.njsTicketingStore = created
  return created
}

/** Tests and the mock checkout need the concrete type. */
export function memoryStoreForDevelopment(): MemoryStore {
  return ticketingStore() as MemoryStore
}

// ---------------------------------------------------------------------------
// The payment provider
// ---------------------------------------------------------------------------

export function paymentProvider(id: PaymentProviderId = PAYMENT_PROVIDER): PaymentProvider {
  if (!TICKETING_ENABLED) {
    // Nothing may take a payment on production, whatever is configured.
    return NO_PAYMENT_PROVIDER
  }
  const cache = globalForTicketing.njsTicketingPayments ?? new Map()
  globalForTicketing.njsTicketingPayments = cache
  const existing = cache.get(id)
  if (existing) return existing
  const created = id === 'paystack' ? createPaystackProvider() : createMockPaymentProvider()
  cache.set(id, created)
  return created
}

/** The mock provider, for the mock checkout page's own use. Null unless selected. */
export function mockPaymentProvider(): MockPaymentProvider | null {
  if (PAYMENT_PROVIDER !== 'mock' || !TICKETING_ENABLED) return null
  return paymentProvider('mock') as MockPaymentProvider
}

// ---------------------------------------------------------------------------
// Service dependencies
// ---------------------------------------------------------------------------

/**
 * The dependency bundle every route passes to the service.
 *
 * One place to assemble it, so a route cannot accidentally construct a service
 * with a different store from the one the rest of the request is using.
 */
export function serviceDeps(): ServiceDeps {
  return {
    store: ticketingStore(),
    payments: paymentProvider(),
    now: () => new Date(),
    // Operational fields only: never a guest name, email, telephone, reference,
    // ticket serial, QR payload or secret.
    log: (entry) => console.log(JSON.stringify(entry)),
  }
}
