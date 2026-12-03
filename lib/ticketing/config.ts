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

// ---------------------------------------------------------------------------
// D7 — staff identity
// ---------------------------------------------------------------------------

/**
 * Whether a named staff account is the ONLY way to act as staff.
 *
 * False today, because no accounts have been provisioned and flipping this
 * with an empty staff table would lock NJS out of its own dashboard. While it
 * is false, the per-role shared keys in the environment still work, and that
 * is a known, named deficiency rather than an oversight: a shared key cannot
 * say which member of entrance staff scanned a ticket, cannot be revoked for
 * one person, and cannot be rotated without telling everybody at once.
 *
 * Flipping it to true refuses every shared key outright. That is the intended
 * end state for the live event, and the order of work is:
 *
 *   1. apply migrations/002_staff_accounts.sql (needs approval — D16, D7)
 *   2. create one account per named member of staff
 *   3. have each of them sign in once, on the device they will use
 *   4. set this to true in a reviewed commit
 *   5. delete the TICKETING_STAFF_KEY_* variables from the environment
 *
 * Deliberately a constant and not an environment variable, for the same reason
 * as LIVE_PAYMENTS_AUTHORISED: which authentication mechanism is in force
 * should not be one dashboard typo away from changing.
 */
export const NAMED_STAFF_ACCOUNTS_REQUIRED = false

/** How long a staff session lasts before it has to be re-established. */
export const STAFF_SESSION_HOURS = 12

/**
 * Failed sign-ins before an account is locked, and for how long.
 *
 * A gate passphrase typed on a phone at an entrance is guessable by anybody who
 * gets hold of the device, so the limit is low and the lock is long enough to
 * make guessing useless while still being shorter than a shift.
 */
export const STAFF_MAX_FAILED_ATTEMPTS = 5
export const STAFF_LOCK_MINUTES = 15

// ---------------------------------------------------------------------------
// D13 — entrance operation
// ---------------------------------------------------------------------------

/**
 * FAIL-CLOSED. A ticket cannot be admitted when central verification is
 * unreachable.
 *
 * This is the launch policy, and it is the safe one. A signature proves a
 * ticket is genuine; it cannot prove it is unused, because a photograph of a
 * genuine ticket carries a genuine signature. The only thing separating the
 * first scan from the second is a record of the first, and that record has to
 * be somewhere every gate can see. So admitting on the signature alone means
 * accepting that two gates can each admit the same ticket.
 *
 * With this false, that cannot happen: an unreachable store refuses the
 * admission and the guest waits. The cost is a queue at the door during an
 * outage, which is why §4 of docs/ticketing-gate-operations.md sets out the
 * backup connectivity NJS needs so that an outage is brief.
 *
 * Setting it to true requires MANAGEMENT APPROVAL IN WRITING and a reviewed
 * commit, not an environment variable — because the risk it accepts is a
 * commercial one (people inside who did not pay), not a technical one, and the
 * person accepting it should be the person who owns that risk.
 */
export const OFFLINE_ADMISSION_ENABLED = false
