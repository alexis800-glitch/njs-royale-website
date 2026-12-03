import { TICKETING_ENABLED } from '@/lib/ticketing/config'
import { resolveStaff } from '@/lib/ticketing/auth'
import { staffDirectory } from '@/lib/ticketing/server'
import { verifyTransfer } from '@/lib/ticketing/service'
import { can } from '@/lib/ticketing/roles'
import { serviceDeps } from '@/lib/ticketing/server'
import {
  bucketKey,
  clientIp,
  failureResponse,
  json,
  rateLimit,
  readJsonBody,
  tooManyRequests,
} from '@/lib/ticketing/http'

// Bank-transfer verification. Finance only.
//
// This is the route that turns "the guest says they sent it" into "NJS has the
// money". It takes the amount Accounts actually found and the bank's own
// statement reference, and the service checks that amount against the order
// rather than assuming it matches — a short payment must not issue a full set
// of tickets.
//
// There is deliberately no endpoint anywhere that accepts a screenshot, a
// proof-of-payment upload, or a guest-supplied confirmation. A declaration is
// recorded when the order is placed and is never, on its own, payment.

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
    return json(401, { ok: false, code: 'NOT_PERMITTED', message: 'Sign in to verify a transfer.' })
  }
  if (!can(staff.role, 'transfer:verify')) {
    return json(403, {
      ok: false,
      code: 'NOT_PERMITTED',
      message: 'Only Finance may confirm a bank transfer.',
    })
  }

  const ip = clientIp(request)
  const limit = rateLimit(bucketKey('transfers', ip))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const body = await readJsonBody(request)
  if (!body.ok) return body.response

  const reference = typeof body.value.reference === 'string' ? body.value.reference.trim() : ''
  const bankReference = typeof body.value.bankReference === 'string' ? body.value.bankReference.trim() : ''
  const confirmedAmountMinor = Number(body.value.confirmedAmountMinor)

  if (!reference) return json(400, { ok: false, message: 'Enter the order reference.' })
  if (!bankReference) return json(400, { ok: false, message: 'Enter the bank’s transaction reference.' })
  if (!Number.isInteger(confirmedAmountMinor) || confirmedAmountMinor < 0) {
    return json(400, { ok: false, message: 'Enter the amount received, in kobo.' })
  }

  const result = await verifyTransfer(
    {
      reference,
      verifiedBy: staff.operator,
      staffAccountId: staff.accountId,
      confirmedAmountMinor,
      bankReference,
    },
    serviceDeps(),
  )
  if (!result.ok) return failureResponse(result)

  return json(200, {
    ok: true,
    reference: result.value.order.reference,
    status: result.value.order.status,
    ticketsIssued: result.value.tickets.length,
    duplicate: result.value.duplicate,
  })
}
