// The storage boundary.
//
// =========================================================================
// WHY THIS IS AN INTERFACE AND WHY IT MATTERS MORE THAN USUAL
// =========================================================================
//
// The Aiosell booking prototype could keep its drafts in memory because Aiosell
// would be the authoritative store: if a draft were lost to a cold start, the
// guest saw "quote expired" and started again, and nothing was oversold.
//
// Ticketing is not like that. NJS owns the inventory. There is no upstream
// system holding the truth about how many VIP tickets exist, so this store IS
// the truth, and three of the brief's requirements are impossible without it
// being transactional and durable:
//
//   OVERSELLING. Two guests buying the last ticket at the same moment must not
//   both succeed. That requires a check and an allocation in ONE serialisable
//   transaction. An in-memory counter cannot do it: Vercel runs many instances,
//   each with its own memory, and each would happily sell the same last ticket.
//
//   DUPLICATE SCANS. A ticket admitted at gate A must be refused at gate B a
//   second later. The two scans hit different instances, so the decision has to
//   be made in one place, atomically.
//
//   RECONCILIATION. Finance has to agree a bank statement against orders
//   months later. That is durable storage by definition.
//
// So the in-memory adapter in memoryStore.ts is a development and test fixture,
// honestly labelled, and the Postgres adapter is a prerequisite for any real
// sale. The migration is written and reviewable in migrations/001_ticketing.sql
// but has NOT been applied to any database: that needs approval.
//
// Every method is async even where the memory adapter answers synchronously, so
// that swapping in Postgres is not an API change.

import type {
  AdmissionRecord,
  Money,
  Order,
  OrderStatus,
  PaymentMethod,
  Result,
  Ticket,
} from './types.ts'

/** What a payment attempt recorded against an order, for audit and idempotency. */
export interface PaymentEventRecord {
  id: string
  orderId: string
  /**
   * Unique per DELIVERED EVENT. The idempotency key, with `provider`.
   *
   * Deliberately NOT the transaction reference. Several events share one
   * transaction — a session is initialised, then it succeeds, then perhaps it
   * is refunded — so keying on the transaction makes the second and third
   * collide with the first and be discarded as duplicates. That is not a
   * hypothetical: it silently swallowed every `succeeded` audit record here,
   * which in turn left refunds unable to find the transaction to reverse.
   *
   * Use the provider's own event id where it has one, and otherwise a value
   * that includes the kind (`init:<ref>`, `BANK-<statement ref>`).
   */
  providerRef: string
  /**
   * The provider's transaction reference, for a later refund. NOT unique per
   * event, which is exactly why it is not the key above.
   */
  transactionRef: string | null
  provider: string
  /** 'initialised' | 'succeeded' | 'failed' | 'refunded' | 'declared' | 'verified' */
  kind: string
  /** The amount the provider reported, which must be checked against the order. */
  amount: Money | null
  /** ISO instant. */
  recordedAt: string
  /** Operational detail only. Never a card number, never a secret, never a full payload. */
  detail: string | null
}

export interface CreateOrderInput {
  order: Order
}

/** What a transfer declaration records. Never treated as payment. */
export interface TransferDeclaration {
  orderId: string
  /** What the guest says they sent. Unverified by definition. */
  declaredAmount: Money
  /** The guest's own description: the sending bank, the narration they used. */
  declaredReference: string | null
  declaredAt: string
}

export interface VerifyTransferInput {
  orderId: string
  /** The staff account that verified it. Recorded, because this is a human decision. */
  verifiedBy: string
  /** The staff account id, where one exists. See AdmitInput.staffAccountId. */
  staffAccountId?: string | null
  /** What Accounts actually found on the statement. */
  confirmedAmount: Money
  /** The bank's own transaction reference, from the statement. */
  bankReference: string
  verifiedAt: string
}

export interface AdmitInput {
  ticketId: string
  count: number
  gateId: string
  /**
   * Who scanned, as a human-readable label for the audit trail.
   *
   * Under the preview's shared role keys this is the role name, which is honest
   * and useless: it cannot tell you WHICH member of entrance staff let somebody
   * in. Under named staff accounts it is the person's username.
   */
  operator: string
  /**
   * The staff account that scanned, where one exists.
   *
   * Separate from `operator` because a username can be changed and a label can
   * be ambiguous, while an account id is the thing a later question — "who
   * admitted this ticket, and are they still employed here?" — needs to resolve
   * against. Null under shared keys, which is exactly the gap D7 closes.
   */
  staffAccountId?: string | null
  offline: boolean
  admittedAt: string
}

export interface AllocationQuery {
  eventId: string
  categoryId: string
}

export interface ReportRow {
  categoryId: string
  categoryName: string
  /** Units in orders that hold capacity. */
  allocated: number
  /** Units in orders that are paid or fulfilled. */
  sold: number
  /** Units in orders awaiting payment or verification. */
  pending: number
  /** Money against paid and fulfilled orders. */
  revenue: Money
  /** Money against orders awaiting payment or verification. */
  outstanding: Money
  /** Capacity, or null where NJS has not set one. */
  capacity: number | null
  /** capacity - allocated, or null where capacity is unknown. */
  available: number | null
  /** Admissions used against tickets for this category. */
  admitted: number
  /** Total admissions those tickets grant. */
  admissible: number
}

export interface TicketingStore {
  // ── Orders ────────────────────────────────────────────────────────────────

  /**
   * Creates an order, allocating capacity in the same transaction.
   *
   * `capacityByCategory` is passed in rather than read from the catalogue
   * inside the store, so that the store has no opinion about pricing or
   * approval and one less reason to change. The store's single job is to make
   * the check and the write atomic.
   *
   * Returns INSUFFICIENT_CAPACITY where the allocation would exceed capacity,
   * and does not create the order. Returns the existing order where
   * submissionId has been seen before, so a double-click is one order.
   */
  createOrder(
    input: CreateOrderInput,
    capacityByCategory: Record<string, number>,
  ): Promise<Result<{ order: Order; duplicate: boolean }>>

  getOrderById(id: string): Promise<Order | null>
  getOrderByReference(reference: string): Promise<Order | null>

  /**
   * Moves an order to a new status, only from an expected current status.
   *
   * `expectedFrom` is a compare-and-set: a webhook arriving twice, or two
   * webhooks arriving at once, must not both succeed in marking the order paid
   * and issuing two sets of tickets. Returns null where the order was not in
   * the expected status, which the caller reads as "somebody else got there".
   */
  transitionOrder(
    orderId: string,
    expectedFrom: readonly OrderStatus[],
    to: OrderStatus,
    patch?: { paidAt?: string; method?: PaymentMethod; holdExpiresAt?: string | null },
  ): Promise<Order | null>

  /**
   * Expires holds that lapsed before `now`, returning their capacity.
   *
   * Called from the order path rather than from a scheduler: there is no cron
   * in this prototype, and a lapsed hold only matters when somebody is trying
   * to buy. Documented as a limitation; a real deployment wants both.
   */
  expireLapsedHolds(now: string): Promise<number>

  /** Units currently allocated against a category by capacity-holding orders. */
  allocatedUnits(query: AllocationQuery): Promise<number>

  // ── Payments ──────────────────────────────────────────────────────────────

  /**
   * Records a payment event, ignoring one already recorded.
   *
   * Returns `duplicate: true` where this providerRef has been seen. This is
   * the whole of duplicate-webhook handling: Paystack retries, and a retry must
   * not be processed twice. Same `on conflict do nothing` shape the
   * registrations table already uses.
   */
  recordPaymentEvent(event: PaymentEventRecord): Promise<{ duplicate: boolean }>

  paymentEventsFor(orderId: string): Promise<PaymentEventRecord[]>

  declareTransfer(declaration: TransferDeclaration): Promise<void>
  transferDeclarationFor(orderId: string): Promise<TransferDeclaration | null>
  verifyTransfer(input: VerifyTransferInput): Promise<void>

  // ── Tickets ───────────────────────────────────────────────────────────────

  /**
   * Stores tickets for an order, ignoring the call if they already exist.
   *
   * Idempotent on orderId, so a retried fulfilment does not issue a second set
   * of tickets for the same order.
   */
  saveTickets(orderId: string, tickets: Ticket[]): Promise<{ duplicate: boolean; tickets: Ticket[] }>

  ticketsForOrder(orderId: string): Promise<Ticket[]>
  getTicketBySerial(serial: string): Promise<Ticket | null>
  voidTicketsForOrder(orderId: string): Promise<number>

  // ── Admissions ────────────────────────────────────────────────────────────

  /**
   * Admits `count` people against a ticket, atomically.
   *
   * The check that admitted + count <= admits and the increment are one
   * operation. Returns TICKET_FULLY_ADMITTED rather than over-admitting, and
   * that refusal is what stops a copied QR code walking a second party in.
   */
  admit(input: AdmitInput): Promise<Result<{ ticket: Ticket; admission: AdmissionRecord }>>

  admissionsForTicket(ticketId: string): Promise<AdmissionRecord[]>
  admissionsForEvent(eventId: string): Promise<AdmissionRecord[]>

  // ── Reports ───────────────────────────────────────────────────────────────

  ordersForEvent(eventId: string): Promise<Order[]>
}
