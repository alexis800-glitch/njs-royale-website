// The payment boundary.
//
// =========================================================================
// THE RULE THIS FILE EXISTS TO ENFORCE
// =========================================================================
//
// THE CLIENT NEVER ASSERTS AN OUTCOME.
//
// A browser may say what it wants to do — start a payment for this order — and
// may never say what happened. There is no shape in this file a browser could
// post to make an order paid. The server decides, by asking the provider
// directly or by verifying a signed webhook, and it checks the amount against
// its own copy of the order rather than against anything it was sent.
//
// This is not a theoretical concern. Paystack's hosted checkout redirects the
// guest back to a callback URL on success, and that redirect is attacker
// controlled: anyone can visit the callback with any reference. A system that
// treats arriving at the callback as proof of payment can be made to issue free
// tickets by typing a URL. So the callback here does one thing — it asks
// Paystack what actually happened.
//
// =========================================================================
// CARD DATA
// =========================================================================
//
// No type here has a field for a card number, an expiry entered by a guest, or
// a security code, and none ever should. Collection belongs on the provider's
// hosted checkout page, so raw card data never touches an NJS server, an NJS
// log or this repository — which is also what keeps PCI DSS scope at the
// lightest level (SAQ A). A test asserts no forbidden field name exists here.
//
// =========================================================================
// PAYMENT SCREENSHOTS
// =========================================================================
//
// A screenshot is not a payment and is never treated as one. The bank-transfer
// flow has a `declare` step that records what the guest says they sent, and a
// separate `verify` step that only Accounts can perform against the actual
// statement. The order sits in `awaiting_verification` in between, and no
// ticket is issued from a declaration. This is written into the type names on
// purpose: there is no function called confirmTransfer that a hurried person
// could reach for.

import type { Money, Result } from './types.ts'

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface CreateSessionInput {
  /** The order's own reference, used as the provider reference so the two reconcile. */
  orderReference: string
  /**
   * The amount to charge, read from the server's copy of the order.
   *
   * Never from a request body. The parameter exists so this module does not
   * reach into storage itself, not so a caller may choose a number.
   */
  amount: Money
  /** Where the provider returns the guest. Must be an NJS origin. */
  callbackUrl: string
  /** For the provider's receipt, and for matching a payment to a guest. */
  guestEmail: string
  /** Shown on the provider's checkout page. */
  description: string
}

export interface PaymentSession {
  provider: string
  providerRef: string
  /** Where to send the guest. */
  checkoutUrl: string
  /** ISO instant after which the session should not be used. */
  expiresAt: string
  amount: Money
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export type PaymentStatus =
  /** The provider has not reached a decision. */
  | 'pending'
  /** Money taken. */
  | 'succeeded'
  /** Declined or errored. */
  | 'failed'
  /** The guest left without paying. */
  | 'abandoned'

/**
 * What a provider says about a payment.
 *
 * `amount` is what the PROVIDER reports, not what we expect. The caller
 * compares the two; this type deliberately does not pretend they are the same
 * thing, because a payment of the wrong amount is a real event that has to be
 * detectable rather than normalised away.
 *
 * It is the amount the transaction was FOR, whatever became of it, so a
 * declined attempt still reports one and the audit record keeps it. It is never
 * a claim that money moved: `status` says that, and every adapter must agree on
 * this, because a caller that had to remember which adapter nulls the amount on
 * failure would eventually forget. Null means the provider did not say, or said
 * something we will not read as naira.
 */
export interface PaymentVerification {
  providerRef: string
  status: PaymentStatus
  amount: Money | null
  /**
   * The provider's own identifier for this event, for idempotency.
   *
   * For a verification call it is the transaction id; for a webhook it is the
   * event's id or, failing that, a digest of the delivery. Either way, seeing
   * the same one twice means the same thing happened twice.
   */
  eventId: string
  /** The provider's own status string, kept for the audit record. */
  rawStatus: string
}

export interface RefundRequest {
  providerRef: string
  amount: Money
  reason: string
}

export interface RefundOutcome {
  providerRef: string
  /** 'pending' where the provider processes refunds asynchronously, as most do. */
  status: 'pending' | 'succeeded' | 'failed'
  eventId: string
}

export interface PaymentProviderCapabilities {
  hostedCheckout: boolean
  webhooks: boolean
  refunds: boolean
  /** Whether the provider can be asked, on demand, what a reference's status is. */
  serverVerification: boolean
}

export interface PaymentProvider {
  readonly id: string
  /** Shown only in the prototype banner, never to a guest. */
  readonly label: string
  readonly capabilities: PaymentProviderCapabilities

  createSession(input: CreateSessionInput): Promise<Result<PaymentSession>>

  /**
   * Asks the provider what happened. The authoritative question.
   *
   * Called from the callback route and from any reconciliation job. Never
   * replaced by reading a query parameter.
   */
  verify(providerRef: string): Promise<Result<PaymentVerification>>

  /**
   * Authenticates and parses a webhook delivery.
   *
   * Takes the RAW body, not a parsed object: a signature covers exact bytes, and
   * JSON.parse followed by JSON.stringify does not reproduce them. Any provider
   * adapter that accepts a parsed body cannot verify a signature properly.
   */
  parseWebhook(rawBody: string, signature: string | null): Result<PaymentVerification>

  refund(request: RefundRequest): Promise<Result<RefundOutcome>>
}

/**
 * A provider that refuses everything, with a clear reason.
 *
 * Used where no provider is configured. It exists so that an unconfigured
 * deployment fails honestly at the point of payment rather than appearing to
 * work and losing the order.
 */
export const NO_PAYMENT_PROVIDER: PaymentProvider = {
  id: 'none',
  label: 'No payment provider configured',
  capabilities: {
    hostedCheckout: false,
    webhooks: false,
    refunds: false,
    serverVerification: false,
  },
  async createSession() {
    return refusal()
  },
  async verify() {
    return refusal()
  },
  parseWebhook() {
    return refusal()
  },
  async refund() {
    return refusal()
  },
}

function refusal<T>(): Result<T> {
  return {
    ok: false,
    error: {
      code: 'PAYMENT_PROVIDER_UNAVAILABLE',
      message: 'Card payment is not available at the moment. Please try again shortly.',
    },
  }
}

// ---------------------------------------------------------------------------
// Bank transfer
// ---------------------------------------------------------------------------

/**
 * The NJS company account a transfer is sent to.
 *
 * Deliberately NOT filled in. NJS has not supplied the account for this
 * project, and inventing one would be worse than useless: a guest would send
 * money into the void. The interface reads `BANK_ACCOUNT === null` and tells the
 * guest the details will be sent to them, rather than printing a fabricated
 * number. A test asserts this is null until NJS supplies it in a reviewed
 * commit.
 */
export const BANK_ACCOUNT: BankAccount | null = null

export interface BankAccount {
  bankName: string
  accountName: string
  accountNumber: string
}

/**
 * Why a transfer cannot be self-verified, written down where it will be read.
 *
 * A guest can declare any amount and attach any image. Neither is evidence. The
 * only evidence is the money arriving in the NJS account, which only Accounts
 * can see. So the flow is: declare, then wait, then a human verifies against the
 * statement, and only then are tickets issued.
 */
export const TRANSFER_VERIFICATION_NOTE =
  'A transfer is confirmed by NJS Accounts against the company bank statement. A screenshot or a reference number is not confirmation, and tickets are issued only once the funds are seen.'
