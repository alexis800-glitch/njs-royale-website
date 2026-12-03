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

import { Pool } from 'pg'
import { PAYMENT_PROVIDER, TICKETING_ENABLED, type PaymentProviderId } from './config.ts'
import { OPENING_EVENT_SLUG, findEvent } from './catalogue.ts'
import { createMemoryStore, type MemoryStore } from './memoryStore.ts'
import { createPostgresStore, type PostgresTicketingStore } from './postgresStore.ts'
import { createMemoryStaffDirectory, type StaffDirectory } from './staff.ts'
import { createPostgresStaffDirectory } from './staffDirectoryPostgres.ts'
import { createMockPaymentProvider, type MockPaymentProvider } from './payments/mock.ts'
import { createPaystackProvider } from './payments/paystack.ts'
import { NO_PAYMENT_PROVIDER, type PaymentProvider } from './payment.ts'
import type { TicketingStore } from './store.ts'
import type { ServiceDeps } from './service.ts'
import type { TicketedEvent } from './types.ts'

if (typeof window !== 'undefined') {
  throw new Error(
    'lib/ticketing/server.ts was imported into a browser bundle. It must stay server-side.',
  )
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/**
 * One store, one pool and one staff directory per process, kept on globalThis
 * so a hot-reloaded module in development does not silently start a second
 * empty one mid-journey, and so a serverless instance reuses its connections.
 *
 * Which store is chosen depends on TICKETING_DATABASE_URL. Unset, it is the
 * in-memory adapter: a development and demonstration fixture that CANNOT sell
 * a ticket — see the long note in memoryStore.ts. Set, it is the Postgres
 * adapter in postgresStore.ts, whose migrations are written and NOT APPLIED.
 */
const globalForTicketing = globalThis as unknown as {
  njsTicketingStore?: TicketingStore
  njsTicketingPool?: Pool
  njsTicketingStaff?: StaffDirectory
  njsTicketingPayments?: Map<PaymentProviderId, PaymentProvider>
}

// ---------------------------------------------------------------------------
// Database isolation
// ---------------------------------------------------------------------------

/**
 * The ticketing database's connection string, and ONLY that.
 *
 * =========================================================================
 * WHY THIS DOES NOT FALL BACK TO DATABASE_URL
 * =========================================================================
 *
 * lib/registrations/store.ts reads DATABASE_URL, then POSTGRES_URL, then
 * DATABASE_URL_UNPOOLED, taking whichever it finds. That is right for
 * registrations: it is the site's own database and the variable Vercel's
 * integration sets.
 *
 * Ticketing deliberately does NOT do that. It reads one purpose-built variable
 * and nothing else, so that deploying this branch to an environment that
 * happens to have DATABASE_URL set — which every environment does, including
 * Production — cannot point the ticketing schema at the live registrations
 * database. An unset TICKETING_DATABASE_URL means the in-memory store, which
 * cannot sell a ticket and says so, rather than a silent connection to
 * somewhere real.
 *
 * The isolation is therefore the absence of a fallback, not a warning in a
 * document. See docs/ticketing-database-plan.md.
 */
export function ticketingDatabaseUrl(): string | undefined {
  const url = process.env.TICKETING_DATABASE_URL
  if (!url) return undefined

  // And a belt to the braces: if somebody copies the live string into the new
  // variable, refuse outright rather than migrating over the top of the
  // registrations table. Loud at startup beats quiet and destructive.
  for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING']) {
    const other = process.env[name]
    if (other && other === url) {
      throw new Error(
        `TICKETING_DATABASE_URL is the same as ${name}. Ticketing must have its own ` +
          'database, separate from the registrations data. Refusing to start.',
      )
    }
  }
  return url
}

function ticketingPool(): Pool {
  const existing = globalForTicketing.njsTicketingPool
  if (existing) return existing
  const connectionString = ticketingDatabaseUrl()
  if (!connectionString) throw new Error('No TICKETING_DATABASE_URL configured')
  const pool = new Pool({
    connectionString,
    // Serverless: many short-lived instances, so each holds very few
    // connections. The same shape the registrations pool uses.
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  })
  globalForTicketing.njsTicketingPool = pool
  return pool
}

/** Whether the durable store is in use. The dashboard says so plainly. */
export function usingDurableStore(): boolean {
  return ticketingDatabaseUrl() !== undefined
}

function openingEvent(): TicketedEvent {
  const found = findEvent(OPENING_EVENT_SLUG)
  if (!found.ok) throw new Error('The opening event is missing from the catalogue')
  return found.value
}

export function ticketingStore(): TicketingStore {
  const existing = globalForTicketing.njsTicketingStore
  if (existing) return existing

  const created: TicketingStore = usingDurableStore()
    ? createPostgresStore({
        pool: ticketingPool(),
        event: openingEvent,
        log: (entry) => console.log(JSON.stringify(entry)),
      })
    : createMemoryStore()

  globalForTicketing.njsTicketingStore = created
  return created
}

/**
 * The in-memory store, for the mock checkout page's own use.
 *
 * Null once the durable store is in use: the mock checkout is a development
 * fixture and has no business reaching into a real database.
 */
export function memoryStoreForDevelopment(): MemoryStore | null {
  if (usingDurableStore()) return null
  return ticketingStore() as MemoryStore
}

/** The Postgres store, where it is in use. For a graceful shutdown. */
export function durableStore(): PostgresTicketingStore | null {
  if (!usingDurableStore()) return null
  return ticketingStore() as PostgresTicketingStore
}

// ---------------------------------------------------------------------------
// Staff accounts (D7)
// ---------------------------------------------------------------------------

/**
 * The staff directory, durable where a ticketing database is configured.
 *
 * The in-memory directory is a development fixture and cannot authenticate
 * staff for a real event: a cold start would sign everybody out mid-shift, and
 * two instances would disagree about who is signed in. So named accounts and
 * the durable store arrive together, which is why D7 and D16 are one piece of
 * work rather than two.
 */
export function staffDirectory(): StaffDirectory {
  const existing = globalForTicketing.njsTicketingStaff
  if (existing) return existing
  const created = usingDurableStore()
    ? createPostgresStaffDirectory(ticketingPool())
    : createMemoryStaffDirectory()
  globalForTicketing.njsTicketingStaff = created
  return created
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
