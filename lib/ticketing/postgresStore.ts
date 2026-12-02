// The durable store. Postgres, and the thing that makes a real sale possible.
//
// =========================================================================
// WHY THIS FILE EXISTS
// =========================================================================
//
// The in-memory adapter cannot sell a ticket. It is correctly serialised within
// one Node process, and that is worth nothing on Vercel, where many serverless
// instances each hold their own copy of module memory: two guests on two
// instances both see the last VIP ticket as available, and both buy it. A cold
// start loses every order, every ticket and every admission.
//
// Three of the brief's requirements are impossible without one shared
// transactional store, and each is closed here by a database constraint rather
// than by application care:
//
//   OVERSELLING      ticket_capacity_not_oversold   allocated <= capacity
//   DUPLICATE SCANS  tickets_not_over_admitted      admitted  <= admits
//   RECONCILIATION   durable rows, and an append-only admissions table
//
// =========================================================================
// WHERE CORRECTNESS ACTUALLY LIVES
// =========================================================================
//
// Not in this file. Every check below is also a constraint in
// migrations/001_ticketing.sql, and the constraint is the one that counts.
//
// The pattern throughout is a GUARDED UPDATE: one statement that both tests the
// condition and makes the change, so there is no window between them.
//
//   update tickets set admitted = admitted + $n
//    where id = $1 and admitted + $n <= admits
//
// Under Postgres's default READ COMMITTED isolation, a second transaction
// issuing the same statement blocks on the row lock, and when the first commits
// the second RE-EVALUATES its WHERE clause against the new row version. So
// exactly one wins. A `select` followed by an `update` would not have that
// property: both would read the old value and both would proceed.
//
// Where a guarded update is not enough — issuing tickets, which writes several
// rows — the order row is locked with `select … for update` first, and the work
// happens inside one transaction.
//
// If the guard is ever wrong, the CHECK constraint refuses the transaction and
// the caller sees an error rather than an oversold event. That is the whole
// point of having both.
//
// =========================================================================
// WHAT THIS FILE DOES NOT DO
// =========================================================================
//
// It does not create its own database, run its own migration, or decide which
// database to talk to. The connection string comes from the environment, and
// the migration is applied deliberately by a person. See
// docs/ticketing-database-plan.md, which is the document NJS is asked to
// approve before any of this runs anywhere.

import type { Pool, PoolClient } from 'pg'
import {
  CAPACITY_HOLDING_STATUSES,
  fail,
  money,
  ok,
  type AdmissionRecord,
  type Money,
  type Order,
  type OrderLine,
  type OrderStatus,
  type PaymentMethod,
  type Result,
  type Ticket,
  type TicketStatus,
  type TicketedEvent,
} from './types.ts'
import type {
  AdmitInput,
  AllocationQuery,
  CreateOrderInput,
  PaymentEventRecord,
  TicketingStore,
  TransferDeclaration,
  VerifyTransferInput,
} from './store.ts'

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

interface OrderRow {
  id: string
  reference: string
  event_id: string
  status: string
  full_name: string
  email: string
  phone: string
  phone_display: string
  party_name: string | null
  total_minor: string
  currency: string
  total_is_final: boolean
  method: string | null
  submission_id: string
  created_at: Date
  hold_expires_at: Date | null
  paid_at: Date | null
}

interface LineRow {
  order_id: string
  category_id: string
  category_name: string
  admits_per_unit: number
  quantity: number
  unit_price_minor: string
  line_total_minor: string
}

interface TicketRow {
  id: string
  serial: string
  order_id: string
  event_id: string
  category_id: string
  category_name: string
  admits: number
  admitted: number
  status: string
  issued_at: Date
  qr_payload: string
}

interface AdmissionRow {
  id: string
  ticket_id: string
  event_id: string
  count: number
  admitted_at: Date
  gate_id: string
  operator: string
  offline: boolean
  staff_account_id: string | null
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

/**
 * A bigint column, as a safe JavaScript integer.
 *
 * node-postgres returns bigint as a STRING, because a 64-bit integer does not
 * fit a double. Kobo amounts are nowhere near that — a billion naira is 1e11,
 * and Number.MAX_SAFE_INTEGER is 9e15 — but a silent precision loss in a money
 * column is not a thing to leave to luck, so it is checked rather than assumed.
 */
function minor(value: string | number | null): number {
  if (value === null) return 0
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error('A money column exceeded the safe integer range')
  }
  return parsed
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString()
}

function toMoney(amount: string | number | null, currency: string): Money {
  return money(minor(amount), currency === 'NGN' ? 'NGN' : 'NGN')
}

function toOrder(row: OrderRow, lines: LineRow[]): Order {
  return {
    id: row.id,
    reference: row.reference,
    eventId: row.event_id,
    status: row.status as OrderStatus,
    lines: lines.map(
      (line): OrderLine => ({
        categoryId: line.category_id,
        categoryName: line.category_name,
        quantity: line.quantity,
        admitsPerUnit: line.admits_per_unit,
        unitPrice: toMoney(line.unit_price_minor, row.currency),
        lineTotal: toMoney(line.line_total_minor, row.currency),
      }),
    ),
    guest: {
      fullName: row.full_name,
      email: row.email,
      phone: row.phone,
      phoneDisplay: row.phone_display,
      partyName: row.party_name,
    },
    total: toMoney(row.total_minor, row.currency),
    totalIsFinal: row.total_is_final,
    method: (row.method as PaymentMethod | null) ?? null,
    createdAt: row.created_at.toISOString(),
    holdExpiresAt: iso(row.hold_expires_at),
    paidAt: iso(row.paid_at),
    submissionId: row.submission_id,
  }
}

function toTicket(row: TicketRow): Ticket {
  return {
    id: row.id,
    serial: row.serial,
    orderId: row.order_id,
    eventId: row.event_id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    admits: row.admits,
    admitted: row.admitted,
    status: row.status as TicketStatus,
    issuedAt: row.issued_at.toISOString(),
    qrPayload: row.qr_payload,
  }
}

function toAdmission(row: AdmissionRow): AdmissionRecord {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    eventId: row.event_id,
    count: row.count,
    admittedAt: row.admitted_at.toISOString(),
    gateId: row.gate_id,
    operator: row.operator,
    staffAccountId: row.staff_account_id,
    offline: row.offline,
  }
}

/** Postgres error codes this adapter reads rather than guesses at. */
const UNIQUE_VIOLATION = '23505'
const CHECK_VIOLATION = '23514'

function pgCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

function constraintName(error: unknown): string | null {
  if (error && typeof error === 'object' && 'constraint' in error) {
    const name = (error as { constraint?: unknown }).constraint
    if (typeof name === 'string') return name
  }
  return null
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

export interface PostgresStoreOptions {
  pool: Pool
  /**
   * The catalogue, for seeding the event and category rows.
   *
   * ticket_orders.event_id is a foreign key, so the event has to exist before
   * an order can. Rather than require a separate seeding step before the first
   * sale — which is a step somebody forgets, on the day — the adapter upserts
   * the event and its categories from the approved catalogue on the order path.
   *
   * The code is therefore authoritative for the December 19 event, which is
   * what the migration's own comment says. When NJS later wants capacities
   * managed in the database instead, that direction reverses and this option
   * goes away.
   */
  event: () => TicketedEvent
  /** Operational logging only: never a name, an email, a reference or a secret. */
  log?: (entry: Record<string, unknown>) => void
}

export interface PostgresTicketingStore extends TicketingStore {
  /** Closes the pool. For tests and for a graceful shutdown. */
  end(): Promise<void>
}

export function createPostgresStore(options: PostgresStoreOptions): PostgresTicketingStore {
  const { pool } = options
  const log = options.log ?? (() => {})

  /** Runs `work` in one transaction, rolling back on any throw. */
  async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect()
    try {
      await client.query('begin')
      const result = await work(client)
      await client.query('commit')
      return result
    } catch (error) {
      // Best effort: if the connection itself is gone, the rollback fails too
      // and the original error is the one worth reporting.
      try {
        await client.query('rollback')
      } catch {
        /* the transaction is already lost */
      }
      throw error
    } finally {
      client.release()
    }
  }

  async function seedEvent(client: PoolClient, event: TicketedEvent): Promise<void> {
    await client.query(
      `insert into ticket_events (id, slug, name, date_iso, sales_status)
       values ($1, $2, $3, $4, $5)
       on conflict (id) do update
         set slug = excluded.slug,
             name = excluded.name,
             date_iso = excluded.date_iso,
             sales_status = excluded.sales_status`,
      [event.id, event.slug, event.name, event.dateIso, event.salesStatus],
    )
    for (const category of event.categories) {
      await client.query(
        `insert into ticket_categories
           (id, event_id, name, admits, price_minor, currency, capacity, rank)
         values ($1, $2, $3, $4, $5, 'NGN', $6, $7)
         on conflict (event_id, id) do update
           set name = excluded.name,
               admits = excluded.admits,
               price_minor = excluded.price_minor,
               capacity = excluded.capacity,
               rank = excluded.rank`,
        [
          category.id,
          event.id,
          category.name,
          category.admits,
          category.price === null ? null : category.price.minor,
          category.capacity,
          category.rank,
        ],
      )
    }
  }

  async function readOrder(client: PoolClient | Pool, row: OrderRow): Promise<Order> {
    const lines = await client.query<LineRow>(
      `select * from ticket_order_lines where order_id = $1 order by category_id`,
      [row.id],
    )
    return toOrder(row, lines.rows)
  }

  async function orderByColumn(column: 'id' | 'reference', value: string): Promise<Order | null> {
    const found = await pool.query<OrderRow>(
      `select * from ticket_orders where ${column} = $1`,
      [value],
    )
    const row = found.rows[0]
    if (!row) return null
    const lines = await pool.query<LineRow>(
      `select * from ticket_order_lines where order_id = $1 order by category_id`,
      [row.id],
    )
    return toOrder(row, lines.rows)
  }

  return {
    async end() {
      await pool.end()
    },

    // ── Orders ──────────────────────────────────────────────────────────────

    /**
     * Creates an order and allocates its capacity in ONE transaction.
     *
     * The allocation is a guarded increment per line. If it would oversell, the
     * CHECK constraint refuses the whole transaction, so the order does not
     * exist and the capacity is untouched — there is no partial order.
     */
    async createOrder(
      input: CreateOrderInput,
      capacityByCategory: Record<string, number>,
    ): Promise<Result<{ order: Order; duplicate: boolean }>> {
      const { order } = input

      // Return lapsed holds first, in its own transaction, so an event does not
      // read as sold out because of orders nobody is going to pay for. Done
      // before the order transaction rather than inside it: the sweep touches
      // many rows and holding those locks for the length of a purchase would
      // make two simultaneous purchases contend on unrelated orders.
      await pool.query('select release_lapsed_ticket_holds($1)', [order.createdAt])

      try {
        return await transaction(async (client) => {
          await seedEvent(client, options.event())

          // Idempotency: the same submission is the same order, and must not be
          // a second claim on capacity. Checked inside the transaction so two
          // simultaneous double-clicks cannot both get past it — the unique
          // index on submission_id is the backstop, handled below.
          const seen = await client.query<OrderRow>(
            `select * from ticket_orders where submission_id = $1`,
            [order.submissionId],
          )
          const existing = seen.rows[0]
          if (existing) {
            return ok({ order: await readOrder(client, existing), duplicate: true })
          }

          // ── Allocate ────────────────────────────────────────────────────
          for (const line of order.lines) {
            const capacity = capacityByCategory[line.categoryId]
            if (capacity === undefined) {
              return fail<{ order: Order; duplicate: boolean }>(
                'CAPACITY_NOT_SET',
                'Ticket availability for this event has not been confirmed yet.',
              )
            }

            // Seed the counter row on first use, from the approved catalogue.
            await client.query(
              `insert into ticket_capacity (event_id, category_id, capacity, allocated)
               values ($1, $2, $3, 0) on conflict (event_id, category_id) do nothing`,
              [order.eventId, line.categoryId, capacity],
            )

            // One statement: test and increment. `capacity = $4` keeps the
            // counter in step with the catalogue, and the CHECK still refuses
            // an allocation that would exceed it — including the case where a
            // capacity was lowered below what is already sold, which refuses
            // every further order and is the correct, visible outcome.
            const allocated = await client.query<{ allocated: number; capacity: number }>(
              `update ticket_capacity
                  set allocated = allocated + $3, capacity = $4
                where event_id = $1 and category_id = $2
                  and allocated + $3 <= $4
                returning allocated, capacity`,
              [order.eventId, line.categoryId, line.quantity, capacity],
            )

            if (allocated.rowCount === 0) {
              // The guard refused. Report how many remain, read in the same
              // transaction so the number is not already stale.
              const current = await client.query<{ allocated: number; capacity: number }>(
                `select allocated, capacity from ticket_capacity
                  where event_id = $1 and category_id = $2`,
                [order.eventId, line.categoryId],
              )
              const row = current.rows[0]
              const remaining = row ? Math.max(0, capacity - row.allocated) : 0
              if (remaining === 0) {
                return fail<{ order: Order; duplicate: boolean }>(
                  'SOLD_OUT',
                  `${line.categoryName} is no longer available.`,
                )
              }
              return fail<{ order: Order; duplicate: boolean }>(
                'INSUFFICIENT_CAPACITY',
                `Only ${remaining} of ${line.categoryName} ${remaining === 1 ? 'remains' : 'remain'}.`,
              )
            }
          }

          // ── Write the order ─────────────────────────────────────────────
          const inserted = await client.query<OrderRow>(
            `insert into ticket_orders
               (id, reference, event_id, status, full_name, email, phone, phone_display,
                party_name, total_minor, currency, total_is_final, method, submission_id,
                created_at, hold_expires_at, paid_at)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
             returning *`,
            [
              order.id,
              order.reference,
              order.eventId,
              order.status,
              order.guest.fullName,
              order.guest.email,
              order.guest.phone,
              order.guest.phoneDisplay,
              order.guest.partyName,
              order.total.minor,
              order.total.currency,
              order.totalIsFinal,
              order.method,
              order.submissionId,
              order.createdAt,
              order.holdExpiresAt,
              order.paidAt,
            ],
          )

          for (const line of order.lines) {
            await client.query(
              `insert into ticket_order_lines
                 (order_id, category_id, category_name, admits_per_unit, quantity,
                  unit_price_minor, line_total_minor)
               values ($1,$2,$3,$4,$5,$6,$7)`,
              [
                order.id,
                line.categoryId,
                line.categoryName,
                line.admitsPerUnit,
                line.quantity,
                line.unitPrice.minor,
                line.lineTotal.minor,
              ],
            )
          }

          return ok({ order: await readOrder(client, inserted.rows[0]!), duplicate: false })
        })
      } catch (error) {
        const code = pgCode(error)

        // Two simultaneous submissions of the same form. One committed; this
        // one is the same order, not a second one.
        if (code === UNIQUE_VIOLATION) {
          const already = await orderByColumn('id', order.id)
          const bySubmission =
            already ??
            (await pool
              .query<OrderRow>(`select * from ticket_orders where submission_id = $1`, [
                order.submissionId,
              ])
              .then(async (r) => (r.rows[0] ? await readOrder(pool as never, r.rows[0]) : null)))
          if (bySubmission) return ok({ order: bySubmission, duplicate: true })
        }

        // The constraint refused where the guard did not. That means the guard
        // and the constraint disagree, which is a bug worth shouting about —
        // but the guest still gets a refusal rather than an oversold ticket.
        if (code === CHECK_VIOLATION && constraintName(error) === 'ticket_capacity_not_oversold') {
          log({ event: 'ticketing_capacity_constraint_caught', note: 'guard disagreed' })
          return fail('SOLD_OUT', 'Those tickets are no longer available.')
        }

        throw error
      }
    },

    async getOrderById(id: string): Promise<Order | null> {
      return orderByColumn('id', id)
    },

    async getOrderByReference(reference: string): Promise<Order | null> {
      return orderByColumn('reference', reference.trim().toUpperCase())
    },

    /**
     * Compare-and-set, and release capacity where the new status no longer
     * holds any.
     *
     * Both in one transaction, because a status change that releases capacity
     * and a decrement that does not happen would leave the event permanently
     * reading as fuller than it is.
     */
    async transitionOrder(
      orderId: string,
      expectedFrom: readonly OrderStatus[],
      to: OrderStatus,
      patch?: { paidAt?: string; method?: PaymentMethod; holdExpiresAt?: string | null },
    ): Promise<Order | null> {
      return transaction(async (client) => {
        const updated = await client.query<OrderRow>(
          `update ticket_orders
              set status = $3,
                  paid_at = coalesce($4, paid_at),
                  method = coalesce($5, method),
                  hold_expires_at = case when $6 then $7 else hold_expires_at end
            where id = $1 and status = any($2::text[])
            returning *`,
          [
            orderId,
            expectedFrom as unknown as string[],
            to,
            patch?.paidAt ?? null,
            patch?.method ?? null,
            patch !== undefined && patch.holdExpiresAt !== undefined,
            patch?.holdExpiresAt ?? null,
          ],
        )
        const row = updated.rows[0]
        if (!row) return null

        const heldBefore = expectedFrom.some((status) => holdsCapacity(status))
        if (heldBefore && !holdsCapacity(to)) {
          await releaseCapacity(client, orderId)
        }

        return readOrder(client, row)
      })
    },

    async expireLapsedHolds(now: string): Promise<number> {
      const result = await pool.query<{ released: number }>(
        'select release_lapsed_ticket_holds($1) as released',
        [now],
      )
      return Number(result.rows[0]?.released ?? 0)
    },

    async allocatedUnits(query: AllocationQuery): Promise<number> {
      const result = await pool.query<{ allocated: number }>(
        `select allocated from ticket_capacity where event_id = $1 and category_id = $2`,
        [query.eventId, query.categoryId],
      )
      return Number(result.rows[0]?.allocated ?? 0)
    },

    // ── Payments ────────────────────────────────────────────────────────────

    /**
     * Records a payment event, ignoring one already recorded.
     *
     * `on conflict do nothing` on (provider, provider_ref) IS the whole of
     * duplicate-webhook handling. Paystack retries; a retry must insert nothing
     * and report itself as a duplicate so the caller does not process it twice.
     */
    async recordPaymentEvent(event: PaymentEventRecord): Promise<{ duplicate: boolean }> {
      const result = await pool.query(
        `insert into ticket_payment_events
           (id, order_id, provider, provider_ref, transaction_ref, kind,
            amount_minor, currency, detail, recorded_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (provider, provider_ref) do nothing`,
        [
          event.id,
          event.orderId,
          event.provider,
          event.providerRef,
          event.transactionRef,
          event.kind,
          event.amount === null ? null : event.amount.minor,
          event.amount === null ? null : event.amount.currency,
          event.detail,
          event.recordedAt,
        ],
      )
      return { duplicate: result.rowCount === 0 }
    },

    async paymentEventsFor(orderId: string): Promise<PaymentEventRecord[]> {
      const result = await pool.query<{
        id: string
        order_id: string
        provider: string
        provider_ref: string
        transaction_ref: string | null
        kind: string
        amount_minor: string | null
        currency: string | null
        detail: string | null
        recorded_at: Date
      }>(
        `select * from ticket_payment_events where order_id = $1 order by recorded_at, id`,
        [orderId],
      )
      return result.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        providerRef: row.provider_ref,
        transactionRef: row.transaction_ref,
        provider: row.provider,
        kind: row.kind,
        amount: row.amount_minor === null ? null : toMoney(row.amount_minor, row.currency ?? 'NGN'),
        recordedAt: row.recorded_at.toISOString(),
        detail: row.detail,
      }))
    },

    async declareTransfer(declaration: TransferDeclaration): Promise<void> {
      await pool.query(
        `insert into ticket_transfer_declarations
           (order_id, declared_minor, currency, declared_reference, declared_at)
         values ($1,$2,$3,$4,$5)
         on conflict (order_id) do update
           set declared_minor = excluded.declared_minor,
               declared_reference = excluded.declared_reference,
               declared_at = excluded.declared_at`,
        [
          declaration.orderId,
          declaration.declaredAmount.minor,
          declaration.declaredAmount.currency,
          declaration.declaredReference,
          declaration.declaredAt,
        ],
      )
    },

    async transferDeclarationFor(orderId: string): Promise<TransferDeclaration | null> {
      const result = await pool.query<{
        order_id: string
        declared_minor: string
        currency: string
        declared_reference: string | null
        declared_at: Date
      }>(`select * from ticket_transfer_declarations where order_id = $1`, [orderId])
      const row = result.rows[0]
      if (!row) return null
      return {
        orderId: row.order_id,
        declaredAmount: toMoney(row.declared_minor, row.currency),
        declaredReference: row.declared_reference,
        declaredAt: row.declared_at.toISOString(),
      }
    },

    /**
     * Records what Accounts found on the statement.
     *
     * bank_reference is unique, so the same statement line cannot verify two
     * orders. A conflict is therefore not an error to swallow: it means either
     * this exact verification is being entered twice, or somebody is about to
     * pay for two orders with one transfer.
     */
    async verifyTransfer(input: VerifyTransferInput): Promise<void> {
      await pool.query(
        `insert into ticket_transfer_verifications
           (order_id, verified_by, confirmed_minor, currency, bank_reference, verified_at,
            staff_account_id)
         values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (order_id) do nothing`,
        [
          input.orderId,
          input.verifiedBy,
          input.confirmedAmount.minor,
          input.confirmedAmount.currency,
          input.bankReference,
          input.verifiedAt,
          input.staffAccountId ?? null,
        ],
      )
    },

    // ── Tickets ─────────────────────────────────────────────────────────────

    /**
     * Stores tickets for an order, once.
     *
     * The order row is locked first, so two fulfilment attempts for the same
     * order serialise and the second sees the first's tickets rather than
     * inserting a duplicate set. A `select` outside a transaction would not:
     * both would find no tickets and both would insert.
     */
    async saveTickets(
      orderId: string,
      tickets: Ticket[],
    ): Promise<{ duplicate: boolean; tickets: Ticket[] }> {
      return transaction(async (client) => {
        await client.query(`select id from ticket_orders where id = $1 for update`, [orderId])

        const existing = await client.query<TicketRow>(
          `select * from tickets where order_id = $1 order by serial`,
          [orderId],
        )
        if (existing.rows.length > 0) {
          return { duplicate: true, tickets: existing.rows.map(toTicket) }
        }

        const saved: Ticket[] = []
        for (const ticket of tickets) {
          const inserted = await client.query<TicketRow>(
            `insert into tickets
               (id, serial, order_id, event_id, category_id, category_name,
                admits, admitted, status, issued_at, qr_payload)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
             returning *`,
            [
              ticket.id,
              ticket.serial,
              ticket.orderId,
              ticket.eventId,
              ticket.categoryId,
              ticket.categoryName,
              ticket.admits,
              ticket.admitted,
              ticket.status,
              ticket.issuedAt,
              ticket.qrPayload,
            ],
          )
          saved.push(toTicket(inserted.rows[0]!))
        }
        return { duplicate: false, tickets: saved }
      })
    },

    async ticketsForOrder(orderId: string): Promise<Ticket[]> {
      const result = await pool.query<TicketRow>(
        `select * from tickets where order_id = $1 order by serial`,
        [orderId],
      )
      return result.rows.map(toTicket)
    },

    async getTicketBySerial(serial: string): Promise<Ticket | null> {
      const result = await pool.query<TicketRow>(`select * from tickets where serial = $1`, [
        serial.trim().toUpperCase(),
      ])
      const row = result.rows[0]
      return row ? toTicket(row) : null
    },

    async voidTicketsForOrder(orderId: string): Promise<number> {
      const result = await pool.query(
        `update tickets set status = 'void' where order_id = $1 and status <> 'void'`,
        [orderId],
      )
      return result.rowCount ?? 0
    },

    // ── Admissions ──────────────────────────────────────────────────────────

    /**
     * Admits `count` people against a ticket, atomically.
     *
     * The guarded update is the duplicate-scan defence. Two gates scanning the
     * same code at the same moment both issue this statement; the second blocks
     * on the row lock, re-evaluates `admitted + $n <= admits` against the
     * committed new value, matches no rows, and is refused.
     *
     * The admission row is inserted in the SAME transaction, so a refused scan
     * leaves no audit entry and a successful one cannot be lost.
     */
    async admit(input: AdmitInput): Promise<Result<{ ticket: Ticket; admission: AdmissionRecord }>> {
      if (input.count <= 0) {
        return fail('INVALID_QUANTITY', 'Admit at least one guest.')
      }

      return transaction(async (client) => {
        const updated = await client.query<TicketRow>(
          `update tickets
              set admitted = admitted + $2,
                  status = case when admitted + $2 >= admits then 'fully_admitted' else 'valid' end
            where id = $1
              and status <> 'void'
              and admitted + $2 <= admits
            returning *`,
          [input.ticketId, input.count],
        )

        const row = updated.rows[0]
        if (!row) {
          // Work out which refusal it is, from the row as it stands.
          const current = await client.query<TicketRow>(`select * from tickets where id = $1`, [
            input.ticketId,
          ])
          const ticket = current.rows[0]
          if (!ticket) return fail('TICKET_NOT_FOUND', 'That ticket could not be found.')
          if (ticket.status === 'void') {
            return fail('TICKET_VOID', 'That ticket has been withdrawn and does not admit.')
          }
          const remaining = ticket.admits - ticket.admitted
          if (remaining <= 0) {
            return fail(
              ticket.admits === 1 ? 'TICKET_ALREADY_REDEEMED' : 'TICKET_FULLY_ADMITTED',
              ticket.admits === 1
                ? 'That ticket has already been used.'
                : 'Every admission on that ticket has been used.',
            )
          }
          return fail(
            'TICKET_FULLY_ADMITTED',
            `Only ${remaining} of that ticket's ${ticket.admits} admissions ${remaining === 1 ? 'remains' : 'remain'}.`,
          )
        }

        const admission = await client.query<AdmissionRow>(
          `insert into ticket_admissions
             (ticket_id, event_id, count, admitted_at, gate_id, operator, offline, staff_account_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8)
           returning *`,
          [
            row.id,
            row.event_id,
            input.count,
            input.admittedAt,
            input.gateId,
            input.operator,
            input.offline,
            input.staffAccountId ?? null,
          ],
        )

        return ok({ ticket: toTicket(row), admission: toAdmission(admission.rows[0]!) })
      })
    },

    async admissionsForTicket(ticketId: string): Promise<AdmissionRecord[]> {
      const result = await pool.query<AdmissionRow>(
        `select * from ticket_admissions where ticket_id = $1 order by admitted_at, id`,
        [ticketId],
      )
      return result.rows.map(toAdmission)
    },

    async admissionsForEvent(eventId: string): Promise<AdmissionRecord[]> {
      const result = await pool.query<AdmissionRow>(
        `select * from ticket_admissions where event_id = $1 order by admitted_at, id`,
        [eventId],
      )
      return result.rows.map(toAdmission)
    },

    // ── Reports ─────────────────────────────────────────────────────────────

    async ordersForEvent(eventId: string): Promise<Order[]> {
      const orders = await pool.query<OrderRow>(
        `select * from ticket_orders where event_id = $1 order by created_at, id`,
        [eventId],
      )
      if (orders.rows.length === 0) return []

      // One query for every line, rather than one per order: an event with a
      // thousand orders would otherwise be a thousand round trips, and this is
      // the query the dashboard runs.
      const lines = await pool.query<LineRow>(
        `select l.* from ticket_order_lines l
           join ticket_orders o on o.id = l.order_id
          where o.event_id = $1
          order by l.category_id`,
        [eventId],
      )
      const byOrder = new Map<string, LineRow[]>()
      for (const line of lines.rows) {
        const bucket = byOrder.get(line.order_id)
        if (bucket) bucket.push(line)
        else byOrder.set(line.order_id, [line])
      }

      return orders.rows.map((row) => toOrder(row, byOrder.get(row.id) ?? []))
    },
  }
}

function holdsCapacity(status: OrderStatus): boolean {
  return CAPACITY_HOLDING_STATUSES.indexOf(status) !== -1
}

/**
 * Returns an order's units to the capacity counter.
 *
 * Clamped at zero by `greatest`, which is not defensive decoration: without it
 * a double release — a cancellation racing a hold sweep — would drive the
 * counter negative, and a negative counter reads as free capacity that does not
 * exist. Clamping turns the worst case into "slightly too full", which turns
 * away a guest rather than overselling one.
 */
async function releaseCapacity(client: PoolClient, orderId: string): Promise<void> {
  await client.query(
    `update ticket_capacity c
        set allocated = greatest(0, c.allocated - l.units)
       from (
         select category_id, sum(quantity)::integer as units
           from ticket_order_lines
          where order_id = $1
          group by category_id
       ) l
      where c.category_id = l.category_id
        and c.event_id = (select event_id from ticket_orders where id = $1)`,
    [orderId],
  )
}
