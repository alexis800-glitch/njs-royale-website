// The ticketing domain, as types.
//
// Written once so that the event page, the API routes, the gate interface and
// the reports all describe the same thing. Money is the part most worth reading
// carefully: it is integer minor units throughout, never a float, because
// 0.1 + 0.2 !== 0.3 and a reconciliation report that is a kobo out is a report
// nobody trusts.

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

/**
 * Every fallible operation returns one of these rather than throwing.
 *
 * A thrown error crossing an API boundary becomes a 500 with no useful body;
 * an explicit failure carries a code the interface can render and a message a
 * guest can read.
 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: TicketingError }

export interface TicketingError {
  code: ErrorCode
  /** Safe to show a guest. Never contains an internal detail or an identifier. */
  message: string
}

export type ErrorCode =
  | 'TICKETING_DISABLED'
  | 'EVENT_NOT_FOUND'
  | 'CATEGORY_NOT_FOUND'
  | 'PRICE_NOT_SET'
  | 'CAPACITY_NOT_SET'
  | 'SOLD_OUT'
  | 'INSUFFICIENT_CAPACITY'
  | 'INVALID_QUANTITY'
  | 'INVALID_GUEST_DETAILS'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_EXPIRED'
  | 'ORDER_ALREADY_PAID'
  | 'ORDER_NOT_PAYABLE'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_NOT_VERIFIED'
  | 'PAYMENT_PROVIDER_UNAVAILABLE'
  | 'LIVE_PAYMENTS_NOT_AUTHORISED'
  | 'TRANSFER_NOT_VERIFIED'
  | 'TICKET_NOT_FOUND'
  | 'TICKET_INVALID_SIGNATURE'
  | 'TICKET_ALREADY_REDEEMED'
  | 'TICKET_FULLY_ADMITTED'
  | 'TICKET_VOID'
  | 'TICKET_WRONG_EVENT'
  /** Central verification could not be reached, so no admission was recorded. */
  | 'GATE_UNREACHABLE'
  /** Admitting without central verification is not permitted. See D13. */
  | 'OFFLINE_ADMISSION_NOT_PERMITTED'
  | 'NOT_PERMITTED'
  | 'RATE_LIMITED'
  | 'STORAGE_UNAVAILABLE'

export function ok<T>(value: T): Result<T> {
  return { ok: true, value }
}

export function fail<T>(code: ErrorCode, message: string): Result<T> {
  return { ok: false, error: { code, message } }
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/** The only currency NJS sells in today. Kept as a type so a second one is additive. */
export type Currency = 'NGN'

/**
 * An amount in minor units — kobo for NGN. Always an integer.
 *
 * There is no `Money` class and no decimal library: a plain integer plus a
 * currency is enough, and keeping it plain means it serialises over JSON
 * without a custom reviver.
 */
export interface Money {
  minor: number
  currency: Currency
}

export function money(minor: number, currency: Currency = 'NGN'): Money {
  if (!Number.isInteger(minor)) {
    throw new Error(`Money must be an integer in minor units, received ${minor}`)
  }
  return { minor, currency }
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) {
    throw new Error(`Cannot add ${a.currency} to ${b.currency}`)
  }
  return { minor: a.minor + b.minor, currency: a.currency }
}

export function multiplyMoney(a: Money, factor: number): Money {
  if (!Number.isInteger(factor)) {
    throw new Error(`Quantity must be an integer, received ${factor}`)
  }
  return { minor: a.minor * factor, currency: a.currency }
}

export const ZERO_NGN: Money = { minor: 0, currency: 'NGN' }

/**
 * Format for display: NGN 25,000 rather than 2500000.
 *
 * Whole units only when there is no kobo component, because Nigerian prices are
 * quoted in whole naira and a trailing `.00` reads like a foreign website.
 */
export function formatMoney(amount: Money): string {
  const major = amount.minor / 100
  const hasKobo = amount.minor % 100 !== 0
  const formatted = major.toLocaleString('en-NG', {
    minimumFractionDigits: hasKobo ? 2 : 0,
    maximumFractionDigits: hasKobo ? 2 : 0,
  })
  return `${SYMBOL[amount.currency]}${formatted}`
}

const SYMBOL: Record<Currency, string> = { NGN: '₦' }

// ---------------------------------------------------------------------------
// Events and categories
// ---------------------------------------------------------------------------

/**
 * One sellable occasion.
 *
 * The December 19 opening is the first, and the shape is deliberately general
 * so that a rooftop evening, a restaurant sitting, a swimming-academy term, a
 * cinema screening or any other resort experience is a new row rather than a
 * new engine. See docs/ticketing-architecture.md for how the later experiences
 * map onto this.
 */
export interface TicketedEvent {
  id: string
  /** URL segment: /events/<slug>. */
  slug: string
  name: string
  /** One line beneath the name. */
  tagline: string
  /** Longer description for the page. */
  description: string
  /** ISO date, in the resort's own day. */
  dateIso: string
  /** How the date is written for guests. Spelled out rather than derived, so it never reads oddly. */
  dateDisplay: string
  /** Free text, because an opening runs to midnight rather than to a tidy hour. */
  timeDisplay: string
  venueName: string
  /** Address lines, from lib/location.ts where it is the resort itself. */
  venueLines: readonly string[]
  categories: TicketCategory[]
  /** Whether this event may currently accept orders. */
  salesStatus: SalesStatus
}

export type SalesStatus =
  /** Announced; orders cannot be placed yet. Prices and capacities unapproved. */
  | 'announced'
  /** Orders accepted. */
  | 'on-sale'
  /** All capacity allocated. */
  | 'sold-out'
  /** Sales deliberately stopped. */
  | 'closed'

export interface TicketCategory {
  id: string
  /** 'Regular', 'VIP', 'Table for 6'. */
  name: string
  /** One sentence beneath the name. */
  summary: string
  /**
   * How many people one unit of this category admits.
   *
   * 1 for Regular and VIP; 6 for Table for 6. This is the field that makes a
   * table work without a separate code path: the gate counts admissions
   * against it, so a party of six may arrive together or in twos.
   */
  admits: number
  /**
   * The price of one unit, or null where NJS has not approved one.
   *
   * Null is the committed state today. Nothing may invent a number to fill it,
   * and no order can be placed against a null price: priceFor() refuses, and a
   * test asserts that the approved catalogue carries no amounts.
   */
  price: Money | null
  /**
   * How many units exist, or null where NJS has not set a capacity.
   *
   * Null means unknown, which is NOT the same as unlimited: an order against a
   * null capacity is refused rather than accepted, because overselling an
   * unknown capacity is the one failure a guest cannot be apologised out of.
   */
  capacity: number | null
  /** Approved benefits. Empty until Marketing confirms them; never invented. */
  benefits: readonly string[]
  /** Display order on the page, low to high. */
  rank: number
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

/**
 * The order lifecycle.
 *
 *   draft                 built in the browser, nothing allocated
 *   pending_payment       capacity held, awaiting a card payment
 *   awaiting_verification a bank transfer was declared, Accounts must check it
 *   paid                  payment verified by the server, never by the guest
 *   fulfilled             tickets issued and delivered
 *   expired               the hold lapsed, capacity returned
 *   cancelled             withdrawn before payment
 *   refunded              paid, then returned; tickets voided
 *
 * `paid` and `fulfilled` are separate on purpose. Issuing tickets can fail —
 * an email bounces, a signing key is missing — and a guest who has paid must
 * never be left in a state that reads as unpaid because delivery broke.
 */
export type OrderStatus =
  | 'draft'
  | 'pending_payment'
  | 'awaiting_verification'
  | 'paid'
  | 'fulfilled'
  | 'expired'
  | 'cancelled'
  | 'refunded'

/** Statuses from which no further transition is expected. */
export const TERMINAL_ORDER_STATUSES: readonly OrderStatus[] = [
  'fulfilled',
  'expired',
  'cancelled',
  'refunded',
]

/** Statuses that hold capacity away from other guests. */
export const CAPACITY_HOLDING_STATUSES: readonly OrderStatus[] = [
  'pending_payment',
  'awaiting_verification',
  'paid',
  'fulfilled',
]

export interface OrderLine {
  categoryId: string
  /** Snapshot of the name as it was when ordered, so a later rename cannot rewrite history. */
  categoryName: string
  quantity: number
  /** Admissions one unit grants, snapshotted for the same reason. */
  admitsPerUnit: number
  /** Unit price at the time of ordering. Never re-read from the catalogue afterwards. */
  unitPrice: Money
  /** unitPrice x quantity. */
  lineTotal: Money
}

export interface GuestDetails {
  fullName: string
  /** Normalised: trimmed, lowercased. */
  email: string
  /** Normalised: digits with country code. */
  phone: string
  /** As the guest typed it, for calling them back. */
  phoneDisplay: string
  /** Optional, and free text: a company, a party name, nothing. */
  partyName: string | null
}

export type PaymentMethod =
  /** Paystack hosted checkout. */
  | 'paystack'
  /** Direct transfer to the NJS company account, verified by Accounts. */
  | 'bank-transfer'

export interface Order {
  id: string
  /** The guest-facing reference: NJS-D19-7F3K2P. Unique, unguessable, readable aloud. */
  reference: string
  eventId: string
  status: OrderStatus
  lines: OrderLine[]
  guest: GuestDetails
  /** Sum of the line totals. Computed on the server, never accepted from a browser. */
  total: Money
  /**
   * What the guest will be charged, labelled honestly.
   *
   * Taxes, service charges, VAT treatment and processing fees are unconfirmed,
   * so a total is presented as the ticket subtotal rather than as a final
   * payable amount. The same caution the booking prototype applies to rooms.
   */
  totalIsFinal: boolean
  method: PaymentMethod | null
  /** ISO instant. */
  createdAt: string
  /** ISO instant at which an unpaid hold lapses. */
  holdExpiresAt: string | null
  /** ISO instant at which payment was verified. */
  paidAt: string | null
  /** Idempotency key supplied by the browser, one per form instance. */
  submissionId: string
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

export type TicketStatus =
  /** Issued and admitting. */
  | 'valid'
  /** Every admission on it has been used. */
  | 'fully_admitted'
  /** Withdrawn — refunded, cancelled, or reissued. Never admits. */
  | 'void'

export interface Ticket {
  id: string
  /** Guest-facing, printed under the QR code. */
  serial: string
  orderId: string
  eventId: string
  categoryId: string
  categoryName: string
  /** Total admissions this ticket grants: 1 for Regular and VIP, 6 for a table. */
  admits: number
  /** Admissions already used. Never exceeds `admits`. */
  admitted: number
  status: TicketStatus
  /** ISO instant. */
  issuedAt: string
  /**
   * The signed payload the QR code encodes.
   *
   * Held so a ticket can be re-rendered without re-signing, and so a signing
   * key rotation is detectable rather than silent.
   */
  qrPayload: string
}

/** One admission, appended and never updated. The audit trail for the gate. */
export interface AdmissionRecord {
  id: string
  ticketId: string
  eventId: string
  /** How many people this scan admitted. 1 unless a table party is admitted together. */
  count: number
  /** ISO instant, as recorded by the server. */
  admittedAt: string
  /** Which gate device or staff account recorded it. */
  gateId: string
  /** The staff account that scanned, as a readable label. */
  operator: string
  /**
   * The staff account id, where the scan was made by a named account.
   *
   * Null under the preview's shared role keys, which is the whole problem D7
   * exists to fix: a shared key cannot answer "who let this person in".
   */
  staffAccountId: string | null
  /**
   * True where the scan happened offline and was reconciled later.
   *
   * Kept visible because an offline admission carries a real risk that the same
   * ticket was admitted at a second gate in the same window. See
   * docs/ticketing-architecture.md.
   */
  offline: boolean
}
