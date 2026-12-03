// The browser-safe view of the ticketing domain.
//
// The event page is server-rendered and hands a plain object to a client
// component. These are the shapes of that object. Nothing here imports the
// store, the payment provider or node:crypto, so none of that can be dragged
// into a browser bundle by an accidental import.
//
// Amounts cross as integer minor units, not formatted strings, so the client
// can total a selection without re-deriving a price — and the server recomputes
// the total from its own catalogue when the order is placed, so what the client
// shows is a courtesy, never an input.

export interface CategoryView {
  id: string
  name: string
  summary: string
  admits: number
  /** Minor units, or null where NJS has not approved a price. */
  priceMinor: number | null
  currency: string
  /** Remaining units, or null where capacity is unknown. */
  available: number | null
  /** The most this order may take of this category. */
  maxPerOrder: number
  benefits: readonly string[]
}

export interface EventView {
  slug: string
  name: string
  tagline: string
  description: string
  dateDisplay: string
  timeDisplay: string
  venueName: string
  venueLines: readonly string[]
  salesStatus: 'announced' | 'on-sale' | 'sold-out' | 'closed'
  categories: CategoryView[]
  /** True where displayed amounts are indicative placeholders. */
  amountsIndicative: boolean
  /** True where an order may actually be placed. */
  canOrder: boolean
  /** Which payment provider is wired up, for the prototype banner. */
  paymentProviderLabel: string
  /** Minutes a card hold lasts. */
  holdMinutes: number
  /** Hours a declared transfer waits for Accounts. */
  transferHoldHours: number
  /** Null until NJS supplies the company account. The UI must not invent one. */
  bankAccount: { bankName: string; accountName: string; accountNumber: string } | null
  transferNote: string
}

/** The response from POST /api/ticketing/orders. */
export interface OrderResponse {
  ok: boolean
  reference?: string
  status?: string
  totalMinor?: number
  currency?: string
  totalIsFinal?: boolean
  method?: string
  holdExpiresAt?: string | null
  checkoutUrl?: string | null
  duplicate?: boolean
  code?: string
  message?: string
  errors?: Record<string, string>
}

/** Formats minor units for display in the browser. Mirrors formatMoney. */
export function formatMinor(minor: number, currency = 'NGN'): string {
  const symbol = currency === 'NGN' ? '₦' : ''
  const major = minor / 100
  const hasKobo = minor % 100 !== 0
  return `${symbol}${major.toLocaleString('en-NG', {
    minimumFractionDigits: hasKobo ? 2 : 0,
    maximumFractionDigits: hasKobo ? 2 : 0,
  })}`
}
