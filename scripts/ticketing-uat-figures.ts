// Prints the figures that go into docs/ticketing-uat-report.md.
//
//   node --no-warnings scripts/ticketing-uat-figures.ts
//
// It runs the same seeded simulation the UAT suite asserts against, so the
// numbers in the report can be regenerated and checked rather than taken on
// trust. Nothing here writes to a database, sends an email or reaches a
// network, and every figure is synthetic.

import { CATEGORY_REGULAR, CATEGORY_TABLE_6, CATEGORY_VIP } from '../lib/ticketing/catalogue.ts'
import { formatMoney } from '../lib/ticketing/types.ts'
import {
  admissionsReport,
  reconciliation,
  salesReport,
} from '../lib/ticketing/reports.ts'
import { admitArrivals, runSimulation, type Simulation } from '../tests/fixtures/syntheticSimulation.ts'
import {
  SYNTHETIC_CAPACITIES,
  SYNTHETIC_PRICES_MINOR,
  SYNTHETIC_WARNING,
} from '../tests/fixtures/syntheticEvent.ts'
import type { PaymentFate } from '../tests/fixtures/syntheticGuests.ts'
import type { Ticket } from '../lib/ticketing/types.ts'

function pad(value: string | number, width: number): string {
  const text = String(value)
  return text.length >= width ? text : ' '.repeat(width - text.length) + text
}

function left(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length)
}

async function describe(title: string, run: Simulation) {
  console.log(`\n${'='.repeat(78)}`)
  console.log(title)
  console.log('='.repeat(78))

  const created = run.results.filter((r) => r.created)
  const refused = run.results.filter((r) => !r.created)
  console.log(`\nAttempts            ${pad(run.results.length, 6)}`)
  console.log(`Orders created      ${pad(created.length, 6)}`)
  console.log(`Refused on capacity ${pad(refused.length, 6)}`)

  const byRefusal = new Map<string, number>()
  for (const result of refused) {
    byRefusal.set(result.refusal ?? '?', (byRefusal.get(result.refusal ?? '?') ?? 0) + 1)
  }
  byRefusal.forEach((count, code) => console.log(`  ${left(code, 24)} ${pad(count, 4)}`))

  console.log('\nFinal order status')
  const byStatus = new Map<string, number>()
  for (const result of created) {
    byStatus.set(result.finalStatus ?? '?', (byStatus.get(result.finalStatus ?? '?') ?? 0) + 1)
  }
  byStatus.forEach((count, status) => console.log(`  ${left(status, 24)} ${pad(count, 4)}`))

  console.log('\nPayment fate applied')
  const byFate = new Map<PaymentFate, number>()
  for (const result of created) {
    byFate.set(result.attempt.fate, (byFate.get(result.attempt.fate) ?? 0) + 1)
  }
  byFate.forEach((count, fate) => console.log(`  ${left(fate, 34)} ${pad(count, 4)}`))

  const report = salesReport(run.event, run.orders, run.tickets, run.admissions)
  console.log('\nSales report')
  console.log(
    `  ${left('category', 14)}${pad('sold', 6)}${pad('pending', 9)}${pad('cap', 6)}${pad('avail', 7)}  revenue`,
  )
  for (const row of report.rows) {
    console.log(
      `  ${left(row.categoryName, 14)}${pad(row.sold, 6)}${pad(row.pending, 9)}` +
        `${pad(row.capacity ?? '—', 6)}${pad(row.available ?? '—', 7)}  ${formatMoney(row.revenue)}`,
    )
  }
  console.log(
    `  ${left('TOTAL', 14)}${pad(report.totals.sold, 6)}${pad(report.totals.pending, 9)}` +
      `${pad(report.totals.capacity ?? '—', 6)}${pad(report.totals.available ?? '—', 7)}  ${formatMoney(report.totals.revenue)}`,
  )
  console.log(`  outstanding (declared, unverified): ${formatMoney(report.totals.outstanding)}`)

  const live = run.tickets.filter((t) => t.status !== 'void')
  const voided = run.tickets.length - live.length
  console.log(`\nTickets issued      ${pad(run.tickets.length, 6)}`)
  console.log(`  live              ${pad(live.length, 6)}`)
  console.log(`  voided by refund  ${pad(voided, 6)}`)
  console.log(`  admissions granted${pad(live.reduce((s: number, t: Ticket) => s + t.admits, 0), 6)}`)

  const ticketsByOrder = new Map<string, Ticket[]>()
  for (const order of run.orders) {
    ticketsByOrder.set(order.id, await run.store.ticketsForOrder(order.id))
  }
  const recon = reconciliation(run.orders, ticketsByOrder)
  console.log('\nReconciliation')
  console.log(`  verified revenue        ${formatMoney(recon.verifiedRevenue)}`)
  console.log(`  declared, not verified  ${formatMoney(recon.declaredNotVerified)}`)
  console.log(`  paid without tickets    ${recon.paidWithoutTickets.length}`)
  console.log(`  tickets without payment ${recon.ticketsWithoutPayment.length}  (must be 0)`)
  console.log(`  totals mismatched       ${recon.totalsMismatched.length}  (must be 0)`)

  // ── The gate ───────────────────────────────────────────────────────────
  const arrivals = await admitArrivals(run, { admitEveryNth: 2 })
  const admitted = admissionsReport(
    run.tickets.filter((t) => t.status !== 'void'),
    run.admissions,
  )
  console.log('\nEntrance')
  console.log(`  people admitted         ${arrivals.admitted} of ${admitted.admissible} admissible`)
  console.log(`  tickets used            ${admitted.ticketsUsed}`)
  console.log(`  tickets unused          ${admitted.ticketsUnused}`)
  console.log(`  tables arriving in two  ${arrivals.tablesArrivingSeparately}`)
  console.log(`  re-scans attempted      ${arrivals.duplicateScansAttempted}`)
  console.log(`  re-scans refused        ${arrivals.duplicateScansRefused}  (must equal the line above)`)
  console.log(`  offline admissions      ${admitted.offlineAdmissions}`)
  console.log(`  by gate                 ${admitted.byGate.map((g) => `${g.gateId}=${g.admitted}`).join(', ')}`)

  if (arrivals.duplicateScansRefused !== arrivals.duplicateScansAttempted) {
    throw new Error('a re-scan was admitted')
  }
  if (admitted.totalAdmitted > admitted.admissible) {
    throw new Error('more people admitted than the tickets allow')
  }
}

async function main() {
  console.log(SYNTHETIC_WARNING)
  console.log(
    `\nFixture prices (kobo): Regular ${SYNTHETIC_PRICES_MINOR[CATEGORY_REGULAR]}, ` +
      `VIP ${SYNTHETIC_PRICES_MINOR[CATEGORY_VIP]}, ` +
      `Table for 6 ${SYNTHETIC_PRICES_MINOR[CATEGORY_TABLE_6]}`,
  )
  console.log(
    `Fixture capacities: Regular ${SYNTHETIC_CAPACITIES[CATEGORY_REGULAR]}, ` +
      `VIP ${SYNTHETIC_CAPACITIES[CATEGORY_VIP]}, ` +
      `Table for 6 ${SYNTHETIC_CAPACITIES[CATEGORY_TABLE_6]}`,
  )

  await describe(
    'RUN A — 200 attempts at the capacities in the brief (150 / 60 / 20)',
    await runSimulation({ count: 200 }),
  )
  await describe(
    'RUN B — the same 200 guests where capacity is not the binding constraint',
    await runSimulation({
      count: 200,
      capacities: { [CATEGORY_REGULAR]: 900, [CATEGORY_VIP]: 400, [CATEGORY_TABLE_6]: 120 },
    }),
  )
  console.log(`\n${SYNTHETIC_WARNING}\n`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
