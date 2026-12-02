import { TICKETING_ENABLED } from '@/lib/ticketing/config'
import { resolveStaff } from '@/lib/ticketing/auth'
import { staffDirectory } from '@/lib/ticketing/server'
import { OPENING_EVENT_SLUG, findEvent } from '@/lib/ticketing/catalogue'
import { can, permissionsFor } from '@/lib/ticketing/roles'
import { ticketingStore } from '@/lib/ticketing/server'
import {
  admissionsReport,
  outstandingPayments,
  reconciliation,
  salesReport,
} from '@/lib/ticketing/reports'
import { detectDuplicates } from '@/lib/ticketing/gate'
import { bucketKey, clientIp, json, rateLimit, tooManyRequests } from '@/lib/ticketing/http'
import type { Ticket } from '@/lib/ticketing/types'

// The reports endpoint behind the admin dashboard.
//
// =========================================================================
// THE ROLE DECIDES WHAT COMES BACK, NOT THE CLIENT
// =========================================================================
//
// Entrance staff must not be able to read revenue. So this route does not
// return a full payload and leave the dashboard to hide the parts a role may
// not see: a hidden field in a JSON response is a field anyone can read in the
// network tab. Each section is assembled only if the role carries the
// permission for it, and absent otherwise.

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
    return json(401, { ok: false, code: 'NOT_PERMITTED', message: 'Sign in to view reports.' })
  }

  const limit = rateLimit(bucketKey('reports', clientIp(request)))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const found = findEvent(OPENING_EVENT_SLUG)
  if (!found.ok) return json(404, { ok: false, message: 'Event not found.' })
  const event = found.value

  const store = ticketingStore()
  const now = new Date().toISOString()
  // Return lapsed holds before reporting, so availability is not understated by
  // orders nobody is going to pay for.
  await store.expireLapsedHolds(now)

  const orders = await store.ordersForEvent(event.id)
  const admissions = await store.admissionsForEvent(event.id)

  const ticketsByOrder = new Map<string, Ticket[]>()
  const allTickets: Ticket[] = []
  for (const order of orders) {
    const tickets = await store.ticketsForOrder(order.id)
    ticketsByOrder.set(order.id, tickets)
    for (const ticket of tickets) allTickets.push(ticket)
  }

  const body: Record<string, unknown> = {
    ok: true,
    role: staff.role,
    permissions: permissionsFor(staff.role),
    event: {
      name: event.name,
      dateDisplay: event.dateDisplay,
      salesStatus: event.salesStatus,
    },
  }

  if (can(staff.role, 'report:sales')) {
    const sales = salesReport(event, orders, allTickets, admissions)
    // Revenue is a financial figure. A role that may see sales counts but not
    // money gets the counts with the amounts stripped.
    const maySeeMoney = can(staff.role, 'report:finance')
    body.sales = {
      capacityIncomplete: sales.capacityIncomplete,
      rows: sales.rows.map((row) => ({
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        allocated: row.allocated,
        sold: row.sold,
        pending: row.pending,
        capacity: row.capacity,
        available: row.available,
        admitted: row.admitted,
        admissible: row.admissible,
        revenueMinor: maySeeMoney ? row.revenue.minor : null,
        outstandingMinor: maySeeMoney ? row.outstanding.minor : null,
      })),
      totals: {
        allocated: sales.totals.allocated,
        sold: sales.totals.sold,
        pending: sales.totals.pending,
        capacity: sales.totals.capacity,
        available: sales.totals.available,
        admitted: sales.totals.admitted,
        admissible: sales.totals.admissible,
        revenueMinor: maySeeMoney ? sales.totals.revenue.minor : null,
        outstandingMinor: maySeeMoney ? sales.totals.outstanding.minor : null,
      },
    }
  }

  if (can(staff.role, 'report:finance')) {
    body.outstanding = outstandingPayments(orders, now).map((entry) => ({
      reference: entry.reference,
      guestName: entry.guestName,
      guestEmail: entry.guestEmail,
      method: entry.method,
      amountMinor: entry.amount.minor,
      status: entry.status,
      createdAt: entry.createdAt,
      holdExpiresAt: entry.holdExpiresAt,
      lapsed: entry.lapsed,
    }))
  }

  if (can(staff.role, 'report:admissions')) {
    body.admissions = admissionsReport(allTickets, admissions)
    const ticketsById = new Map(allTickets.map((t) => [t.id, t]))
    body.duplicates = detectDuplicates(admissions, ticketsById)
  }

  if (can(staff.role, 'report:reconciliation')) {
    const recon = reconciliation(orders, ticketsByOrder)
    body.reconciliation = {
      verifiedRevenueMinor: recon.verifiedRevenue.minor,
      declaredNotVerifiedMinor: recon.declaredNotVerified.minor,
      paidWithoutTickets: recon.paidWithoutTickets,
      ticketsWithoutPayment: recon.ticketsWithoutPayment,
      totalsMismatched: recon.totalsMismatched,
    }
  }

  if (can(staff.role, 'order:read')) {
    body.orders = orders
      .slice()
      .reverse()
      .slice(0, 100)
      .map((order) => ({
        reference: order.reference,
        status: order.status,
        guestName: order.guest.fullName,
        guestEmail: order.guest.email,
        method: order.method,
        // Only a role that may see money sees the amount.
        totalMinor: can(staff.role, 'report:finance') ? order.total.minor : null,
        createdAt: order.createdAt,
        units: order.lines.reduce((sum, l) => sum + l.quantity, 0),
        tickets: (ticketsByOrder.get(order.id) ?? []).length,
      }))
  }

  return json(200, body)
}
