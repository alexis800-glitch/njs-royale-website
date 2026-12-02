import { TICKETING_ENABLED } from '@/lib/ticketing/config'
import { resolveStaff } from '@/lib/ticketing/auth'
import { OPENING_EVENT_ID } from '@/lib/ticketing/catalogue'
import { checkPayload, redeem } from '@/lib/ticketing/gate'
import { can } from '@/lib/ticketing/roles'
import { staffDirectory, ticketingStore } from '@/lib/ticketing/server'
import { parsePayload } from '@/lib/ticketing/identity'
import {
  bucketKey,
  clientIp,
  failureResponse,
  json,
  rateLimit,
  readJsonBody,
  tooManyRequests,
} from '@/lib/ticketing/http'

// Entrance validation.
//
// Two actions, deliberately separate:
//
//   check   verify a code and report what the ticket is, WITHOUT admitting.
//           The operator needs this for a Table for 6: they must see "6
//           admissions, 2 used" before deciding how many to admit now.
//   admit   verify and record an admission, atomically.
//
// A single endpoint that did both would mean every look-up consumed an
// admission, which at a gate means an accidental double-tap turns a party of
// six away.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }

  const staff = await resolveStaff(request, {
    directory: staffDirectory(),
    now: () => new Date(),
  })
  if (!staff) {
    return json(401, { ok: false, code: 'NOT_PERMITTED', message: 'Sign in to scan tickets.' })
  }

  const ip = clientIp(request)
  const limit = rateLimit(bucketKey('gate', ip))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const body = await readJsonBody(request)
  if (!body.ok) return body.response

  const action = body.value.action === 'admit' ? 'admit' : 'check'
  const permission = action === 'admit' ? 'gate:admit' : 'gate:scan'
  if (!can(staff.role, permission)) {
    return json(403, { ok: false, code: 'NOT_PERMITTED', message: 'Your role cannot do that.' })
  }

  const payload = typeof body.value.payload === 'string' ? body.value.payload : ''
  if (!payload) {
    return json(400, { ok: false, message: 'Scan a ticket code.' })
  }

  const gateId = typeof body.value.gateId === 'string' && body.value.gateId.trim()
    ? body.value.gateId.trim().slice(0, 40)
    : 'gate-1'

  const store = ticketingStore()

  if (action === 'check') {
    const parsed = parsePayload(payload)
    const ticket = parsed ? await store.getTicketBySerial(parsed.serial) : null
    const checked = checkPayload(payload, ticket, { eventId: OPENING_EVENT_ID })
    if (!checked.ok) return failureResponse(checked)
    const found = checked.value
    return json(200, {
      ok: true,
      action: 'check',
      serial: found.serial,
      category: found.categoryName,
      admits: found.admits,
      admitted: found.admitted,
      remaining: found.admits - found.admitted,
      status: found.status,
    })
  }

  const count = Number(body.value.count ?? 1)
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    return json(400, { ok: false, message: 'Admit between 1 and 20 guests.' })
  }

  const outcome = await redeem(store, payload, {
    eventId: OPENING_EVENT_ID,
    gateId,
    operator: staff.operator,
    // The account id, where a named account scanned. Null under the shared-key
    // preview, which is the gap D7 closes: an admission recorded against a
    // role cannot answer "who let this person in".
    staffAccountId: staff.accountId,
    count,
  })
  if (!outcome.ok) return failureResponse(outcome)

  return json(200, {
    ok: true,
    action: 'admit',
    serial: outcome.value.ticket.serial,
    category: outcome.value.ticket.categoryName,
    admits: outcome.value.ticket.admits,
    admitted: outcome.value.ticket.admitted,
    remaining: outcome.value.remaining,
    headline: outcome.value.headline,
  })
}
