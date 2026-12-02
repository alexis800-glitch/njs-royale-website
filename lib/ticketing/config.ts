// The gates.
//
// Four independent switches stand between this prototype and a real ticket
// sale. They live together, in one file, so that going live is a deliberate,
// reviewable change rather than a side effect of something else.
//
// All four default to the safe position, and the master switch is derived from
// the environment rather than from a variable someone can set by mistake: on
// Vercel's production target ticketing is off, full stop, and no environment
// variable can turn it on. The same mechanism keeps the invitation proof routes
// off production (PROOFS_ENABLED in lib/firstLook.ts), so this is the house
// pattern rather than a new one.

/**
 * Master switch. False on the production deployment, always.
 *
 * VERCEL_ENV is a system variable Vercel sets on every build ('production',
 * 'preview' or 'development'); it is unset locally, so local development and
 * preview deployments get the prototype and the public website does not.
 *
 * Deliberately NOT `process.env.TICKETING_ENABLED === 'true'`: a feature that
 * can take money must not be one typo in a dashboard away from being live.
 *
 * NOTE ON STATIC PRERENDERING: for a statically prerendered page this value is
 * baked in AT BUILD TIME, not read per request. Verify a gate by *building*
 * with the variable set, never by starting a build that was made without it.
 */
export const TICKETING_ENABLED = process.env.VERCEL_ENV !== 'production'

/**
 * Whether prices may be shown at all.
 *
 * Marketing has not approved prices, capacities or benefits. Until they do,
 * every guest-facing surface says so rather than showing a number. This is a
 * separate switch from TICKETING_ENABLED because the two decisions are
 * genuinely separate: the journey can be demonstrable long before a price is
 * signed off, and a signed-off price does not by itself mean sales are open.
 */
export const PRICES_APPROVED = false

/**
 * Whether indicative placeholder amounts may stand in for unapproved prices.
 *
 * Only ever true off production, and every amount rendered under it carries a
 * visible label saying it is not an NJS price. This exists so the
 * payment-to-ticket journey can be exercised end to end; it is not a way to
 * publish a price early. See lib/ticketing/catalogue.ts.
 */
export const SHOW_INDICATIVE_AMOUNTS = TICKETING_ENABLED && !PRICES_APPROVED

/**
 * Which payment provider to use. Only 'mock' is implemented.
 *
 * 'paystack' resolves to an adapter that refuses every call unless test
 * credentials are present, and that can never be constructed with a live
 * secret key. No merchant account is activated and no live key exists in this
 * repository or in any environment it reads.
 */
export type PaymentProviderId = 'mock' | 'paystack'

export const PAYMENT_PROVIDER: PaymentProviderId =
  process.env.TICKETING_PAYMENT_PROVIDER === 'paystack' ? 'paystack' : 'mock'

/**
 * Hard refusal of live payment processing, independent of the provider id.
 *
 * Even with a Paystack adapter selected and credentials present, a key that is
 * not a test key is rejected. Activating live payments therefore requires
 * changing this constant in a reviewed commit, not setting an environment
 * variable.
 */
export const LIVE_PAYMENTS_AUTHORISED = false

/** How long a guest has to complete payment before the held capacity returns. */
export const ORDER_HOLD_MINUTES = 20

/**
 * How long a declared bank transfer waits for Accounts to verify it before the
 * held capacity returns. Far longer than a card payment, because a transfer
 * reaches the account on the bank's schedule and a human then checks it.
 *
 * Not resort policy: a working default for the prototype, to be confirmed.
 */
export const TRANSFER_HOLD_HOURS = 48

/** Journey limits. Interface limits, not resort policy — capacities are unapproved. */
export const LIMITS = {
  /** Most units of any one category in a single order. */
  maxPerCategory: 10,
  /** Most units across the whole order. */
  maxPerOrder: 20,
} as const
