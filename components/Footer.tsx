import Link from 'next/link'
import { Mail, MapPin, Phone } from 'lucide-react'
import CookiePreferences from './CookiePreferences'
import SocialLinks from './SocialLinks'
import {
  RESORT_ADDRESS_LINES,
  RESORT_EMAIL,
  RESORT_EMAIL_HREF,
  RESORT_ENQUIRY_MAILTO,
  RESORT_PHONES,
} from '@/lib/location'
import { HAS_VISIBLE_SOCIAL, SOCIAL_ENQUIRY_NOTE } from '@/lib/social'

// The footer, built to the premium reference: a single navy band, gold
// hairlines top and bottom, four columns separated by vertical gold rules, and
// a quiet legal bar beneath.
//
// Two decisions worth recording.
//
// THE LOCKUP IS THE APPROVED CREST PLUS REAL TYPE, not a logo image. The crest
// is /njs-logos/njs-crest-mark.png, the same asset the navbar uses; the
// wordmark, "BEACH RESORT" and the tagline are set in Cormorant and Inter.
// That keeps it crisp at every size, lets it reflow on a phone, leaves the
// words selectable and readable to a screen reader, and avoids shipping a
// 4,500px PNG to render forty pixels of text.
//
// THE BOTANICAL ARTWORK IS NOT REPRODUCED. The reference has gold palm fronds
// in two corners and a wave along the foot. No such asset exists in this
// repository, and drawing them freehand would be inventing brand artwork. The
// richness is carried instead by two soft gold corner glows and the hairline
// rules. If Design supplies the fronds and the wave as SVGs they drop into the
// two marked slots without touching anything else.

const legalLink =
  "relative after:absolute after:inset-x-0 after:-inset-y-[6px] after:content-[''] text-white/45 hover:text-gold text-[11px] tracking-wide transition-colors duration-300 font-[family-name:var(--font-inter)]"

const eyebrow =
  'text-gold text-[11px] uppercase tracking-[0.2em] font-medium font-[family-name:var(--font-inter)]'

/** A gold hairline that fades out at both ends, as in the reference. */
function Rule({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`h-px w-full bg-gradient-to-r from-transparent via-gold/45 to-transparent ${className}`}
    />
  )
}

/** The short rule-diamond-rule motif under "Follow NJS Royale". */
function Ornament() {
  return (
    <div aria-hidden="true" className="mt-3 flex items-center justify-center gap-3">
      <span className="h-px w-12 bg-gradient-to-r from-transparent to-gold/50" />
      <span className="h-1.5 w-1.5 rotate-45 bg-gold/70" />
      <span className="h-px w-12 bg-gradient-to-l from-transparent to-gold/50" />
    </div>
  )
}

export default function Footer() {
  const year = new Date().getFullYear()

  return (
    <footer className="relative overflow-hidden bg-[#09131F]">
      {/* Soft gold corner light, standing in for the reference's palm fronds
          until Design supplies them. Decorative only. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-24 -top-24 h-64 w-64 rounded-full bg-[radial-gradient(circle,rgba(201,168,76,0.10),transparent_70%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 -right-24 h-64 w-64 rounded-full bg-[radial-gradient(circle,rgba(201,168,76,0.10),transparent_70%)]"
      />

      <Rule />

      <div className="relative mx-auto max-w-7xl px-6 py-12 sm:px-10 sm:py-14">
        <div className="flex flex-col divide-y divide-gold/15 lg:flex-row lg:items-center lg:divide-x lg:divide-y-0 lg:divide-gold/20">
          {/* ── Brand ─────────────────────────────────────────────── */}
          <div className="pb-9 text-center lg:w-[21%] lg:shrink-0 lg:pb-0 lg:pr-6 lg:text-left">
            <div className="flex flex-col items-center gap-3 lg:items-start">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/njs-logos/njs-crest-mark.png"
                alt=""
                aria-hidden="true"
                width={56}
                height={56}
                className="h-14 w-14"
              />
              <div>
                <p className="font-[family-name:var(--font-cormorant)] text-white text-[30px] leading-none tracking-[0.1em] sm:text-[34px]">
                  NJS ROYALE
                </p>
                <p className="mt-2.5 flex items-center justify-center gap-3 lg:justify-start">
                  <span aria-hidden="true" className="h-px w-5 bg-gold/50" />
                  <span className="text-gold text-[10.5px] uppercase tracking-[0.3em] font-[family-name:var(--font-inter)]">
                    Beach Resort
                  </span>
                  <span aria-hidden="true" className="h-px w-5 bg-gold/50" />
                </p>
              </div>
            </div>
            <p className="mt-4 font-[family-name:var(--font-cormorant)] italic text-white/70 text-[16px] leading-snug">
              A Luxury Beachfront Escape
              <br />
              in Lagos, Nigeria
            </p>
          </div>

          {/* ── Contact ───────────────────────────────────────────── */}
          <div className="py-9 text-center lg:w-[24%] lg:shrink-0 lg:px-6 lg:py-0 lg:text-left">
            <p className={eyebrow}>Contact &amp; Enquiries</p>
            <ul className="mt-5 space-y-3.5">
              <li className="flex items-center justify-center gap-3 lg:justify-start">
                <Mail aria-hidden="true" size={16} strokeWidth={1.5} className="flex-shrink-0 text-gold" />
                <a
                  href={RESORT_EMAIL_HREF}
                  className="text-white/75 text-[14.5px] transition-colors duration-300 hover:text-gold font-[family-name:var(--font-inter)]"
                >
                  {RESORT_EMAIL}
                </a>
              </li>
              {/* Two numbers, each labelled. They ring different places, so a
                  bare pair of digits would leave a guest guessing which to
                  call. The label sits above the number rather than beside it,
                  which keeps the column narrow enough for the four-column
                  layout at desktop. */}
              {RESORT_PHONES.map((line) => (
                <li
                  key={line.e164}
                  className="flex items-start justify-center gap-3 lg:justify-start"
                >
                  <Phone
                    aria-hidden="true"
                    size={16}
                    strokeWidth={1.5}
                    className="mt-[3px] flex-shrink-0 text-gold"
                  />
                  <span className="text-left">
                    <span className="block text-white/45 text-[10px] uppercase tracking-[0.16em] font-[family-name:var(--font-inter)]">
                      {line.label}
                    </span>
                    <a
                      href={line.href}
                      className="text-white/75 text-[14.5px] transition-colors duration-300 hover:text-gold font-[family-name:var(--font-inter)]"
                    >
                      {line.display}
                    </a>
                  </span>
                </li>
              ))}
              <li className="flex items-center justify-center gap-3 lg:justify-start">
                <MapPin aria-hidden="true" size={16} strokeWidth={1.5} className="flex-shrink-0 text-gold" />
                <span className="text-white/75 text-[14.5px] font-[family-name:var(--font-inter)]">
                  {RESORT_ADDRESS_LINES[1]}
                </span>
              </li>
            </ul>
          </div>

          {/* ── Social ──────────────────────────────────────────────
              Dropped entirely when there is nothing confirmed to show, rather
              than leaving the heading and ornament stranded over empty space.
              On production today that is the case. */}
          {HAS_VISIBLE_SOCIAL && (
            <div className="py-9 text-center lg:flex-1 lg:px-6 lg:py-0">
              <p className="font-[family-name:var(--font-cormorant)] italic text-white text-[26px] leading-none sm:text-[28px]">
                Follow NJS Royale
              </p>
              <Ornament />
              <div className="mt-4">
                <SocialLinks />
              </div>
              {/* One short line, kept deliberately. The links now sit beside
                  an "Enquire Now" call to action, which is exactly where a
                  guest might infer that a direct message holds a room. */}
              <p className="mt-3 text-white/40 text-[11.5px] font-[family-name:var(--font-inter)]">
                {SOCIAL_ENQUIRY_NOTE}
              </p>
            </div>
          )}

          {/* ── Call to action ────────────────────────────────────── */}
          <div className="pt-9 text-center lg:w-[19%] lg:shrink-0 lg:pl-6 lg:pt-0">
            {/* An email action, not a jump link. The navbar's ENQUIRE still
                scrolls to the enquiry section; this one opens a message, which
                is the useful thing to offer someone who has read to the foot
                of the page. The arrow from the reference becomes an envelope:
                same size, same slot, same layout — but a sighted visitor can
                see where the button goes before pressing it, which an arrow
                could not tell them. */}
            <a
              href={RESORT_ENQUIRY_MAILTO}
              className="inline-flex min-h-[52px] w-full items-center justify-center gap-3 whitespace-nowrap rounded-sm bg-gradient-to-b from-[#E6C56A] to-[#C9A84C] px-5 text-navy sm:w-auto sm:px-7 font-[family-name:var(--font-cormorant)] text-[17px] uppercase tracking-[0.14em] transition-opacity duration-300 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#09131F]"
            >
              Enquire Now
              <Mail aria-hidden="true" size={18} strokeWidth={2} />
              <span className="sr-only">by email, opens your email application</span>
            </a>
            <p className="mt-4 font-[family-name:var(--font-cormorant)] italic text-white/80 text-[16px]">
              Experience Luxury by the Beach
            </p>
            {/* The gold swash beneath the line in the reference. */}
            <svg
              aria-hidden="true"
              viewBox="0 0 160 10"
              className="mx-auto mt-1.5 h-2.5 w-40 text-gold/70"
            >
              <path
                d="M2 7C30 1 60 1 80 4s50 3 78-2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          </div>
        </div>
      </div>

      <Rule />

      {/* ── Legal bar ───────────────────────────────────────────── */}
      <div className="relative mx-auto flex max-w-7xl flex-col items-center gap-4 px-6 py-6 sm:px-10 md:flex-row md:justify-between">
        <p className="order-2 text-white/45 text-[10.5px] uppercase tracking-[0.18em] font-[family-name:var(--font-inter)] md:order-1">
          © {year} NJS Royale Beach Resort <span className="mx-2 text-white/20">|</span> All rights
          reserved.
        </p>
        <nav
          aria-label="Footer"
          className="order-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 md:order-2 md:gap-x-3"
        >
          <Link
            href="/careers"
            className="text-white/70 hover:text-gold text-[11px] uppercase tracking-[0.14em] transition-colors duration-300 font-[family-name:var(--font-inter)]"
          >
            Careers
          </Link>
          <span aria-hidden="true" className="text-white/20 text-[11px]">·</span>
          <Link href="/privacy" className={legalLink}>
            Privacy Policy
          </Link>
          <span aria-hidden="true" className="text-white/20 text-[11px]">·</span>
          <Link href="/terms" className={legalLink}>
            Terms of Service
          </Link>
          <span aria-hidden="true" className="text-white/20 text-[11px]">·</span>
          <CookiePreferences className={legalLink} />
        </nav>
      </div>
    </footer>
  )
}
