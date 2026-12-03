import { TICKETING_ENABLED } from '@/lib/ticketing/config'
import { resolveStaff } from '@/lib/ticketing/auth'
import { staffDirectory } from '@/lib/ticketing/server'
import { can } from '@/lib/ticketing/roles'
import { ticketingStore } from '@/lib/ticketing/server'
import { bucketKey, clientIp, json, rateLimit, tooManyRequests } from '@/lib/ticketing/http'

// Ticket look-up, for reprinting.
//
// =========================================================================
// WHY THIS IS TICKETING ADMINISTRATION ONLY, AND NOT 'ticket:read'
// =========================================================================
//
// It returns the signed QR payload, which IS the ticket. Anyone who can read a
// payload can present it at a gate.
//
// Entrance staff hold `ticket:read` — they need to see what a scanned ticket
// is. If this endpoint were gated on that permission, a member of entrance
// staff could type an order reference, read back its payload, and admit people
// who never presented a ticket. That is precisely the fraud an entrance
// console is supposed to make hard.
//
// So it is gated on `ticket:issue`, which only Ticketing Administration holds.
// It exists for a real need: a guest loses the email, telephones the resort,
// and somebody has to be able to send their ticket again.
//
// The reference is required and unguessable; this is not a listing endpoint,
// and there is deliberately no way to enumerate tickets through it.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }

  const staff = await resolveStaff(request, {
    directory: staffDirectory(),
    now: () => new Date(),
  })
  if (!staff) {
    return json(401, { ok: false, code: 'NOT_PERMITTED', message: 'Sign in to look up a ticket.' })
  }
  if (!can(staff.role, 'ticket:issue')) {
    return json(403, {
      ok: false,
      code: 'NOT_PERMITTED',
      message: 'Only Ticketing Administration may retrieve a ticket for reprinting.',
    })
  }

  const limit = rateLimit(bucketKey('tickets', clientIp(request)))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const reference = new URL(request.url).searchParams.get('reference')
  if (!reference) {
    return json(400, { ok: false, message: 'Give the order reference.' })
  }

  const store = ticketingStore()
  const order = await store.getOrderByReference(reference)
  if (!order) {
    return json(404, { ok: false, code: 'ORDER_NOT_FOUND', message: 'That order could not be found.' })
  }

  const tickets = await store.ticketsForOrder(order.id)
  return json(200, {
    ok: true,
    reference: order.reference,
    status: order.status,
    guestEmail: order.guest.email,
    tickets: tickets.map((ticket) => ({
      serial: ticket.serial,
      categoryName: ticket.categoryName,
      admits: ticket.admits,
      admitted: ticket.admitted,
      status: ticket.status,
      issuedAt: ticket.issuedAt,
      // The ticket itself. See the note above about who may read this.
      qrPayload: ticket.qrPayload,
    })),
  })
}
