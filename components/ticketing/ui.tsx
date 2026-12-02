// Shared presentation for the ticketing pages.
//
// The NJS vocabulary, in one place: navy ground, gold hairlines, Cormorant for
// anything that carries a name, Inter for anything that carries information,
// and uppercase letter-spaced eyebrows above a heading. Nothing here invents a
// new visual language — the resort already has one, and a ticketing page that
// looked like a different company would be the most expensive kind of mistake.

import type { ReactNode } from 'react'
import { AMOUNTS_ARE_INDICATIVE, INDICATIVE_LABEL } from '@/lib/ticketing/catalogue'
import { formatMoney, type Money } from '@/lib/ticketing/types'

export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="text-gold text-[10px] uppercase tracking-[4px] font-[family-name:var(--font-inter)]">
      {children}
    </p>
  )
}

export function Rule({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`h-px w-full bg-gradient-to-r from-transparent via-gold/40 to-transparent ${className}`}
    />
  )
}

/** The small gold diamond the site uses between a heading and its content. */
export function Ornament() {
  return (
    <div aria-hidden="true" className="flex items-center justify-center gap-2 py-1">
      <span className="h-px w-8 bg-gold/30" />
      <span className="h-1.5 w-1.5 rotate-45 border border-gold/60" />
      <span className="h-px w-8 bg-gold/30" />
    </div>
  )
}

export function SectionHeading({
  eyebrow,
  title,
  accent,
  children,
}: {
  eyebrow: string
  title: string
  accent?: string
  children?: ReactNode
}) {
  return (
    <div className="text-center">
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2
        className="mt-4 font-[family-name:var(--font-cormorant)] text-white leading-tight"
        style={{ fontSize: 'clamp(30px, 4vw, 48px)' }}
      >
        {title}
        {accent ? (
          <>
            {' '}
            <em className="text-gold italic">{accent}</em>
          </>
        ) : null}
      </h2>
      {children ? (
        <div className="mt-5 text-white/55 text-[15px] leading-relaxed font-[family-name:var(--font-inter)]">
          {children}
        </div>
      ) : null}
    </div>
  )
}

/**
 * An amount, with the indicative-placeholder label where one applies.
 *
 * Every rendered price goes through here. That is the point: the label cannot
 * be forgotten on one surface, because there is only one surface. Where no
 * price is approved it says so in words rather than showing a number.
 */
export function Amount({
  amount,
  size = 'normal',
  suffix,
}: {
  amount: Money | null
  size?: 'normal' | 'large'
  suffix?: string
}) {
  if (amount === null) {
    return (
      <span className="text-white/55 text-[14px] italic font-[family-name:var(--font-inter)]">
        Price to be announced
      </span>
    )
  }
  return (
    <span className="inline-flex flex-col">
      <span
        className={`text-white font-[family-name:var(--font-cormorant)] leading-none ${
          size === 'large' ? 'text-[34px]' : 'text-[24px]'
        }`}
      >
        {formatMoney(amount)}
        {suffix ? (
          <span className="ml-1 text-white/45 text-[12px] font-[family-name:var(--font-inter)]">
            {suffix}
          </span>
        ) : null}
      </span>
      {AMOUNTS_ARE_INDICATIVE ? (
        <span className="mt-1.5 text-[10px] uppercase tracking-[1.5px] text-[#E2B7A0] font-[family-name:var(--font-inter)]">
          {INDICATIVE_LABEL}
        </span>
      ) : null}
    </span>
  )
}

/**
 * The prototype banner.
 *
 * Deliberately loud, deliberately not dismissible, and deliberately at the top
 * of every ticketing surface. Somebody will screenshot one of these pages and
 * send it to somebody else; the screenshot has to say what it is.
 */
export function PrototypeBanner({
  provider,
  note,
}: {
  provider: string
  note?: string
}) {
  return (
    <div className="border-y border-gold/25 bg-[#1A1206]">
      <div className="mx-auto max-w-5xl px-6 py-3.5">
        <p className="text-[12px] leading-relaxed text-[#E8CF9A] font-[family-name:var(--font-inter)]">
          <span className="uppercase tracking-[2px] text-gold">Prototype</span>
          <span className="mx-2 text-gold/40">|</span>
          No money moves and no ticket is real. Payment provider: {provider}. Prices, capacities
          and benefits are not approved by NJS.
          {note ? ` ${note}` : null}
        </p>
      </div>
    </div>
  )
}

export function Panel({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className={`border border-gold/20 bg-white/[0.03] ${className}`}>{children}</div>
  )
}

export function GoldButton({
  children,
  type = 'button',
  onClick,
  disabled,
  href,
  className = '',
}: {
  children: ReactNode
  type?: 'button' | 'submit'
  onClick?: () => void
  disabled?: boolean
  href?: string
  className?: string
}) {
  const shared =
    'inline-flex min-h-[48px] items-center justify-center gap-2 px-7 text-[12px] uppercase tracking-[0.1em] font-medium transition-colors duration-300 font-[family-name:var(--font-inter)] focus:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-navy'
  const enabled = 'bg-gradient-to-r from-[#C9A84C] to-[#E0C370] text-navy hover:from-white hover:to-white'
  const off = 'bg-white/10 text-white/40 cursor-not-allowed'

  if (href) {
    return (
      <a href={href} className={`${shared} ${enabled} ${className}`}>
        {children}
      </a>
    )
  }
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${shared} ${disabled ? off : enabled} ${className}`}
    >
      {children}
    </button>
  )
}

export function GhostButton({
  children,
  onClick,
  type = 'button',
  className = '',
}: {
  children: ReactNode
  onClick?: () => void
  type?: 'button' | 'submit'
  className?: string
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      className={`inline-flex min-h-[48px] items-center justify-center gap-2 border border-white/35 px-7 text-[12px] uppercase tracking-[0.1em] font-medium text-white transition-colors duration-300 hover:border-gold hover:text-gold font-[family-name:var(--font-inter)] focus:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-navy ${className}`}
    >
      {children}
    </button>
  )
}

/** A labelled fact, as used in the event header and on the order page. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-gold/70 text-[10px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
        {label}
      </p>
      <p className="mt-2 text-white text-[15px] leading-snug font-[family-name:var(--font-inter)]">
        {children}
      </p>
    </div>
  )
}

export function StatusPill({ tone, children }: { tone: 'gold' | 'green' | 'amber' | 'grey'; children: ReactNode }) {
  const tones: Record<string, string> = {
    gold: 'border-gold/50 text-gold',
    green: 'border-[#6FBF8B]/50 text-[#9FD9B4]',
    amber: 'border-[#E0A760]/50 text-[#F0C68E]',
    grey: 'border-white/25 text-white/60',
  }
  return (
    <span
      className={`inline-flex items-center border px-3 py-1 text-[10px] uppercase tracking-[2px] font-[family-name:var(--font-inter)] ${tones[tone]}`}
    >
      {children}
    </span>
  )
}
