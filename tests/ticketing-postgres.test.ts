// PostgreSQL concurrency tests. PREPARED, AND NOT RUN.
//
// ===========================================================================
// WHY THESE EXIST AND WHY THEY ARE SKIPPED
// ===========================================================================
//
// The in-memory store is correctly serialised within one Node process, and
// tests/ticketing-uat.test.ts proves that: twelve simultaneous orders for one
// remaining ticket produce one winner. But that is a property of one process.
// Vercel runs many instances, each with its own module memory, and each would
// sell the same last ticket to a different guest.
//
// Nothing in JavaScript can fix that. It is fixed in the database or not at
// all, by two constraints in migrations/001_ticketing.sql:
//
//   ticket_capacity_not_oversold   allocated <= capacity
//   tickets_not_over_admitted      admitted  <= admits
//
// The tests below are the ones that would prove those constraints do what the
// migration claims, using TWO REAL CONNECTIONS racing each other — which is
// the only way to test it, because the race cannot be reproduced on one.
//
// They are skipped, because:
//
//   1. The migration has NOT been applied to any database. Applying it needs
//      NJS approval, and this exercise was explicitly told not to apply one.
//   2. There is no Postgres available in this environment at all — no server,
//      no client, no container runtime — so they could not have been run here
//      even against a throwaway database.
//
// So the honest status is PREPARED, NOT RUN. Nothing below has ever executed,
// and no claim about multi-instance safety should be made on its strength
// until it has. That is open decision D16.
//
// ===========================================================================
// HOW TO RUN THEM, WHEN THERE IS APPROVAL
// ===========================================================================
//
//   1. Create a DISPOSABLE database. A Neon branch created for the purpose, or
//      a local container. Never the Production database, and never the branch
//      the registrations table lives on.
//   2. Export its DIRECT (unpooled) connection string:
//
//        export TICKETING_TEST_DATABASE_URL='postgres://…'
//
//   3. npm test
//
// The suite applies the migration to that database itself, creates a synthetic
// event in its own namespace, and drops nothing it did not create. It refuses
// to run if the URL matches DATABASE_URL or POSTGRES_URL, so pointing it at
// production is not a typo away — see productionGuard() below.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const TEST_URL = process.env.TICKETING_TEST_DATABASE_URL ?? ''

/**
 * Why this is not run against the live database, mechanically.
 *
 * A test suite that creates tables and inserts orders must never touch the
 * database the website serves from. Matching the live connection string is
 * refused outright rather than warned about: a warning in test output is read
 * after the damage.
 */
function productionGuard(): string | null {
  if (!TEST_URL) return 'TICKETING_TEST_DATABASE_URL is not set'
  for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING']) {
    const live = process.env[name]
    if (live && live === TEST_URL) {
      return `refusing to run: TICKETING_TEST_DATABASE_URL is the same as ${name}`
    }
  }
  return null
}

/** node:test wants a string or false, never null. */
const guard = productionGuard()
const skip: string | false = guard === null ? false : guard

/** The synthetic namespace. Every row this suite writes carries it. */
const EVENT_ID = `uat-pg-${randomUUID()}`
const CATEGORY = 'uat-regular'

// Fictional figures, as everywhere else in the UAT fixtures.
const PRICE_MINOR = 1_234_500
const CAPACITY = 3

interface Client {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
  release?(): void
  end(): Promise<void>
}

/**
 * A pool, loaded lazily.
 *
 * `pg` is imported inside the function rather than at the top of the file so
 * that the whole module loads — and skips cleanly — on a machine with no
 * database driver available.
 */
async function pool() {
  const pg = await import('pg')
  return new pg.default.Pool({ connectionString: TEST_URL, max: 6 })
}

/** Both migrations, in order, exactly as scripts/migrate-ticketing.ts applies them. */
async function applyMigration(client: Client) {
  for (const path of [
    'lib/ticketing/migrations/001_ticketing.sql',
    'lib/ticketing/migrations/002_staff_accounts.sql',
  ]) {
    await client.query(readFileSync(path, 'utf8'))
  }
}

async function seed(client: Client) {
  await client.query(
    `insert into ticket_events (id, slug, name, date_iso, sales_status)
     values ($1, $2, $3, $4, 'on-sale') on conflict (id) do nothing`,
    [EVENT_ID, EVENT_ID, 'UAT synthetic event — not an NJS event', '2026-12-19'],
  )
  await client.query(
    `insert into ticket_categories (id, event_id, name, admits, price_minor, capacity, rank)
     values ($1, $2, 'Regular (synthetic)', 1, $3, $4, 1)
     on conflict (event_id, id) do nothing`,
    [CATEGORY, EVENT_ID, PRICE_MINOR, CAPACITY],
  )
  await client.query(
    `insert into ticket_capacity (event_id, category_id, capacity, allocated)
     values ($1, $2, $3, 0) on conflict (event_id, category_id) do nothing`,
    [EVENT_ID, CATEGORY, CAPACITY],
  )
}

async function newOrder(client: Client, status = 'pending_payment', holdMinutes = 20) {
  const result = await client.query(
    `insert into ticket_orders
       (reference, event_id, status, full_name, email, phone, phone_display,
        total_minor, method, submission_id, hold_expires_at)
     values ($1, $2, $3, 'Uat Testguest', 'uat.pg@example.test', '2347005550001',
             '07005550001', $4, 'paystack', gen_random_uuid(), now() + ($5 || ' minutes')::interval)
     returning id`,
    [`NJS-UAT-${randomUUID().slice(0, 8).toUpperCase()}`, EVENT_ID, status, PRICE_MINOR, String(holdMinutes)],
  )
  const id = result.rows[0]!.id as string
  await client.query(
    `insert into ticket_order_lines
       (order_id, category_id, category_name, admits_per_unit, quantity, unit_price_minor, line_total_minor)
     values ($1, $2, 'Regular (synthetic)', 1, 1, $3, $3)`,
    [id, CATEGORY, PRICE_MINOR],
  )
  return id
}

// ---------------------------------------------------------------------------

test('the migration applies, and applying it twice changes nothing', { skip }, async () => {
  const p = await pool()
  const client = (await p.connect()) as unknown as Client
  try {
    await applyMigration(client)
    // Every statement is `if not exists` or `create or replace`, so a second
    // run must be a no-op rather than an error. A migration that cannot be
    // re-run safely is a migration nobody dares run at all.
    await applyMigration(client)
    await seed(client)

    const tables = await client.query(
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_name like 'ticket%' or table_name = 'tickets'
        order by table_name`,
    )
    const names = tables.rows.map((r) => r.table_name)
    for (const expected of [
      'ticket_admissions',
      'ticket_capacity',
      'ticket_categories',
      'ticket_events',
      'ticket_order_lines',
      'ticket_orders',
      'ticket_payment_events',
      'ticket_staff_accounts',
      'ticket_staff_audit',
      'ticket_staff_sessions',
      'ticket_transfer_declarations',
      'ticket_transfer_verifications',
      'tickets',
    ]) {
      assert.ok(names.indexOf(expected) !== -1, `missing table ${expected}`)
    }
  } finally {
    client.release?.()
    await p.end()
  }
})

test('two connections cannot both take the last ticket', { skip }, async () => {
  const p = await pool()
  const setup = (await p.connect()) as unknown as Client
  await applyMigration(setup)
  await seed(setup)
  // Capacity 3; take two, leaving one.
  await setup.query(
    `update ticket_capacity set allocated = 2 where event_id = $1 and category_id = $2`,
    [EVENT_ID, CATEGORY],
  )
  setup.release?.()

  const a = (await p.connect()) as unknown as Client
  const b = (await p.connect()) as unknown as Client

  try {
    await a.query('begin')
    await b.query('begin')

    // A takes the last one and holds the row lock without committing.
    await a.query(
      `update ticket_capacity set allocated = allocated + 1
        where event_id = $1 and category_id = $2`,
      [EVENT_ID, CATEGORY],
    )

    // B issues the same update. Under READ COMMITTED it BLOCKS on A's row
    // lock — this is the whole reason a counter is used rather than
    // `select sum(...)`, which would let both read 2 and both proceed.
    const bUpdate = b.query(
      `update ticket_capacity set allocated = allocated + 1
        where event_id = $1 and category_id = $2`,
      [EVENT_ID, CATEGORY],
    )

    await a.query('commit')

    // B now re-evaluates against allocated = 3 and the CHECK rejects it.
    await assert.rejects(() => bUpdate, /ticket_capacity_not_oversold/)
    await b.query('rollback')

    const after = await a.query(
      `select allocated, capacity from ticket_capacity where event_id = $1 and category_id = $2`,
      [EVENT_ID, CATEGORY],
    )
    assert.equal(Number(after.rows[0]!.allocated), 3)
    assert.equal(Number(after.rows[0]!.capacity), 3)
  } finally {
    a.release?.()
    b.release?.()
    await p.end()
  }
})

test('the capacity constraint refuses an over-allocation outright', { skip }, async () => {
  const p = await pool()
  const client = (await p.connect()) as unknown as Client
  try {
    await applyMigration(client)
    await seed(client)
    // The application is supposed to check first. The constraint is what makes
    // correctness independent of the application remembering to.
    await assert.rejects(
      () =>
        client.query(
          `update ticket_capacity set allocated = capacity + 1
            where event_id = $1 and category_id = $2`,
          [EVENT_ID, CATEGORY],
        ),
      /ticket_capacity_not_oversold/,
    )
  } finally {
    client.release?.()
    await p.end()
  }
})

test('a redelivered webhook inserts one payment event', { skip }, async () => {
  const p = await pool()
  const client = (await p.connect()) as unknown as Client
  try {
    await applyMigration(client)
    await seed(client)
    const orderId = await newOrder(client)

    const insert = () =>
      client.query(
        `insert into ticket_payment_events
           (order_id, provider, provider_ref, transaction_ref, kind, amount_minor, currency)
         values ($1, 'uat-synthetic', 'UAT-EVT-1', 'UAT-TX-1', 'succeeded', $2, 'NGN')
         on conflict (provider, provider_ref) do nothing`,
        [orderId, PRICE_MINOR],
      )
    await insert()
    await insert()
    await insert()

    const rows = await client.query(
      `select count(*) as n from ticket_payment_events where order_id = $1 and kind = 'succeeded'`,
      [orderId],
    )
    assert.equal(Number(rows.rows[0]!.n), 1)

    // And the initialisation event lives alongside it rather than colliding
    // with it, which is why the key is the event id and not the transaction.
    await client.query(
      `insert into ticket_payment_events
         (order_id, provider, provider_ref, transaction_ref, kind, amount_minor, currency)
       values ($1, 'uat-synthetic', 'init:UAT-TX-1', 'UAT-TX-1', 'initialised', $2, 'NGN')`,
      [orderId, PRICE_MINOR],
    )
    const all = await client.query(
      `select count(*) as n from ticket_payment_events where order_id = $1`,
      [orderId],
    )
    assert.equal(Number(all.rows[0]!.n), 2)
  } finally {
    client.release?.()
    await p.end()
  }
})

test('the same bank statement line cannot verify two orders', { skip }, async () => {
  const p = await pool()
  const client = (await p.connect()) as unknown as Client
  try {
    await applyMigration(client)
    await seed(client)
    const first = await newOrder(client, 'awaiting_verification', 2880)
    const second = await newOrder(client, 'awaiting_verification', 2880)

    await client.query(
      `insert into ticket_transfer_verifications
         (order_id, verified_by, confirmed_minor, bank_reference)
       values ($1, 'uat.finance', $2, 'UAT-STMT-UNIQUE')`,
      [first, PRICE_MINOR],
    )

    // One payment into the account pays for one order. Letting a second order
    // claim the same statement line is how an event gets paid for once and
    // ticketed twice.
    await assert.rejects(
      () =>
        client.query(
          `insert into ticket_transfer_verifications
             (order_id, verified_by, confirmed_minor, bank_reference)
           values ($1, 'uat.finance', $2, 'UAT-STMT-UNIQUE')`,
          [second, PRICE_MINOR],
        ),
      /bank_reference/,
    )
  } finally {
    client.release?.()
    await p.end()
  }
})

test('two gates cannot both admit the same single-admission ticket', { skip }, async () => {
  const p = await pool()
  const setup = (await p.connect()) as unknown as Client
  await applyMigration(setup)
  await seed(setup)
  const orderId = await newOrder(setup, 'fulfilled')
  const ticket = await setup.query(
    `insert into tickets (serial, order_id, event_id, category_id, category_name, admits, qr_payload)
     values ($1, $2, $3, $4, 'Regular (synthetic)', 1, 'NJS1:T-UATPG001:AAAAAAAAAAAAAAAA')
     returning id`,
    [`T-UAT${randomUUID().slice(0, 5).toUpperCase()}`, orderId, EVENT_ID, CATEGORY],
  )
  const ticketId = ticket.rows[0]!.id as string
  setup.release?.()

  const a = (await p.connect()) as unknown as Client
  const b = (await p.connect()) as unknown as Client

  try {
    await a.query('begin')
    await b.query('begin')

    // Gate A scans. The UPDATE takes the row lock.
    await a.query(`update tickets set admitted = admitted + 1 where id = $1`, [ticketId])
    await a.query(
      `insert into ticket_admissions (ticket_id, event_id, count, gate_id, operator)
       values ($1, $2, 1, 'gate-a', 'uat.entrance.a')`,
      [ticketId, EVENT_ID],
    )

    // Gate B scans a photograph of the same code, a second later. It blocks,
    // then fails the constraint once A commits.
    const bUpdate = b.query(`update tickets set admitted = admitted + 1 where id = $1`, [ticketId])

    await a.query('commit')
    await assert.rejects(() => bUpdate, /tickets_not_over_admitted/)
    await b.query('rollback')

    const after = await a.query(`select admitted from tickets where id = $1`, [ticketId])
    assert.equal(Number(after.rows[0]!.admitted), 1)
    const admissions = await a.query(
      `select count(*) as n from ticket_admissions where ticket_id = $1`,
      [ticketId],
    )
    assert.equal(Number(admissions.rows[0]!.n), 1, 'the refused scan must leave no audit row')
  } finally {
    a.release?.()
    b.release?.()
    await p.end()
  }
})

test('a Table for 6 admits six across separate scans and refuses a seventh', { skip }, async () => {
  const p = await pool()
  const client = (await p.connect()) as unknown as Client
  try {
    await applyMigration(client)
    await seed(client)
    const orderId = await newOrder(client, 'fulfilled')
    const inserted = await client.query(
      `insert into tickets (serial, order_id, event_id, category_id, category_name, admits, qr_payload)
       values ($1, $2, $3, $4, 'Table for 6 (synthetic)', 6, 'NJS1:T-UATTBL01:AAAAAAAAAAAAAAAA')
       returning id`,
      [`T-TBL${randomUUID().slice(0, 5).toUpperCase()}`, orderId, EVENT_ID, CATEGORY],
    )
    const ticketId = inserted.rows[0]!.id as string

    for (const count of [2, 3, 1]) {
      await client.query(`update tickets set admitted = admitted + $2 where id = $1`, [ticketId, count])
    }
    const full = await client.query(`select admitted from tickets where id = $1`, [ticketId])
    assert.equal(Number(full.rows[0]!.admitted), 6)

    await assert.rejects(
      () => client.query(`update tickets set admitted = admitted + 1 where id = $1`, [ticketId]),
      /tickets_not_over_admitted/,
    )
  } finally {
    client.release?.()
    await p.end()
  }
})

test('replaying an offline gate queue records each admission once', { skip }, async () => {
  const p = await pool()
  const client = (await p.connect()) as unknown as Client
  try {
    await applyMigration(client)
    await seed(client)
    const orderId = await newOrder(client, 'fulfilled')
    const inserted = await client.query(
      `insert into tickets (serial, order_id, event_id, category_id, category_name, admits, qr_payload)
       values ($1, $2, $3, $4, 'Table for 6 (synthetic)', 6, 'NJS1:T-UATOFF01:AAAAAAAAAAAAAAAA')
       returning id`,
      [`T-OFF${randomUUID().slice(0, 5).toUpperCase()}`, orderId, EVENT_ID, CATEGORY],
    )
    const ticketId = inserted.rows[0]!.id as string

    // A gate that came back online and uploaded its queue twice. device_ref is
    // the device's own idempotency key, so the second upload is a no-op.
    const replay = () =>
      client.query(
        `insert into ticket_admissions
           (ticket_id, event_id, count, gate_id, operator, offline, device_ref)
         values ($1, $2, 2, 'gate-offline', 'uat.entrance.a', true, 'device-1:scan-7')
         on conflict (ticket_id, device_ref) do nothing`,
        [ticketId, EVENT_ID],
      )
    await replay()
    await replay()

    const rows = await client.query(
      `select count(*) as n from ticket_admissions where ticket_id = $1`,
      [ticketId],
    )
    assert.equal(Number(rows.rows[0]!.n), 1)
  } finally {
    client.release?.()
    await p.end()
  }
})

test('releasing lapsed holds returns capacity and counts only what it released', { skip }, async () => {
  const p = await pool()
  const client = (await p.connect()) as unknown as Client
  try {
    await applyMigration(client)
    await seed(client)

    // Two orders whose holds have already lapsed, and one that has not.
    await newOrder(client, 'pending_payment', -60)
    await newOrder(client, 'pending_payment', -60)
    await newOrder(client, 'pending_payment', 60)
    await client.query(
      `update ticket_capacity set allocated = 3 where event_id = $1 and category_id = $2`,
      [EVENT_ID, CATEGORY],
    )

    const first = await client.query(`select release_lapsed_ticket_holds() as released`)
    assert.equal(Number(first.rows[0]!.released), 2)

    const capacity = await client.query(
      `select allocated from ticket_capacity where event_id = $1 and category_id = $2`,
      [EVENT_ID, CATEGORY],
    )
    assert.equal(Number(capacity.rows[0]!.allocated), 1, 'two units should have returned')

    // The second sweep released nothing, and must say so. Counting every
    // already-expired order instead would have reported 2 again — the defect
    // found while preparing this test.
    const second = await client.query(`select release_lapsed_ticket_holds() as released`)
    assert.equal(Number(second.rows[0]!.released), 0)
  } finally {
    client.release?.()
    await p.end()
  }
})

// ===========================================================================
// PART TWO — the adapter, across restarts and instances
// ===========================================================================
//
// Part one proves the SCHEMA's constraints. These prove the ADAPTER built on
// them, and answer the two questions that cannot be asked of the in-memory
// store at all:
//
//   Does the data survive a process restart?      a new pool, after the old
//                                                 one was closed
//   Do two application instances agree?           two independent pools, which
//                                                 is exactly what two Vercel
//                                                 serverless instances are
//
// An "instance" here is a separate Pool with its own connections. That is not a
// simulation of the production condition — it IS the production condition. Two
// serverless instances differ from two pools in this process only in which
// machine they run on, and the database cannot tell the difference.
//
// Still skipped, for the same two reasons as part one.

import { createPostgresStore, type PostgresTicketingStore } from '../lib/ticketing/postgresStore.ts'
import { createPostgresStaffDirectory } from '../lib/ticketing/staffDirectoryPostgres.ts'
import { createOrder, settlePayment, type ServiceDeps } from '../lib/ticketing/service.ts'
import { redeem } from '../lib/ticketing/gate.ts'
import {
  hashPassphrase,
  identityFromToken,
  signIn,
  type StaffDirectory,
} from '../lib/ticketing/staff.ts'
import { money, type Money, type Result, type TicketedEvent } from '../lib/ticketing/types.ts'
import type {
  CreateSessionInput,
  PaymentProvider,
  PaymentSession,
  PaymentVerification,
  RefundOutcome,
} from '../lib/ticketing/payment.ts'
import {
  SYNTHETIC_SIGNING_KEY,
  syntheticCatalogue,
  syntheticEvent,
} from './fixtures/syntheticEvent.ts'
import { CATEGORY_REGULAR, CATEGORY_TABLE_6, CATEGORY_VIP } from '../lib/ticketing/catalogue.ts'

/**
 * One "application instance": its own pool, its own store, its own directory.
 *
 * Each call is a separate set of connections to the same database, which is
 * what two Vercel instances are.
 */
async function instance(event: TicketedEvent): Promise<{
  store: PostgresTicketingStore
  directory: StaffDirectory
  close(): Promise<void>
}> {
  const pg = await import('pg')
  const pool = new pg.default.Pool({ connectionString: TEST_URL, max: 4 })
  const store = createPostgresStore({ pool, event: () => event, log: () => {} })
  const directory = createPostgresStaffDirectory(pool)
  return {
    store,
    directory,
    async close() {
      await pool.end()
    },
  }
}

function pgProvider(): PaymentProvider {
  return {
    id: 'pg-test',
    label: 'Postgres test provider',
    capabilities: { hostedCheckout: true, webhooks: true, refunds: true, serverVerification: true },
    async createSession(input: CreateSessionInput): Promise<Result<PaymentSession>> {
      return {
        ok: true,
        value: {
          provider: 'pg-test',
          providerRef: `PG-${input.orderReference}`,
          checkoutUrl: 'https://uat.invalid/pay',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          amount: input.amount,
        },
      }
    },
    async verify(): Promise<Result<PaymentVerification>> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'unused' } }
    },
    parseWebhook(): Result<PaymentVerification> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'unused' } }
    },
    async refund(): Promise<Result<RefundOutcome>> {
      return { ok: true, value: { providerRef: 'pg', status: 'pending', eventId: 'r' } }
    },
  }
}

/** A fresh synthetic event per test, so tests do not share capacity. */
function freshEvent(capacities?: Partial<Record<string, number>>): TicketedEvent {
  const id = `uat-pg-${randomUUID()}`
  const base = syntheticEvent()
  return {
    ...base,
    id,
    slug: id,
    categories: base.categories.map((c) => {
      const override = capacities?.[c.id]
      return override === undefined ? c : { ...c, capacity: override }
    }),
  }
}

function depsFor(
  store: PostgresTicketingStore,
  event: TicketedEvent,
  payments = pgProvider(),
): ServiceDeps {
  return {
    store,
    payments,
    catalogue: syntheticCatalogue({ event: { id: event.id, slug: event.slug }, capacities: capacitiesOf(event) }),
    now: () => new Date('2026-12-10T10:00:00.000Z'),
    signingKey: SYNTHETIC_SIGNING_KEY,
    log: () => {},
  }
}

function capacitiesOf(event: TicketedEvent): Record<string, number> {
  const out: Record<string, number> = {}
  for (const category of event.categories) {
    if (category.capacity !== null) out[category.id] = category.capacity
  }
  return out
}

function orderRequest(event: TicketedEvent, quantities: Record<string, number>, email: string) {
  return {
    eventSlug: event.slug,
    method: 'paystack' as const,
    submissionId: randomUUID(),
    callbackUrl: 'https://uat.invalid/cb',
    fields: {
      fullName: 'Uat Testguest',
      email,
      phone: '07005550001',
      quantities,
    },
  }
}

async function payFor(deps: ServiceDeps, reference: string, amount: Money) {
  return settlePayment(
    reference,
    {
      providerRef: `PG-${reference}`,
      status: 'succeeded',
      amount,
      eventId: `PG-EVT-${reference}`,
      rawStatus: 'succeeded',
    },
    deps,
  )
}

// ---------------------------------------------------------------------------
// Survival across a process restart
// ---------------------------------------------------------------------------

test('orders, payment records, tickets and admissions survive a process restart', { skip }, async () => {
  const event = freshEvent()
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  // ── "Instance one", which then dies ──────────────────────────────────────
  const first = await instance(event)
  const deps = depsFor(first.store, event)

  const created = await createOrder(
    orderRequest(event, { [CATEGORY_REGULAR]: 2, [CATEGORY_TABLE_6]: 1 }, 'uat.restart@example.test'),
    deps,
  )
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) return
  const order = created.value.order

  const settled = await payFor(deps, order.reference, order.total)
  assert.equal(settled.ok, true, settled.ok ? '' : settled.error.message)
  if (!settled.ok) return
  assert.equal(settled.value.tickets.length, 3)

  const admitted = await redeem(first.store, settled.value.tickets[0]!.qrPayload, {
    eventId: event.id,
    gateId: 'gate-main',
    operator: 'uat.entrance',
    count: 1,
    signingKey: SYNTHETIC_SIGNING_KEY,
    now: '2026-12-19T11:00:00.000Z',
  })
  assert.equal(admitted.ok, true, admitted.ok ? '' : admitted.error.message)

  // Every connection closed. This is a cold start, and under the in-memory
  // store everything above would now be gone.
  await first.close()

  // ── "Instance two", a new process ────────────────────────────────────────
  const second = await instance(event)
  try {
    const recovered = await second.store.getOrderByReference(order.reference)
    assert.ok(recovered, 'the order must survive')
    assert.equal(recovered.status, 'fulfilled')
    assert.equal(recovered.total.minor, order.total.minor)
    assert.equal(recovered.guest.email, 'uat.restart@example.test')
    assert.equal(recovered.lines.length, 2)

    const events = await second.store.paymentEventsFor(recovered.id)
    assert.equal(events.filter((e) => e.kind === 'succeeded').length, 1)
    assert.equal(events.filter((e) => e.kind === 'initialised').length, 1)

    const tickets = await second.store.ticketsForOrder(recovered.id)
    assert.equal(tickets.length, 3)
    // The admission taken before the restart is still there, and the ticket
    // still knows it was used — which is the whole of duplicate-scan
    // prevention surviving a cold start.
    const used = tickets.filter((t) => t.admitted > 0)
    assert.equal(used.length, 1)
    assert.equal((await second.store.admissionsForTicket(used[0]!.id)).length, 1)

    // And a second scan of it is refused by the new process.
    const again = await redeem(second.store, used[0]!.qrPayload, {
      eventId: event.id,
      gateId: 'gate-beach',
      operator: 'uat.entrance',
      count: 1,
      signingKey: SYNTHETIC_SIGNING_KEY,
    })
    assert.equal(again.ok, false)

    // Capacity is remembered too, so the restart did not free up seats.
    assert.equal(
      await second.store.allocatedUnits({ eventId: event.id, categoryId: CATEGORY_REGULAR }),
      2,
    )
  } finally {
    await second.close()
  }
})

// ---------------------------------------------------------------------------
// Two instances
// ---------------------------------------------------------------------------

test('two instances cannot both sell the last ticket', { skip }, async () => {
  const event = freshEvent({ [CATEGORY_VIP]: 1 })
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const a = await instance(event)
  const b = await instance(event)
  try {
    // Both orders issued before either is awaited, on separate pools. This is
    // the case the in-memory store cannot defend against at all.
    const [first, second] = await Promise.all([
      createOrder(orderRequest(event, { [CATEGORY_VIP]: 1 }, 'uat.a@example.test'), depsFor(a.store, event)),
      createOrder(orderRequest(event, { [CATEGORY_VIP]: 1 }, 'uat.b@example.test'), depsFor(b.store, event)),
    ])

    const winners = [first, second].filter((r) => r.ok)
    assert.equal(winners.length, 1, `${winners.length} instances sold the last ticket`)

    const loser = [first, second].find((r) => !r.ok)
    assert.ok(loser && !loser.ok)
    if (loser && !loser.ok) {
      assert.ok(
        loser.error.code === 'SOLD_OUT' || loser.error.code === 'INSUFFICIENT_CAPACITY',
        `unexpected refusal ${loser.error.code}`,
      )
    }

    // Both instances agree about the count afterwards, because there is only
    // one count.
    assert.equal(await a.store.allocatedUnits({ eventId: event.id, categoryId: CATEGORY_VIP }), 1)
    assert.equal(await b.store.allocatedUnits({ eventId: event.id, categoryId: CATEGORY_VIP }), 1)
  } finally {
    await a.close()
    await b.close()
  }
})

test('many instances competing for a small capacity never oversell', { skip }, async () => {
  const event = freshEvent({ [CATEGORY_REGULAR]: 7 })
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const instances = await Promise.all([0, 1, 2, 3].map(() => instance(event)))
  try {
    const attempts: Promise<unknown>[] = []
    for (let i = 0; i < 20; i++) {
      const target = instances[i % instances.length]!
      attempts.push(
        createOrder(
          orderRequest(event, { [CATEGORY_REGULAR]: (i % 2) + 1 }, `uat.many.${i}@example.test`),
          depsFor(target.store, event),
        ),
      )
    }
    const outcomes = (await Promise.all(attempts)) as Result<{ order: { lines: { quantity: number }[] } }>[]

    const allocated = await instances[0]!.store.allocatedUnits({
      eventId: event.id,
      categoryId: CATEGORY_REGULAR,
    })
    assert.ok(allocated <= 7, `oversold: ${allocated} of 7`)

    // And the successful orders account for exactly what is allocated: no
    // phantom allocation from a transaction that rolled back.
    let sold = 0
    for (const outcome of outcomes) {
      if (!outcome.ok) continue
      for (const line of outcome.value.order.lines) sold += line.quantity
    }
    assert.equal(sold, allocated)
  } finally {
    await Promise.all(instances.map((i) => i.close()))
  }
})

test('two instances scanning one ticket at once admit it once', { skip }, async () => {
  const event = freshEvent()
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const a = await instance(event)
  const b = await instance(event)
  try {
    const deps = depsFor(a.store, event)
    const created = await createOrder(
      orderRequest(event, { [CATEGORY_REGULAR]: 1 }, 'uat.scan@example.test'),
      deps,
    )
    assert.equal(created.ok, true)
    if (!created.ok) return
    const settled = await payFor(deps, created.value.order.reference, created.value.order.total)
    assert.equal(settled.ok, true)
    if (!settled.ok) return
    const payload = settled.value.tickets[0]!.qrPayload

    const base = {
      eventId: event.id,
      operator: 'uat.entrance',
      count: 1,
      signingKey: SYNTHETIC_SIGNING_KEY,
      now: '2026-12-19T11:05:00.000Z',
    }
    // Two gates, two instances, the same code, at the same moment. The guarded
    // UPDATE in postgresStore.admit is what decides.
    const scans = await Promise.all([
      redeem(a.store, payload, { ...base, gateId: 'gate-a' }),
      redeem(b.store, payload, { ...base, gateId: 'gate-b' }),
    ])

    assert.equal(scans.filter((s) => s.ok).length, 1, 'exactly one gate must win')
    const ticket = await a.store.getTicketBySerial(settled.value.tickets[0]!.serial)
    assert.equal(ticket?.admitted, 1)
    assert.equal((await b.store.admissionsForTicket(ticket!.id)).length, 1)
  } finally {
    await a.close()
    await b.close()
  }
})

test('a table admitted in two groups from two instances totals six, never seven', { skip }, async () => {
  const event = freshEvent()
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const a = await instance(event)
  const b = await instance(event)
  try {
    const deps = depsFor(a.store, event)
    const created = await createOrder(
      orderRequest(event, { [CATEGORY_TABLE_6]: 1 }, 'uat.table@example.test'),
      deps,
    )
    assert.equal(created.ok, true)
    if (!created.ok) return
    const settled = await payFor(deps, created.value.order.reference, created.value.order.total)
    assert.equal(settled.ok, true)
    if (!settled.ok) return
    const payload = settled.value.tickets[0]!.qrPayload
    const base = {
      eventId: event.id,
      operator: 'uat.entrance',
      signingKey: SYNTHETIC_SIGNING_KEY,
      now: '2026-12-19T11:10:00.000Z',
    }

    // Four at one entrance, two at another, served by different instances.
    const [four, two] = await Promise.all([
      redeem(a.store, payload, { ...base, gateId: 'gate-a', count: 4 }),
      redeem(b.store, payload, { ...base, gateId: 'gate-b', count: 2 }),
    ])
    assert.equal(four.ok && two.ok, true, 'a party arriving separately must get in')

    // A seventh is refused by either instance.
    const seventh = await redeem(a.store, payload, { ...base, gateId: 'gate-a', count: 1 })
    assert.equal(seventh.ok, false)
    const ticket = await b.store.getTicketBySerial(settled.value.tickets[0]!.serial)
    assert.equal(ticket?.admitted, 6)
    assert.equal(ticket?.status, 'fully_admitted')
  } finally {
    await a.close()
    await b.close()
  }
})

test('a webhook redelivered to a different instance settles the order once', { skip }, async () => {
  const event = freshEvent()
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const a = await instance(event)
  const b = await instance(event)
  try {
    const depsA = depsFor(a.store, event)
    const depsB = depsFor(b.store, event)
    const created = await createOrder(
      orderRequest(event, { [CATEGORY_REGULAR]: 1 }, 'uat.hook@example.test'),
      depsA,
    )
    assert.equal(created.ok, true)
    if (!created.ok) return
    const order = created.value.order

    // Paystack retries, and the retry lands on another instance. Under the
    // in-memory store the second instance would not even know the order exists.
    const first = await payFor(depsA, order.reference, order.total)
    const second = await payFor(depsB, order.reference, order.total)

    assert.equal(first.ok, true, first.ok ? '' : first.error.message)
    assert.equal(second.ok, true, second.ok ? '' : second.error.message)
    if (!first.ok || !second.ok) return
    assert.equal(second.value.duplicate, true)
    assert.equal(second.value.tickets.length, first.value.tickets.length)

    const tickets = await b.store.ticketsForOrder(order.id)
    assert.equal(tickets.length, 1, 'one set of tickets, not two')
    const events = await b.store.paymentEventsFor(order.id)
    assert.equal(events.filter((e) => e.kind === 'succeeded').length, 1)
  } finally {
    await a.close()
    await b.close()
  }
})

test('releasing a hold on one instance frees capacity for another', { skip }, async () => {
  const event = freshEvent({ [CATEGORY_VIP]: 1 })
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const a = await instance(event)
  const b = await instance(event)
  try {
    const created = await createOrder(
      orderRequest(event, { [CATEGORY_VIP]: 1 }, 'uat.hold@example.test'),
      depsFor(a.store, event),
    )
    assert.equal(created.ok, true)
    if (!created.ok) return

    // Sold out, as seen from the OTHER instance.
    const blocked = await createOrder(
      orderRequest(event, { [CATEGORY_VIP]: 1 }, 'uat.blocked@example.test'),
      depsFor(b.store, event),
    )
    assert.equal(blocked.ok, false)

    // The first guest cancels on instance A.
    const cancelled = await a.store.transitionOrder(
      created.value.order.id,
      ['pending_payment'],
      'cancelled',
      { holdExpiresAt: null },
    )
    assert.ok(cancelled)
    assert.equal(cancelled.status, 'cancelled')

    // Instance B can sell it immediately, because the counter is shared.
    assert.equal(await b.store.allocatedUnits({ eventId: event.id, categoryId: CATEGORY_VIP }), 0)
    const resold = await createOrder(
      orderRequest(event, { [CATEGORY_VIP]: 1 }, 'uat.resold@example.test'),
      depsFor(b.store, event),
    )
    assert.equal(resold.ok, true, resold.ok ? '' : resold.error.message)
  } finally {
    await a.close()
    await b.close()
  }
})

// ---------------------------------------------------------------------------
// Staff accounts across restarts and instances — D7
// ---------------------------------------------------------------------------

test('a staff session established on one instance is recognised by another', { skip }, async () => {
  const event = freshEvent()
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const a = await instance(event)
  const b = await instance(event)
  try {
    const passphrase = 'anchor-beacon-canvas-dolphin-ember'
    const hashed = hashPassphrase(passphrase)
    assert.equal(hashed.ok, true)
    if (!hashed.ok) return

    const username = `uat.pg.${randomUUID().slice(0, 8)}`
    const created = await a.directory.createAccount({
      id: randomUUID(),
      username,
      displayName: 'Uat Gate Staff',
      role: 'entrance',
      passphraseHash: hashed.value,
      createdAt: new Date().toISOString(),
    })
    assert.equal(created.ok, true, created.ok ? '' : created.error.message)

    const signedIn = await signIn(
      { username, passphrase, deviceLabel: 'Gate one phone' },
      { directory: a.directory, now: () => new Date(), newId: () => randomUUID() },
    )
    assert.equal(signedIn.ok, true, signedIn.ok ? '' : signedIn.error.message)
    if (!signedIn.ok) return

    // The whole reason named accounts need Postgres: under the in-memory
    // directory this member of staff would be signed in on one instance and
    // signed out on the next, with no explanation anybody at a gate could act on.
    const onB = await identityFromToken(signedIn.value.token, {
      directory: b.directory,
      now: () => new Date(),
    })
    assert.equal(onB.ok, true, 'the session must be visible to every instance')
    if (!onB.ok) return
    assert.equal(onB.value.operator, username)
    assert.equal(onB.value.role, 'entrance')
    assert.equal(onB.value.accountId, created.ok ? created.value.id : null)

    // Suspending on A takes effect on B at once, which is what "stop that
    // person scanning" has to mean.
    await b.directory.setStatus(created.ok ? created.value.id : '', 'suspended', new Date().toISOString())
    const afterSuspension = await identityFromToken(signedIn.value.token, {
      directory: a.directory,
      now: () => new Date(),
    })
    assert.equal(afterSuspension.ok, false)
  } finally {
    await a.close()
    await b.close()
  }
})

test('an admission records which staff account made it, durably', { skip }, async () => {
  const event = freshEvent()
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const first = await instance(event)
  let accountId = ''
  let serial = ''
  try {
    const passphrase = 'anchor-beacon-canvas-dolphin-ember'
    const hashed = hashPassphrase(passphrase)
    assert.equal(hashed.ok, true)
    if (!hashed.ok) return
    const username = `uat.pg.${randomUUID().slice(0, 8)}`
    const created = await first.directory.createAccount({
      id: randomUUID(),
      username,
      displayName: 'Uat Gate Staff',
      role: 'entrance',
      passphraseHash: hashed.value,
      createdAt: new Date().toISOString(),
    })
    assert.equal(created.ok, true)
    if (!created.ok) return
    accountId = created.value.id

    const deps = depsFor(first.store, event)
    const order = await createOrder(
      orderRequest(event, { [CATEGORY_REGULAR]: 1 }, 'uat.audit@example.test'),
      deps,
    )
    assert.equal(order.ok, true)
    if (!order.ok) return
    const settled = await payFor(deps, order.value.order.reference, order.value.order.total)
    assert.equal(settled.ok, true)
    if (!settled.ok) return
    serial = settled.value.tickets[0]!.serial

    const scan = await redeem(first.store, settled.value.tickets[0]!.qrPayload, {
      eventId: event.id,
      gateId: 'gate-main',
      operator: username,
      staffAccountId: accountId,
      count: 1,
      signingKey: SYNTHETIC_SIGNING_KEY,
    })
    assert.equal(scan.ok, true, scan.ok ? '' : scan.error.message)
  } finally {
    await first.close()
  }

  // After a restart, "who admitted this ticket" still has an answer.
  const second = await instance(event)
  try {
    const ticket = await second.store.getTicketBySerial(serial)
    assert.ok(ticket)
    const admissions = await second.store.admissionsForTicket(ticket.id)
    assert.equal(admissions.length, 1)
    assert.equal(admissions[0]!.staffAccountId, accountId)
    const account = await second.directory.findById(accountId)
    assert.ok(account, 'and the account it points at is still resolvable')
    assert.equal(admissions[0]!.operator, account.username)
  } finally {
    await second.close()
  }
})

test('money survives as an exact integer, with no floating-point drift', { skip }, async () => {
  // ₦123,456 is 12,345,600 kobo. A bigint column read back as a float would be
  // the kind of error that shows up as a one-kobo reconciliation difference
  // months later, so it is asserted exactly.
  const event = freshEvent()
  const setup = (await (await pool()).connect()) as unknown as Client
  await applyMigration(setup)
  setup.release?.()

  const only = await instance(event)
  try {
    const deps = depsFor(only.store, event)
    const created = await createOrder(
      orderRequest(event, { [CATEGORY_TABLE_6]: 3, [CATEGORY_REGULAR]: 7 }, 'uat.money@example.test'),
      deps,
    )
    assert.equal(created.ok, true, created.ok ? '' : created.error.message)
    if (!created.ok) return

    const readBack = await only.store.getOrderByReference(created.value.order.reference)
    assert.ok(readBack)
    assert.equal(readBack.total.minor, created.value.order.total.minor)
    assert.equal(Number.isInteger(readBack.total.minor), true)
    assert.equal(readBack.total.currency, 'NGN')

    // And the lines still sum to the total after a round trip.
    const lineSum = readBack.lines.reduce((total, line) => total + line.lineTotal.minor, 0)
    assert.equal(lineSum, readBack.total.minor)
    assert.equal(money(lineSum).minor, readBack.total.minor)
  } finally {
    await only.close()
  }
})
