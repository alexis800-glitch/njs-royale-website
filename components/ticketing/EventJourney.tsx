'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowRight, Check, Loader2, Minus, Plus } from 'lucide-react'
import {
  FieldError,
  checkBase,
  hintBase,
  inputBase,
  labelBase,
} from '@/components/registration/fields'
import { formatMinor, type CategoryView, type EventView, type OrderResponse } from '@/lib/ticketing/client'
import { Amount, Eyebrow, GoldButton, Ornament, Panel, Rule } from './ui'

// The ticket-selection and guest-details journey.
//
// =========================================================================
// WHAT THIS COMPONENT IS NOT ALLOWED TO DO
// =========================================================================
//
// It does not compute what the guest will be charged. It shows a running
// subtotal as a courtesy, from prices the server sent it, and the server
// recomputes the whole total from its own catalogue when the order is placed.
// If the two ever disagreed, the server's figure is the one that bills.
//
// It also cannot make an order paid. It posts an intention and receives either
// a checkout URL to visit or an order reference to wait on.
//
// Progressive disclosure rather than a wizard: selection, then details, then
// payment, all on one page. A multi-step wizard for three fields and three
// ticket types adds clicks without adding clarity, and a guest who wants to
// change their selection after reading the total should not have to go back.

type Errors = Record<string, string>

export default function EventJourney({ event }: { event: EventView }) {
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [values, setValues] = useState({
    fullName: '',
    email: '',
    phone: '',
    partyName: '',
  })
  const [method, setMethod] = useState<'paystack' | 'bank-transfer'>('paystack')
  const [consent, setConsent] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [message, setMessage] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submissionId, setSubmissionId] = useState<string | null>(null)
  const summaryRef = useRef<HTMLDivElement>(null)

  // One idempotency key per form instance, from the server so it is a real
  // UUID on every browser rather than depending on crypto.randomUUID support.
  useEffect(() => {
    let cancelled = false
    fetch('/api/ticketing/orders', { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!cancelled && body?.submissionId) setSubmissionId(body.submissionId)
      })
      .catch(() => {
        /* The submit handler reports this; nothing useful to say yet. */
      })
    return () => {
      cancelled = true
    }
  }, [])

  const selected = useMemo(
    () =>
      event.categories
        .map((category) => ({ category, quantity: quantities[category.id] ?? 0 }))
        .filter((line) => line.quantity > 0),
    [event.categories, quantities],
  )

  const subtotalMinor = selected.reduce(
    (total, line) => total + (line.category.priceMinor ?? 0) * line.quantity,
    0,
  )
  const admissions = selected.reduce(
    (total, line) => total + line.category.admits * line.quantity,
    0,
  )
  const anySelected = selected.length > 0

  function adjust(category: CategoryView, delta: number) {
    setQuantities((current) => {
      const now = (current[category.id] ?? 0) + delta
      const ceiling = Math.min(
        category.maxPerOrder,
        category.available === null ? category.maxPerOrder : category.available,
      )
      const clamped = Math.max(0, Math.min(ceiling, now))
      return { ...current, [category.id]: clamped }
    })
    setMessage(null)
  }

  async function submit(formEvent: React.FormEvent) {
    formEvent.preventDefault()
    if (submitting) return

    const next: Errors = {}
    if (!anySelected) next.selection = 'Choose at least one ticket.'
    if (!values.fullName.trim()) next.fullName = 'Enter the lead guest’s full name.'
    if (!values.email.trim()) next.email = 'Enter an email address — the tickets are sent to it.'
    if (!values.phone.trim()) next.phone = 'Enter a telephone number.'
    if (!consent) next.consent = 'Please confirm you have read how we use your details.'
    setErrors(next)
    if (Object.keys(next).length > 0) return

    if (!submissionId) {
      setMessage('This form is still loading. Please try again in a moment.')
      return
    }

    setSubmitting(true)
    setMessage(null)
    try {
      const response = await fetch('/api/ticketing/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventSlug: event.slug,
          method,
          submissionId,
          fields: {
            fullName: values.fullName,
            email: values.email,
            phone: values.phone,
            partyName: values.partyName,
            quantities,
          },
        }),
      })
      const body = (await response.json()) as OrderResponse

      if (!response.ok || !body.ok) {
        setErrors(body.errors ?? {})
        setMessage(body.message ?? 'That order could not be taken. Please try again.')
        setSubmitting(false)
        return
      }

      // A card payment leaves the site for the provider's own page. A transfer
      // stays here and goes to the order page, which explains what happens next.
      if (body.checkoutUrl) {
        window.location.href = body.checkoutUrl
        return
      }
      window.location.href = `/events/${event.slug}/order/${body.reference}`
    } catch {
      setMessage('We could not reach the server. Please check your connection and try again.')
      setSubmitting(false)
    }
  }

  if (!event.canOrder) {
    return <SalesClosed event={event} />
  }

  return (
    <form onSubmit={submit} noValidate>
      {/* ── Categories ─────────────────────────────────────────────────── */}
      <div className="grid gap-5 md:grid-cols-3">
        {event.categories.map((category) => (
          <CategoryCard
            key={category.id}
            category={category}
            quantity={quantities[category.id] ?? 0}
            onAdjust={(delta) => adjust(category, delta)}
          />
        ))}
      </div>
      {errors.selection ? (
        <div className="mt-4">
          <FieldError id="selection-error" message={errors.selection} />
        </div>
      ) : null}

      {/* ── Summary ────────────────────────────────────────────────────── */}
      <div ref={summaryRef} className="mt-14">
        <Rule />
        <div className="grid gap-10 pt-12 lg:grid-cols-[minmax(0,1fr)_380px]">
          {/* Guest details */}
          <div>
            <Eyebrow>Lead Guest</Eyebrow>
            <h3 className="mt-3 font-[family-name:var(--font-cormorant)] text-[28px] text-white">
              Who are we expecting?
            </h3>
            <p className={`${hintBase} mt-2 max-w-md`}>
              One name for the booking. Tickets are sent to the email address below, and the whole
              party may be admitted on them.
            </p>

            <div className="mt-7 grid gap-5 sm:grid-cols-2">
              <Field
                id="fullName"
                label="Full name"
                value={values.fullName}
                error={errors.fullName}
                autoComplete="name"
                onChange={(v) => setValues((s) => ({ ...s, fullName: v }))}
              />
              <Field
                id="partyName"
                label="Party or company name"
                optional
                value={values.partyName}
                error={errors.partyName}
                autoComplete="organization"
                onChange={(v) => setValues((s) => ({ ...s, partyName: v }))}
              />
              <Field
                id="email"
                label="Email address"
                type="email"
                value={values.email}
                error={errors.email}
                autoComplete="email"
                hint="Your tickets are sent here."
                onChange={(v) => setValues((s) => ({ ...s, email: v }))}
              />
              <Field
                id="phone"
                label="Telephone"
                type="tel"
                value={values.phone}
                error={errors.phone}
                autoComplete="tel"
                onChange={(v) => setValues((s) => ({ ...s, phone: v }))}
              />
            </div>

            <div className="mt-10">
              <Eyebrow>Payment</Eyebrow>
              <div className="mt-4 grid gap-3">
                <MethodChoice
                  id="paystack"
                  selected={method === 'paystack'}
                  onSelect={() => setMethod('paystack')}
                  title="Card payment"
                  detail="You are taken to the payment provider's own secure page. NJS never sees your card details."
                />
                <MethodChoice
                  id="bank-transfer"
                  selected={method === 'bank-transfer'}
                  onSelect={() => setMethod('bank-transfer')}
                  title="Direct bank transfer"
                  detail={`Your tickets are issued once NJS Accounts confirm the funds on the company statement. Your selection is held for ${event.transferHoldHours} hours.`}
                />
              </div>
            </div>

            <label className="mt-8 flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                className={checkBase}
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                aria-describedby={errors.consent ? 'consent-error' : undefined}
              />
              <span className="text-white/60 text-[13px] leading-relaxed font-[family-name:var(--font-inter)]">
                I understand NJS Royale will use these details to issue and verify my tickets, and
                to contact me about this event.
              </span>
            </label>
            <FieldError id="consent-error" message={errors.consent} />
          </div>

          {/* Order summary */}
          <aside>
            <Panel className="p-7">
              <Eyebrow>Your Selection</Eyebrow>
              <Ornament />

              {anySelected ? (
                <ul className="mt-2 space-y-3">
                  {selected.map(({ category, quantity }) => (
                    <li
                      key={category.id}
                      className="flex items-baseline justify-between gap-4 text-[14px] font-[family-name:var(--font-inter)]"
                    >
                      <span className="text-white/80">
                        {quantity} &times; {category.name}
                        {category.admits > 1 ? (
                          <span className="block text-white/40 text-[12px]">
                            admits {category.admits * quantity} guests
                          </span>
                        ) : null}
                      </span>
                      <span className="whitespace-nowrap text-white">
                        {category.priceMinor === null
                          ? '—'
                          : formatMinor(category.priceMinor * quantity, category.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-white/45 text-[14px] italic font-[family-name:var(--font-inter)]">
                  No tickets chosen yet.
                </p>
              )}

              <div className="mt-6 border-t border-gold/20 pt-5">
                {/* Labelled a SUBTOTAL, not a total. Taxes, service charges and
                    any processing fee are unconfirmed, so calling this the
                    amount payable would be a figure NJS has not agreed. */}
                {/* A definition list, because that is what a label and its
                    figure are. It also gives the subtotal an unambiguous
                    identity, so it is never confused with a line that happens
                    to carry the same amount. */}
                <dl className="flex items-baseline justify-between">
                  <dt className="text-gold/80 text-[11px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
                    Ticket subtotal
                  </dt>
                  <dd className="font-[family-name:var(--font-cormorant)] text-[26px] text-white">
                    {anySelected ? formatMinor(subtotalMinor) : '—'}
                  </dd>
                </dl>
                {anySelected ? (
                  <p className="mt-2 text-white/40 text-[11px] leading-relaxed font-[family-name:var(--font-inter)]">
                    {admissions} {admissions === 1 ? 'guest' : 'guests'} admitted. Taxes and any
                    service charge are not yet confirmed by NJS, so this is the ticket subtotal
                    rather than a final amount payable.
                  </p>
                ) : null}
                {event.amountsIndicative ? (
                  <p className="mt-3 text-[#E2B7A0] text-[11px] leading-relaxed font-[family-name:var(--font-inter)]">
                    Amounts shown are indicative placeholders for testing. They are not NJS prices.
                  </p>
                ) : null}
              </div>

              {message ? (
                <p
                  role="alert"
                  className="mt-5 flex items-start gap-2 text-[#ffb4a8] text-[13px] leading-snug font-[family-name:var(--font-inter)]"
                >
                  <AlertCircle aria-hidden="true" className="mt-px h-4 w-4 flex-shrink-0" />
                  {message}
                </p>
              ) : null}

              <GoldButton
                type="submit"
                disabled={submitting || !anySelected}
                className="mt-7 w-full"
              >
                {submitting ? (
                  <>
                    <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                    Working
                  </>
                ) : (
                  <>
                    {method === 'paystack' ? 'Continue to payment' : 'Reserve and pay by transfer'}
                    <ArrowRight aria-hidden="true" className="h-4 w-4" />
                  </>
                )}
              </GoldButton>

              <p className="mt-4 text-white/35 text-[11px] leading-relaxed font-[family-name:var(--font-inter)]">
                {method === 'paystack'
                  ? `Your selection is held for ${event.holdMinutes} minutes while you pay.`
                  : event.transferNote}
              </p>
            </Panel>
          </aside>
        </div>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------

function CategoryCard({
  category,
  quantity,
  onAdjust,
}: {
  category: CategoryView
  quantity: number
  onAdjust: (delta: number) => void
}) {
  const soldOut = category.available !== null && category.available <= 0
  const ceiling = Math.min(
    category.maxPerOrder,
    category.available === null ? category.maxPerOrder : category.available,
  )

  return (
    <Panel className={`flex flex-col p-7 ${quantity > 0 ? 'border-gold/60 bg-gold/[0.04]' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-[family-name:var(--font-cormorant)] text-[26px] leading-none text-white">
          {category.name}
        </h3>
        {category.admits > 1 ? (
          <span className="whitespace-nowrap border border-gold/40 px-2 py-1 text-[10px] uppercase tracking-[1.5px] text-gold font-[family-name:var(--font-inter)]">
            Admits {category.admits}
          </span>
        ) : null}
      </div>

      <p className="mt-4 flex-1 text-white/55 text-[13px] leading-relaxed font-[family-name:var(--font-inter)]">
        {category.summary}
      </p>

      {/* Benefits are rendered only when NJS has approved some. An empty list
          shows nothing rather than a placeholder promising something. */}
      {category.benefits.length > 0 ? (
        <ul className="mt-4 space-y-2">
          {category.benefits.map((benefit) => (
            <li
              key={benefit}
              className="flex items-start gap-2 text-white/70 text-[13px] font-[family-name:var(--font-inter)]"
            >
              <Check aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-gold" />
              {benefit}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-6 border-t border-gold/15 pt-5">
        <Amount
          amount={
            category.priceMinor === null
              ? null
              : { minor: category.priceMinor, currency: 'NGN' }
          }
          suffix={category.admits > 1 ? 'per table' : 'each'}
        />
      </div>

      <div className="mt-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Stepper
            label={`Remove one ${category.name}`}
            onClick={() => onAdjust(-1)}
            disabled={quantity === 0}
          >
            <Minus aria-hidden="true" className="h-4 w-4" />
          </Stepper>
          {/* Inter with tabular figures, not Cormorant. Cormorant's old-style
              figures are lovely for a price, but its '1' reads as an 'I' at
              this size, and a quantity between a minus and a plus has to be
              unambiguous. Tabular spacing also stops the row shifting as the
              number changes. */}
          <output
            aria-label={`${category.name} quantity`}
            className="min-w-[44px] text-center text-[18px] font-medium tabular-nums text-white font-[family-name:var(--font-inter)]"
          >
            {quantity}
          </output>
          <Stepper
            label={`Add one ${category.name}`}
            onClick={() => onAdjust(1)}
            disabled={soldOut || quantity >= ceiling}
          >
            <Plus aria-hidden="true" className="h-4 w-4" />
          </Stepper>
        </div>

        <p className="text-right text-[11px] leading-tight text-white/40 font-[family-name:var(--font-inter)]">
          {soldOut
            ? 'Sold out'
            : category.available === null
              ? 'Availability to be confirmed'
              : `${category.available} available`}
        </p>
      </div>
    </Panel>
  )
}

function Stepper({
  children,
  label,
  onClick,
  disabled,
}: {
  children: React.ReactNode
  label: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex h-11 w-11 items-center justify-center border transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-navy ${
        disabled
          ? 'border-white/10 text-white/20'
          : 'border-gold/40 text-gold hover:border-gold hover:bg-gold/10'
      }`}
    >
      {children}
    </button>
  )
}

function MethodChoice({
  id,
  selected,
  onSelect,
  title,
  detail,
}: {
  id: string
  selected: boolean
  onSelect: () => void
  title: string
  detail: string
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 border p-4 transition-colors duration-200 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-gold has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-navy ${
        selected ? 'border-gold/60 bg-gold/[0.06]' : 'border-white/15 hover:border-white/30'
      }`}
    >
      <input
        type="radio"
        name="payment-method"
        value={id}
        checked={selected}
        onChange={onSelect}
        className="mt-0.5 h-5 w-5 flex-shrink-0 accent-[#C9A84C] focus:outline-none"
      />
      <span>
        <span className="block text-white text-[15px] font-[family-name:var(--font-inter)]">
          {title}
        </span>
        <span className="mt-1 block text-white/50 text-[12px] leading-relaxed font-[family-name:var(--font-inter)]">
          {detail}
        </span>
      </span>
    </label>
  )
}

function Field({
  id,
  label,
  value,
  onChange,
  error,
  type = 'text',
  hint,
  optional,
  autoComplete,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
  type?: string
  hint?: string
  optional?: boolean
  autoComplete?: string
}) {
  return (
    <div>
      <label htmlFor={id} className={labelBase}>
        {label}
        {optional ? <span className="ml-1.5 text-white/40">(optional)</span> : null}
      </label>
      <input
        id={id}
        name={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={`${inputBase} ${error ? 'border-[#ffb4a8]' : 'border-white/20'}`}
      />
      {hint && !error ? (
        <p id={`${id}-hint`} className={hintBase}>
          {hint}
        </p>
      ) : null}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  )
}

function SalesClosed({ event }: { event: EventView }) {
  const headline =
    event.salesStatus === 'sold-out'
      ? 'This event is sold out'
      : event.salesStatus === 'closed'
        ? 'Ticket sales have closed'
        : 'Tickets are not on sale yet'

  return (
    <Panel className="p-10 text-center">
      <Eyebrow>{headline}</Eyebrow>
      <Ornament />
      <p className="mx-auto mt-2 max-w-xl text-white/60 text-[15px] leading-relaxed font-[family-name:var(--font-inter)]">
        {event.salesStatus === 'announced'
          ? 'Ticket categories, prices and availability for the opening are being finalised with NJS. This page will open for reservations once they are confirmed.'
          : 'Please contact us and we will help where we can.'}
      </p>
      <div className="mt-8 grid gap-5 sm:grid-cols-3">
        {event.categories.map((category) => (
          <div key={category.id} className="border border-gold/15 p-5">
            <p className="font-[family-name:var(--font-cormorant)] text-[22px] text-white">
              {category.name}
            </p>
            {category.admits > 1 ? (
              <p className="mt-1 text-gold text-[10px] uppercase tracking-[1.5px] font-[family-name:var(--font-inter)]">
                Admits {category.admits}
              </p>
            ) : null}
            <p className="mt-3 text-white/50 text-[12px] leading-relaxed font-[family-name:var(--font-inter)]">
              {category.summary}
            </p>
            <p className="mt-4 text-white/45 text-[13px] italic font-[family-name:var(--font-inter)]">
              Price to be announced
            </p>
          </div>
        ))}
      </div>
    </Panel>
  )
}
