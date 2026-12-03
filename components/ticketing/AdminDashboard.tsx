'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, LogOut, RefreshCw, ShieldCheck } from 'lucide-react'
import { formatMinor } from '@/lib/ticketing/client'
import { staffHeaders, useStaffKey } from './useStaffKey'
import StaffSignIn from './StaffSignIn'
import { Eyebrow, GhostButton, Panel, PrototypeBanner, Rule, StatusPill } from './ui'

// The ticketing dashboard.
//
// What it shows depends on the role, and that decision is made on the SERVER:
// the reports endpoint omits sections a role may not read rather than sending
// them to be hidden here. So a member of entrance staff looking at the network
// tab finds no revenue figure to read.

interface SalesRow {
  categoryId: string
  categoryName: string
  allocated: number
  sold: number
  pending: number
  capacity: number | null
  available: number | null
  admitted: number
  admissible: number
  revenueMinor: number | null
  outstandingMinor: number | null
}

interface Reports {
  ok: boolean
  role?: string
  event?: { name: string; dateDisplay: string; salesStatus: string }
  sales?: { capacityIncomplete: boolean; rows: SalesRow[]; totals: SalesRow & { categoryName?: string } }
  outstanding?: {
    reference: string
    guestName: string
    guestEmail: string
    method: string | null
    amountMinor: number
    status: string
    holdExpiresAt: string | null
    lapsed: boolean
  }[]
  admissions?: {
    totalAdmitted: number
    admissible: number
    ticketsIssued: number
    ticketsUsed: number
    ticketsUnused: number
    offlineAdmissions: number
    byGate: { gateId: string; admitted: number }[]
  }
  duplicates?: { ticketId: string; serial: string | null; totalAdmitted: number; admits: number; gates: string[] }[]
  reconciliation?: {
    verifiedRevenueMinor: number
    declaredNotVerifiedMinor: number
    paidWithoutTickets: string[]
    ticketsWithoutPayment: string[]
    totalsMismatched: string[]
  }
  orders?: {
    reference: string
    status: string
    guestName: string
    guestEmail: string
    method: string | null
    totalMinor: number | null
    createdAt: string
    units: number
    tickets: number
  }[]
  message?: string
}

const ROLE_LABEL: Record<string, string> = {
  'ticketing-admin': 'Ticketing Administration',
  finance: 'Finance',
  entrance: 'Entrance Staff',
  management: 'Management',
}

export default function AdminDashboard() {
  const { key, ready, store, clear } = useStaffKey()
  const [reports, setReports] = useState<Reports | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(
    async (staffKey: string) => {
      setLoading(true)
      setError(null)
      try {
        const response = await fetch('/api/ticketing/reports', {
          headers: staffHeaders(staffKey),
          cache: 'no-store',
        })
        const body = (await response.json()) as Reports
        if (!response.ok || !body.ok) {
          setError(body.message ?? 'Those reports could not be loaded.')
          setReports(null)
          if (response.status === 401) clear()
        } else {
          setReports(body)
        }
      } catch {
        setError('We could not reach the server.')
      } finally {
        setLoading(false)
      }
    },
    [clear],
  )

  useEffect(() => {
    if (key) void load(key)
  }, [key, load])

  if (!ready) return null
  // A rejected key clears itself in `load`, so this also covers a key that was
  // valid when it was stored and has since been rotated.
  if (!key) {
    return <StaffSignIn title="Ticketing Dashboard" onSubmit={store} error={error} />
  }

  const money = (minor: number | null | undefined) =>
    minor === null || minor === undefined ? '—' : formatMinor(minor)

  return (
    <>
      <PrototypeBanner provider="mock" note="Figures are from test orders only." />
      <main className="min-h-screen bg-navy px-5 py-10 sm:px-8">
        <div className="mx-auto max-w-6xl">
          {/* ── Header ───────────────────────────────────────────────────── */}
          <header className="flex flex-wrap items-end justify-between gap-5">
            <div>
              <Eyebrow>Ticketing Dashboard</Eyebrow>
              <h1 className="mt-3 font-[family-name:var(--font-cormorant)] text-[38px] leading-none text-white">
                {reports?.event?.name ?? 'NJS Royale'}
              </h1>
              <p className="mt-2 text-white/45 text-[13px] font-[family-name:var(--font-inter)]">
                {reports?.event?.dateDisplay}
                {reports?.event ? ` · sales ${reports.event.salesStatus}` : null}
              </p>
            </div>
            <div className="flex items-center gap-3">
              {reports?.role ? (
                <span className="inline-flex items-center gap-2 border border-gold/40 px-3 py-2 text-[10px] uppercase tracking-[2px] text-gold font-[family-name:var(--font-inter)]">
                  <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
                  {ROLE_LABEL[reports.role] ?? reports.role}
                </span>
              ) : null}
              <GhostButton onClick={() => void load(key)} className="!min-h-[40px] !px-4">
                <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </GhostButton>
              <GhostButton onClick={clear} className="!min-h-[40px] !px-4">
                <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
                Sign out
              </GhostButton>
            </div>
          </header>

          <div className="mt-8">
            <Rule />
          </div>

          {error ? (
            <Panel className="mt-8 border-[#ffb4a8]/30 p-5">
              <p role="alert" className="text-[#ffb4a8] text-[14px] font-[family-name:var(--font-inter)]">
                {error}
              </p>
            </Panel>
          ) : null}

          {/* ── Anomalies first ──────────────────────────────────────────── */}
          {/* Deliberately at the top, before any headline figure. A dashboard
              that puts revenue first and problems last is a dashboard where
              problems are not seen. */}
          {reports?.reconciliation &&
          (reports.reconciliation.ticketsWithoutPayment.length > 0 ||
            reports.reconciliation.totalsMismatched.length > 0 ||
            reports.reconciliation.paidWithoutTickets.length > 0) ? (
            <Panel className="mt-8 border-[#E0A760]/50 bg-[#1A1206] p-6">
              <p className="flex items-center gap-2 text-gold text-[11px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
                <AlertTriangle aria-hidden="true" className="h-4 w-4" />
                Needs attention
              </p>
              <ul className="mt-4 space-y-2 text-[#F0C68E] text-[13px] leading-relaxed font-[family-name:var(--font-inter)]">
                {reports.reconciliation.paidWithoutTickets.length > 0 ? (
                  <li>
                    Paid with no tickets issued: {reports.reconciliation.paidWithoutTickets.join(', ')} —
                    fulfilment needs retrying.
                  </li>
                ) : null}
                {reports.reconciliation.ticketsWithoutPayment.length > 0 ? (
                  <li>
                    Tickets issued against an unpaid order:{' '}
                    {reports.reconciliation.ticketsWithoutPayment.join(', ')} — stop and investigate.
                  </li>
                ) : null}
                {reports.reconciliation.totalsMismatched.length > 0 ? (
                  <li>
                    Order total does not match its lines:{' '}
                    {reports.reconciliation.totalsMismatched.join(', ')} — stop and investigate.
                  </li>
                ) : null}
              </ul>
            </Panel>
          ) : null}

          {reports?.duplicates && reports.duplicates.length > 0 ? (
            <Panel className="mt-6 border-[#ffb4a8]/40 p-6">
              <p className="flex items-center gap-2 text-[#ffb4a8] text-[11px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
                <AlertTriangle aria-hidden="true" className="h-4 w-4" />
                Possible duplicate admissions
              </p>
              <ul className="mt-4 space-y-1.5 text-white/70 text-[13px] font-[family-name:var(--font-inter)]">
                {reports.duplicates.map((d) => (
                  <li key={d.ticketId}>
                    {d.serial ?? d.ticketId} — {d.totalAdmitted} admitted against {d.admits}, gates{' '}
                    {d.gates.join(', ')}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          {/* ── Headline tiles ───────────────────────────────────────────── */}
          {reports?.sales ? (
            <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Tile label="Tickets sold" value={String(reports.sales.totals.sold)} />
              <Tile
                label="Awaiting payment"
                value={String(reports.sales.totals.pending)}
                tone={reports.sales.totals.pending > 0 ? 'amber' : 'grey'}
              />
              <Tile
                label="Still available"
                value={
                  reports.sales.totals.available === null
                    ? 'Unknown'
                    : String(reports.sales.totals.available)
                }
                note={reports.sales.capacityIncomplete ? 'Capacity not approved' : undefined}
              />
              <Tile
                label="Verified revenue"
                value={money(reports.sales.totals.revenueMinor)}
                note={
                  reports.sales.totals.revenueMinor === null
                    ? 'Not visible to your role'
                    : 'Verified payments only'
                }
              />
            </div>
          ) : null}

          {/* ── Sales by category ────────────────────────────────────────── */}
          {reports?.sales ? (
            <section className="mt-12">
              <Eyebrow>By Category</Eyebrow>
              <Panel className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-[13px] font-[family-name:var(--font-inter)]">
                  <thead>
                    <tr className="border-b border-gold/20 text-gold/70 text-[10px] uppercase tracking-[1.5px]">
                      <Th>Category</Th>
                      <Th align="right">Sold</Th>
                      <Th align="right">Pending</Th>
                      <Th align="right">Capacity</Th>
                      <Th align="right">Available</Th>
                      <Th align="right">Admitted</Th>
                      <Th align="right">Revenue</Th>
                      <Th align="right">Outstanding</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {reports.sales.rows.map((row) => (
                      <tr key={row.categoryId} className="border-b border-white/5 last:border-0">
                        <Td>{row.categoryName}</Td>
                        <Td align="right">{row.sold}</Td>
                        <Td align="right">{row.pending}</Td>
                        <Td align="right">{row.capacity ?? '—'}</Td>
                        <Td align="right">{row.available ?? '—'}</Td>
                        <Td align="right">
                          {row.admitted} / {row.admissible}
                        </Td>
                        <Td align="right">{money(row.revenueMinor)}</Td>
                        <Td align="right">{money(row.outstandingMinor)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>
              {reports.sales.capacityIncomplete ? (
                <p className="mt-3 text-white/40 text-[12px] font-[family-name:var(--font-inter)]">
                  A dash means NJS has not approved a capacity. An unknown capacity is treated as
                  unknown, not unlimited, and no ticket can be sold against it.
                </p>
              ) : null}
            </section>
          ) : null}

          {/* ── Outstanding payments ─────────────────────────────────────── */}
          {reports?.outstanding ? (
            <section className="mt-12">
              <Eyebrow>Outstanding Payments</Eyebrow>
              {reports.outstanding.length === 0 ? (
                <Panel className="mt-4 p-6">
                  <p className="text-white/45 text-[14px] italic font-[family-name:var(--font-inter)]">
                    Nothing outstanding.
                  </p>
                </Panel>
              ) : (
                <Panel className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-[13px] font-[family-name:var(--font-inter)]">
                    <thead>
                      <tr className="border-b border-gold/20 text-gold/70 text-[10px] uppercase tracking-[1.5px]">
                        <Th>Reference</Th>
                        <Th>Guest</Th>
                        <Th>Method</Th>
                        <Th align="right">Amount</Th>
                        <Th>Status</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {reports.outstanding.map((entry) => (
                        <tr key={entry.reference} className="border-b border-white/5 last:border-0">
                          <Td>
                            <span className="font-mono text-[12px] text-gold">{entry.reference}</span>
                          </Td>
                          <Td>
                            {entry.guestName}
                            <span className="block text-white/35 text-[11px]">{entry.guestEmail}</span>
                          </Td>
                          <Td>{entry.method === 'bank-transfer' ? 'Transfer' : 'Card'}</Td>
                          <Td align="right">{money(entry.amountMinor)}</Td>
                          <Td>
                            <StatusPill tone={entry.lapsed ? 'grey' : 'amber'}>
                              {entry.lapsed ? 'Hold lapsed' : entry.status.replace(/_/g, ' ')}
                            </StatusPill>
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Panel>
              )}
            </section>
          ) : null}

          {/* ── Admissions ───────────────────────────────────────────────── */}
          {reports?.admissions ? (
            <section className="mt-12">
              <Eyebrow>Admissions</Eyebrow>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Tile
                  label="Guests admitted"
                  value={`${reports.admissions.totalAdmitted} / ${reports.admissions.admissible}`}
                />
                <Tile label="Tickets used" value={String(reports.admissions.ticketsUsed)} />
                <Tile label="Not yet arrived" value={String(reports.admissions.ticketsUnused)} />
                <Tile
                  label="Admitted offline"
                  value={String(reports.admissions.offlineAdmissions)}
                  tone={reports.admissions.offlineAdmissions > 0 ? 'amber' : 'grey'}
                  note={
                    reports.admissions.offlineAdmissions > 0
                      ? 'Needs reconciliation'
                      : undefined
                  }
                />
              </div>
              {reports.admissions.byGate.length > 0 ? (
                <p className="mt-4 text-white/50 text-[13px] font-[family-name:var(--font-inter)]">
                  By gate:{' '}
                  {reports.admissions.byGate.map((g) => `${g.gateId} (${g.admitted})`).join(', ')}
                </p>
              ) : null}
            </section>
          ) : null}

          {/* ── Reconciliation ──────────────────────────────────────────── */}
          {reports?.reconciliation ? (
            <section className="mt-12">
              <Eyebrow>Reconciliation</Eyebrow>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Tile
                  label="Verified revenue"
                  value={money(reports.reconciliation.verifiedRevenueMinor)}
                  note="Confirmed by the server or by Accounts"
                />
                <Tile
                  label="Declared, not verified"
                  value={money(reports.reconciliation.declaredNotVerifiedMinor)}
                  tone="amber"
                  note="Not revenue until seen on the statement"
                />
              </div>
            </section>
          ) : null}

          {/* ── Orders ───────────────────────────────────────────────────── */}
          {reports?.orders ? (
            <section className="mt-12 pb-10">
              <Eyebrow>Recent Orders</Eyebrow>
              {reports.orders.length === 0 ? (
                <Panel className="mt-4 p-6">
                  <p className="text-white/45 text-[14px] italic font-[family-name:var(--font-inter)]">
                    No orders yet.
                  </p>
                </Panel>
              ) : (
                <Panel className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-[13px] font-[family-name:var(--font-inter)]">
                    <thead>
                      <tr className="border-b border-gold/20 text-gold/70 text-[10px] uppercase tracking-[1.5px]">
                        <Th>Reference</Th>
                        <Th>Guest</Th>
                        <Th align="right">Units</Th>
                        <Th align="right">Tickets</Th>
                        <Th align="right">Amount</Th>
                        <Th>Status</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {reports.orders.map((order) => (
                        <tr key={order.reference} className="border-b border-white/5 last:border-0">
                          <Td>
                            <span className="font-mono text-[12px] text-gold">{order.reference}</span>
                          </Td>
                          <Td>
                            {order.guestName}
                            <span className="block text-white/35 text-[11px]">{order.guestEmail}</span>
                          </Td>
                          <Td align="right">{order.units}</Td>
                          <Td align="right">{order.tickets}</Td>
                          <Td align="right">{money(order.totalMinor)}</Td>
                          <Td>
                            <StatusPill
                              tone={
                                order.status === 'fulfilled' || order.status === 'paid'
                                  ? 'green'
                                  : order.status === 'awaiting_verification' ||
                                      order.status === 'pending_payment'
                                    ? 'amber'
                                    : 'grey'
                              }
                            >
                              {order.status.replace(/_/g, ' ')}
                            </StatusPill>
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Panel>
              )}
            </section>
          ) : null}
        </div>
      </main>
    </>
  )
}

// ---------------------------------------------------------------------------

function Tile({
  label,
  value,
  note,
  tone = 'grey',
}: {
  label: string
  value: string
  note?: string
  tone?: 'grey' | 'amber'
}) {
  return (
    <Panel className={`p-5 ${tone === 'amber' ? 'border-[#E0A760]/40' : ''}`}>
      <p className="text-gold/70 text-[10px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
        {label}
      </p>
      <p className="mt-2.5 font-[family-name:var(--font-cormorant)] text-[30px] leading-none text-white">
        {value}
      </p>
      {note ? (
        <p className="mt-2 text-white/35 text-[11px] leading-snug font-[family-name:var(--font-inter)]">
          {note}
        </p>
      ) : null}
    </Panel>
  )
}

function Th({ children, align = 'left' }: { children: React.ReactNode; align?: 'left' | 'right' }) {
  return (
    <th scope="col" className={`px-5 py-3.5 font-normal ${align === 'right' ? 'text-right' : ''}`}>
      {children}
    </th>
  )
}

function Td({ children, align = 'left' }: { children: React.ReactNode; align?: 'left' | 'right' }) {
  return (
    <td className={`px-5 py-4 align-top text-white/80 ${align === 'right' ? 'text-right' : ''}`}>
      {children}
    </td>
  )
}
