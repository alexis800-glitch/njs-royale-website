import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import Link from 'next/link'
import { AlertCircle, Clock, Mail } from 'lucide-react'
import Navbar from '@/components/Navbar'
import Footer from '@/components/Footer'
import TicketCard from '@/components/ticketing/TicketCard'
import { Eyebrow, Fact, Ornament, Panel, PrototypeBanner, Rule, StatusPill } from '@/components/ticketing/ui'
import { findEvent } from '@/lib/ticketing/catalogue'
import { TICKETING_ENABLED } from '@/lib/ticketing/config'
import { BANK_ACCOUNT, TRANSFER_VERIFICATION_NOTE } from '@/lib/ticketing/payment'
import { paymentProvider, ticketingStore } from '@/lib/ticketing/server'
import { formatMoney, type OrderStatus } from '@/lib/ticketing/types'
import { RESORT_EMAIL, RESORT_EMAIL_HREF, PHONE_ENQUIRIES } from '@/lib/location'

// The order page: what a guest sees after paying, or after declaring a transfer.
//
// It is reached by an unguessable reference, which is the only thing standing
// between one guest's order and another's. That is why the reference carries 30
// bits of randomness and why the API rate-limits: a sequential reference would
// make this page an index of everybody's tickets.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Your Order',
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
}

const TONE: Record<OrderStatus, 'gold' | 'green' | 'amber' | 'grey'> = {
  draft: 'grey',
  pending_payment: 'amber',
  awaiting_verification: 'amber',
  paid: 'green',
  fulfilled: 'green',
  expired: 'grey',
  cancelled: 'grey',
  refunded: 'grey',
}

const LABEL: Record<OrderStatus, string> = {
  draft: 'Draft',
  pending_payment: 'Awaiting payment',
  awaiting_verification: 'Awaiting verification',
  paid: 'Paid',
  fulfilled: 'Tickets issued',
  expired: 'Expired',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
}

export default async function OrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; reference: string }>
  searchParams: Promise<{ outcome?: string }>
}) {
  if (!TICKETING_ENABLED) notFound()

  const { slug, reference } = await params
  const { outcome } = await searchParams

  const found = findEvent(slug)
  if (!found.ok) notFound()

  const store = ticketingStore()
  const order = await store.getOrderByReference(decodeURIComponent(reference))
  if (!order) notFound()

  const tickets = await store.ticketsForOrder(order.id)
  const declaration = await store.transferDeclarationFor(order.id)

  return (
    <>
      <Navbar />
      <PrototypeBanner provider={paymentProvider().label} note="These tickets admit nobody." />

      <main className="bg-navy px-6 pt-20 pb-24 sm:px-8">
        <div className="mx-auto max-w-4xl">
          <div className="text-center">
            <Eyebrow>Your Order</Eyebrow>
            <h1
              className="mt-5 font-[family-name:var(--font-cormorant)] leading-tight text-white"
              style={{ fontSize: 'clamp(32px, 5vw, 52px)' }}
            >
              {order.status === 'fulfilled' || order.status === 'paid' ? (
                <>
                  Your place is <em className="text-gold italic">confirmed</em>
                </>
              ) : order.status === 'awaiting_verification' ? (
                <>
                  Held, pending <em className="text-gold italic">verification</em>
                </>
              ) : (
                <>{found.value.name}</>
              )}
            </h1>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-4">
              <StatusPill tone={TONE[order.status]}>{LABEL[order.status]}</StatusPill>
              <p className="font-[family-name:var(--font-cormorant)] text-[26px] tracking-wide text-gold">
                {order.reference}
              </p>
            </div>
            <p className="mt-3 text-white/45 text-[12px] font-[family-name:var(--font-inter)]">
              Quote this reference in any correspondence about your tickets.
            </p>
          </div>

          {/* Payment could not be confirmed on return from the provider. */}
          {outcome === 'unconfirmed' && order.status !== 'paid' && order.status !== 'fulfilled' ? (
            <Panel className="mt-10 border-[#E0A760]/40 bg-[#1A1206] p-6">
              <p className="flex items-start gap-3 text-[#F0C68E] text-[14px] leading-relaxed font-[family-name:var(--font-inter)]">
                <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>
                  We could not confirm that payment with the provider. If you were charged, nothing
                  is lost — quote your reference and we will sort it out. Do not pay twice.
                </span>
              </p>
            </Panel>
          ) : null}

          <div className="mt-12">
            <Rule />
            <div className="grid gap-8 py-9 sm:grid-cols-3">
              <Fact label="Lead guest">{order.guest.fullName}</Fact>
              <Fact label="Sent to">{order.guest.email}</Fact>
              <Fact label="Event">
                {found.value.dateDisplay}
                <span className="mt-1 block text-white/50 text-[13px]">
                  {found.value.timeDisplay}
                </span>
              </Fact>
            </div>
            <Rule />
          </div>

          {/* ── Lines ────────────────────────────────────────────────────── */}
          <Panel className="mt-12 p-7">
            <Eyebrow>Summary</Eyebrow>
            <ul className="mt-5 space-y-3">
              {order.lines.map((line) => (
                <li
                  key={line.categoryId}
                  className="flex items-baseline justify-between gap-4 text-[15px] font-[family-name:var(--font-inter)]"
                >
                  <span className="text-white/80">
                    {line.quantity} &times; {line.categoryName}
                    {line.admitsPerUnit > 1 ? (
                      <span className="block text-white/40 text-[12px]">
                        admits {line.admitsPerUnit * line.quantity} guests
                      </span>
                    ) : null}
                  </span>
                  <span className="whitespace-nowrap text-white">{formatMoney(line.lineTotal)}</span>
                </li>
              ))}
            </ul>
            <div className="mt-6 flex items-baseline justify-between border-t border-gold/20 pt-5">
              <span className="text-gold/80 text-[11px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
                Ticket subtotal
              </span>
              <span className="font-[family-name:var(--font-cormorant)] text-[28px] text-white">
                {formatMoney(order.total)}
              </span>
            </div>
            {!order.totalIsFinal ? (
              <p className="mt-2 text-white/40 text-[11px] leading-relaxed font-[family-name:var(--font-inter)]">
                Taxes and any service charge are not yet confirmed by NJS, so this is the ticket
                subtotal rather than a final amount payable.
              </p>
            ) : null}
          </Panel>

          {/* ── Bank transfer: what happens next ─────────────────────────── */}
          {order.status === 'awaiting_verification' ? (
            <Panel className="mt-8 p-7">
              <Eyebrow>Paying by transfer</Eyebrow>
              <Ornament />
              <ol className="mt-3 space-y-4 text-white/65 text-[14px] leading-relaxed font-[family-name:var(--font-inter)]">
                <li className="flex gap-3">
                  <span className="text-gold">1.</span>
                  <span>
                    {BANK_ACCOUNT ? (
                      <>
                        Transfer {formatMoney(order.total)} to {BANK_ACCOUNT.accountName},{' '}
                        {BANK_ACCOUNT.bankName}, account {BANK_ACCOUNT.accountNumber}.
                      </>
                    ) : (
                      /* No account is invented. A fabricated account number
                         would send a guest's money into the void. */
                      <>
                        We will send you the NJS company account details for{' '}
                        {formatMoney(order.total)} by email. The account details are not published
                        on this page.
                      </>
                    )}
                  </span>
                </li>
                <li className="flex gap-3">
                  <span className="text-gold">2.</span>
                  <span>
                    Use <strong className="text-white">{order.reference}</strong> as the transfer
                    narration so Accounts can match it.
                  </span>
                </li>
                <li className="flex gap-3">
                  <span className="text-gold">3.</span>
                  <span>
                    NJS Accounts confirm the funds against the company statement, and your tickets
                    are issued to {order.guest.email}.
                  </span>
                </li>
              </ol>
              <p className="mt-6 border-t border-gold/15 pt-5 text-white/45 text-[12px] leading-relaxed font-[family-name:var(--font-inter)]">
                {TRANSFER_VERIFICATION_NOTE}
              </p>
              {order.holdExpiresAt ? (
                <p className="mt-3 flex items-center gap-2 text-white/40 text-[12px] font-[family-name:var(--font-inter)]">
                  <Clock aria-hidden="true" className="h-3.5 w-3.5" />
                  Your selection is held until{' '}
                  {new Date(order.holdExpiresAt).toLocaleString('en-NG', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                  .
                </p>
              ) : null}
              {declaration ? (
                <p className="mt-2 text-white/30 text-[11px] font-[family-name:var(--font-inter)]">
                  Declared {formatMoney(declaration.declaredAmount)} on{' '}
                  {new Date(declaration.declaredAt).toLocaleDateString('en-NG', { dateStyle: 'medium' })}.
                </p>
              ) : null}
            </Panel>
          ) : null}

          {/* ── Tickets ──────────────────────────────────────────────────── */}
          {tickets.length > 0 ? (
            <section className="mt-16">
              <div className="text-center">
                <Eyebrow>Your Tickets</Eyebrow>
                <h2 className="mt-4 font-[family-name:var(--font-cormorant)] text-[30px] text-white">
                  {tickets.length} {tickets.length === 1 ? 'ticket' : 'tickets'} issued
                </h2>
                <p className="mx-auto mt-3 max-w-lg text-white/50 text-[13px] leading-relaxed font-[family-name:var(--font-inter)]">
                  Present the code at the entrance. A table ticket admits its whole party, who may
                  arrive together or separately.
                </p>
              </div>
              <div className="mt-10 grid gap-6 sm:grid-cols-2">
                {tickets.map((ticket) => (
                  <TicketCard
                    key={ticket.id}
                    ticket={ticket}
                    eventName={found.value.name}
                    dateDisplay={found.value.dateDisplay}
                    timeDisplay={found.value.timeDisplay}
                    guestName={order.guest.fullName}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {/* ── Help ─────────────────────────────────────────────────────── */}
          <div className="mt-16 text-center">
            <Rule />
            <p className="mt-8 text-white/50 text-[14px] leading-relaxed font-[family-name:var(--font-inter)]">
              Any question about this order?{' '}
              <a href={RESORT_EMAIL_HREF} className="text-gold underline-offset-4 hover:underline">
                {RESORT_EMAIL}
              </a>{' '}
              or call{' '}
              <a href={PHONE_ENQUIRIES.href} className="text-gold underline-offset-4 hover:underline">
                {PHONE_ENQUIRIES.display}
              </a>
              .
            </p>
            <Link
              href={`/events/${slug}`}
              className="mt-6 inline-flex items-center gap-2 text-white/40 text-[12px] uppercase tracking-[2px] hover:text-gold font-[family-name:var(--font-inter)]"
            >
              <Mail aria-hidden="true" className="h-3.5 w-3.5" />
              Back to the event
            </Link>
          </div>
        </div>
      </main>

      <Footer />
    </>
  )
}
