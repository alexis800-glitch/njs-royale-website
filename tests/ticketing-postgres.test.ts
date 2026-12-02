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

async function applyMigration(client: Client) {
  const sql = readFileSync('lib/ticketing/migrations/001_ticketing.sql', 'utf8')
  await client.query(sql)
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
