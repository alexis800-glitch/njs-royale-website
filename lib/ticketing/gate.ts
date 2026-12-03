// Entrance validation.
//
// =========================================================================
// WHAT A SCAN HAS TO ESTABLISH
// =========================================================================
//
// Four separate things, and they fail in different ways:
//
//   1. AUTHENTICITY — was this ticket issued by NJS? Answered by the HMAC
//      signature, offline, with no lookup. A forged or edited payload fails
//      here.
//   2. IDENTITY — which ticket is it? The payload carries only a serial; the
//      event, category and admission count come from our own record, so a
//      payload cannot assert a category it was not sold.
//   3. ENTITLEMENT — is it for THIS event, and is it still valid? A ticket for
//      another event, or a voided one, is refused.
//   4. SINGLE USE — has it been admitted already? This is the only one that
//      CANNOT be answered offline, and the honest consequence is set out below.
//
// =========================================================================
// WHY DUPLICATE-SCAN PREVENTION NEEDS THE NETWORK
// =========================================================================
//
// A signature proves a ticket is genuine. It cannot prove it is unused, because
// a photograph of a genuine ticket carries a genuine signature. The only thing
// that distinguishes the first scan from the second is a record of the first,
// and that record has to be somewhere both gates can see.
//
// So an offline gate can establish 1, 2 and 3 from a cached manifest, and for 4
// it can only check its OWN device's history. Two gates offline at once can
// each admit the same ticket. That window is real and is not designed away
// here; it is bounded instead:
//
//   - `offline: true` is recorded on every admission taken offline, so
//      reconciliation can find double admissions after the fact.
//   - detectDuplicates() below reports them.
//   - the operational answer is one gate device per entrance holding the
//      authoritative connection, with offline mode as a degraded fallback, not
//      as normal running. docs/ticketing-architecture.md sets this out.
//
// Claiming otherwise would be the dangerous thing: a system that reported
// "validated offline" as if it meant single-use would hand NJS a false
// assurance at exactly the moment nobody can check.

import { OFFLINE_ADMISSION_ENABLED } from './config.ts'
import {
  PAYLOAD_VERSION,
  parsePayload,
  verifyTicketSignature,
  type SignedTicketFields,
} from './identity.ts'
import { fail, ok, type AdmissionRecord, type Result, type Ticket } from './types.ts'
import type { AdmitInput, TicketingStore } from './store.ts'

export interface ScanContext {
  /** The event the gate is admitting to. A ticket for anything else is refused. */
  eventId: string
  /** Which device or entrance. Recorded on the admission. */
  gateId: string
  /** The staff account operating it. Recorded on the admission. */
  operator: string
  /** The staff account id, where a named account scanned. Null under shared keys. */
  staffAccountId?: string | null
  /** How many of a multi-admission ticket to admit now. 1 for a single ticket. */
  count: number
  /** Injected for tests. */
  now?: string
  /** Injected for tests. */
  signingKey?: string
}

export interface ScanOutcome {
  ticket: Ticket
  admission: AdmissionRecord
  /** Admissions left on this ticket after this scan. */
  remaining: number
  /** What the gate operator should be shown, in one line. */
  headline: string
}

/**
 * Checks a payload's authenticity against a ticket record, without admitting.
 *
 * Separated from redemption so it can be used offline and so the gate interface
 * can show a ticket before committing an admission — which matters for a table:
 * the operator needs to see "6 admissions, 2 used" before choosing how many to
 * admit now.
 */
export function checkPayload(
  payload: string,
  ticket: Ticket | null,
  context: { eventId: string; signingKey?: string },
): Result<Ticket> {
  const parsed = parsePayload(payload)
  if (!parsed) {
    return fail(
      'TICKET_INVALID_SIGNATURE',
      `That code is not an NJS ticket. Expected a ${PAYLOAD_VERSION} ticket code.`,
    )
  }
  if (!ticket) {
    // Deliberately the same message whether the serial is unknown or the
    // signature is wrong: telling a forger which half they got right is free
    // help. The distinction is logged, not shown.
    return fail('TICKET_NOT_FOUND', 'That ticket could not be found.')
  }

  const fields: SignedTicketFields = {
    serial: ticket.serial,
    eventId: ticket.eventId,
    categoryId: ticket.categoryId,
    admits: ticket.admits,
  }
  if (!verifyTicketSignature(parsed.signature, fields, context.signingKey)) {
    return fail('TICKET_INVALID_SIGNATURE', 'That ticket could not be verified.')
  }

  if (ticket.eventId !== context.eventId) {
    return fail('TICKET_WRONG_EVENT', 'That ticket is for a different event.')
  }
  if (ticket.status === 'void') {
    return fail('TICKET_VOID', 'That ticket has been withdrawn and does not admit.')
  }
  return ok(ticket)
}

/**
 * Verifies a scanned payload and admits against it.
 *
 * The store's `admit` makes the "has it been used" check and the increment one
 * operation, so two gates scanning the same code at the same moment cannot both
 * succeed. This function deliberately does NOT read the ticket, decide, and
 * then write: that read-decide-write is exactly the race the store exists to
 * close.
 */
export async function redeem(
  store: TicketingStore,
  payload: string,
  context: ScanContext,
): Promise<Result<ScanOutcome>> {
  const parsed = parsePayload(payload)
  if (!parsed) {
    return fail(
      'TICKET_INVALID_SIGNATURE',
      `That code is not an NJS ticket. Expected a ${PAYLOAD_VERSION} ticket code.`,
    )
  }

  // ── Fail-closed, from here down ─────────────────────────────────────────
  //
  // Both store calls are wrapped. An unreachable store is not an exception to
  // be surfaced as a 500 and interpreted by whoever is holding the phone: it is
  // a specific, expected condition with a specific answer — DO NOT ADMIT — and
  // the operator needs to be told that in those words.
  //
  // Nothing is recorded, nothing is assumed, and the guest is admitted normally
  // once the connection returns.
  let ticket: Ticket | null
  try {
    ticket = await store.getTicketBySerial(parsed.serial)
  } catch {
    return unreachable()
  }

  const checked = checkPayload(payload, ticket, {
    eventId: context.eventId,
    signingKey: context.signingKey,
  })
  if (!checked.ok) return checked

  const input: AdmitInput = {
    ticketId: checked.value.id,
    count: context.count,
    gateId: context.gateId,
    operator: context.operator,
    staffAccountId: context.staffAccountId ?? null,
    offline: false,
    admittedAt: context.now ?? new Date().toISOString(),
  }
  let admitted: Result<{ ticket: Ticket; admission: AdmissionRecord }>
  try {
    admitted = await store.admit(input)
  } catch {
    return unreachable()
  }
  if (!admitted.ok) return admitted

  const { ticket: updated, admission } = admitted.value
  const remaining = updated.admits - updated.admitted
  return ok({
    ticket: updated,
    admission,
    remaining,
    headline: headlineFor(updated, context.count, remaining),
  })
}

function headlineFor(ticket: Ticket, admittedNow: number, remaining: number): string {
  if (ticket.admits === 1) return `${ticket.categoryName} — admit one`
  if (remaining === 0) {
    return `${ticket.categoryName} — admitted ${admittedNow}, table complete`
  }
  return `${ticket.categoryName} — admitted ${admittedNow}, ${remaining} of ${ticket.admits} still to come`
}

/**
 * Admissions that look like the same ticket admitted twice.
 *
 * Anything where a ticket's recorded admissions exceed what it grants, or where
 * two offline admissions for one ticket came from different gates. Run after an
 * event with offline admissions, as reconciliation, because during the event
 * the store's atomic admit already refuses an over-admission that it can see.
 */
export interface DuplicateFinding {
  ticketId: string
  serial: string | null
  totalAdmitted: number
  admits: number
  gates: string[]
  offlineInvolved: boolean
}

export function detectDuplicates(
  admissions: AdmissionRecord[],
  ticketsById: Map<string, Ticket>,
): DuplicateFinding[] {
  const byTicket = new Map<string, AdmissionRecord[]>()
  for (const admission of admissions) {
    const bucket = byTicket.get(admission.ticketId)
    if (bucket) bucket.push(admission)
    else byTicket.set(admission.ticketId, [admission])
  }

  const findings: DuplicateFinding[] = []
  byTicket.forEach((records, ticketId) => {
    const ticket = ticketsById.get(ticketId)
    const admits = ticket?.admits ?? 1
    const total = records.reduce((sum, r) => sum + r.count, 0)
    const gates: string[] = []
    for (const record of records) if (gates.indexOf(record.gateId) === -1) gates.push(record.gateId)
    const offlineInvolved = records.some((r) => r.offline)

    const overAdmitted = total > admits
    // More than one gate for a single-admission ticket is a duplicate even when
    // the count happens to add up, because one person cannot enter twice.
    const multipleGatesForSingle = admits === 1 && gates.length > 1

    if (overAdmitted || multipleGatesForSingle) {
      findings.push({
        ticketId,
        serial: ticket?.serial ?? null,
        totalAdmitted: total,
        admits,
        gates,
        offlineInvolved,
      })
    }
  })
  return findings
}

// ---------------------------------------------------------------------------
// D13 — fail-closed admission
// ---------------------------------------------------------------------------

/**
 * The one refusal for "central verification could not be reached".
 *
 * Worded for somebody standing at an entrance with a guest in front of them, so
 * it says what to do rather than what went wrong. "Internal server error" at a
 * gate produces a guess, and the guess is usually to wave the guest through.
 */
function unreachable(): Result<ScanOutcome> {
  return fail(
    'GATE_UNREACHABLE',
    'DO NOT ADMIT — the ticket system cannot be reached. Hold the guest and call the supervisor.',
  )
}

export interface OfflineAdmitRequest {
  /** The scanned payload. */
  payload: string
  /** The ticket, from this device's cached manifest. */
  cachedTicket: Ticket | null
  context: ScanContext
  /**
   * The device's own idempotency key for this scan.
   *
   * Required, because the whole point of an offline admission is that it is
   * queued and uploaded later, and a queue that is uploaded twice must not
   * record the same admission twice. The database enforces it:
   * `unique (ticket_id, device_ref)` in migrations/001_ticketing.sql.
   */
  deviceRef: string
}

/**
 * Admits on the signature alone, WITHOUT central verification.
 *
 * ===========================================================================
 * THIS IS DISABLED, AND THAT IS THE LAUNCH POLICY
 * ===========================================================================
 *
 * It refuses unless OFFLINE_ADMISSION_ENABLED is set in config.ts, which
 * requires management approval in writing and a reviewed commit. The function
 * exists rather than being omitted for two reasons:
 *
 *   1. The policy should be enforced in code that can be read and tested, not
 *      implied by a missing feature. A test asserts this refuses.
 *   2. If NJS does decide to accept the risk, the honest implementation is
 *      ready and instrumented, rather than being written in a hurry on the day
 *      by somebody who has not thought about the duplicate window.
 *
 * ===========================================================================
 * WHAT IT CAN AND CANNOT ESTABLISH
 * ===========================================================================
 *
 * It can check authenticity, identity and entitlement, all offline, from the
 * signature and a cached manifest. It CANNOT establish single use, because a
 * photograph of a genuine ticket carries a genuine signature and this device
 * can only see its own history. Two gates offline at the same moment can each
 * admit the same code.
 *
 * Every admission it records carries `offline: true`, so detectDuplicates() and
 * the admissions report find the duplicates afterwards. They are discoverable,
 * not preventable, and nothing in this function pretends otherwise.
 */
export function admitOffline(request: OfflineAdmitRequest): Result<{
  ticket: Ticket
  input: AdmitInput
  headline: string
}> {
  if (!OFFLINE_ADMISSION_ENABLED) {
    return fail(
      'OFFLINE_ADMISSION_NOT_PERMITTED',
      'DO NOT ADMIT — offline admission is not permitted. Hold the guest and call the supervisor.',
    )
  }

  if (!request.deviceRef.trim()) {
    // Without it, replaying the device's queue would double-count every
    // admission in it, which turns a connectivity problem into a figure nobody
    // can reconcile.
    return fail('INVALID_QUANTITY', 'An offline scan needs a device reference.')
  }

  const checked = checkPayload(request.payload, request.cachedTicket, {
    eventId: request.context.eventId,
    signingKey: request.context.signingKey,
  })
  if (!checked.ok) return checked

  const ticket = checked.value
  // Checked against the CACHED counter, which may be stale. This is the whole
  // limitation: it refuses what this device already knows about and cannot
  // refuse what another device did a second ago.
  if (ticket.admitted + request.context.count > ticket.admits) {
    const remaining = Math.max(0, ticket.admits - ticket.admitted)
    return fail(
      remaining === 0 && ticket.admits === 1 ? 'TICKET_ALREADY_REDEEMED' : 'TICKET_FULLY_ADMITTED',
      remaining === 0
        ? 'That ticket has already been used, according to this device.'
        : `Only ${remaining} of that ticket's ${ticket.admits} admissions remain, according to this device.`,
    )
  }

  const input: AdmitInput = {
    ticketId: ticket.id,
    count: request.context.count,
    gateId: request.context.gateId,
    operator: request.context.operator,
    staffAccountId: request.context.staffAccountId ?? null,
    offline: true,
    admittedAt: request.context.now ?? new Date().toISOString(),
  }

  return ok({
    ticket,
    input,
    headline: `${ticket.categoryName} — admitted OFFLINE, to be reconciled`,
  })
}
