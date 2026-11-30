import { Facebook, Instagram, Linkedin, MessageCircle, Music2, type LucideIcon } from 'lucide-react'
import {
  AWAITING_LINK,
  AWAITING_VERIFICATION,
  LIVE_SOCIAL_ACCOUNTS,
  SHOW_UNVERIFIED_SOCIAL,
  type SocialAccount,
  type SocialPlatformId,
} from '@/lib/social'

// The social row: one treatment, three states.
//
// It appears in exactly one place, the footer. There is no second copy
// anywhere on the site, and a browser test asserts that.
//
// Each cell carries a mark above and the platform's name beneath, with
// hairline dividers between, following the footer design reference.
//
// The three states, and why there are three:
//
//   live                 confirmed. A normal link. The only state production
//                        ever renders.
//   awaiting verification supplied by Marketing but not yet confirmed as the
//                        resort's own account. A REAL, clickable link, shown
//                        on preview only — because clicking it is how a person
//                        confirms it, and a preview that showed a dead
//                        placeholder would make that impossible.
//   awaiting link        no address at all. Not a link; there is nowhere to go.
//
// Links open in a new tab, carry rel="noopener noreferrer" and an sr-only
// note, matching the convention already used for the map and policy links.

const ICONS: Record<SocialPlatformId, LucideIcon> = {
  facebook: Facebook,
  instagram: Instagram,
  linkedin: Linkedin,
  // A neutral stand-in, not an imitation of the trademark — the visible
  // label beneath identifies the platform. Deliberately NOT MessageCircle,
  // which WhatsApp uses: two identical glyphs in one row reads as a bug.
  tiktok: Music2,
  whatsapp: MessageCircle,
}

const ICON_SIZE = 18
/** The footer treatment sets icons larger, with a label beneath. */
const FOOTER_ICON_SIZE = 22
const CELL = 'inline-flex h-11 min-w-11 items-center justify-center px-2'
const FOOTER_CELL =
  'inline-flex min-h-[56px] w-[66px] flex-col items-center justify-center gap-1.5 px-1 lg:w-[70px]'
const FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-[#050D18]'

/**
 * The mark for an account.
 *
 * TikTok is drawn as a wordmark. lucide ships no TikTok icon, and drawing a
 * trademark from memory would put an unofficial, probably wrong mark beside
 * the resort's name — so a tasteful text label stands in rather than blocking
 * the whole section.
 */
function Mark({ account, size = ICON_SIZE }: { account: SocialAccount; size?: number }) {
  if (account.mark === 'text') {
    return (
      <span
        aria-hidden="true"
        className="text-[11px] uppercase tracking-[1.5px] font-[family-name:var(--font-inter)]"
      >
        {account.label}
      </span>
    )
  }
  const Icon = ICONS[account.id]
  return <Icon size={size} strokeWidth={1.25} aria-hidden="true" />
}

/**
 * The footer cell: a mark above, the platform's name beneath.
 *
 * The visible label is what makes this treatment work for TikTok. There is no
 * approved TikTok mark and lucide ships none, so the glyph above is a neutral
 * stand-in rather than an imitation of the trademark — the name underneath is
 * what identifies the platform. Swap in the official monochrome SVG when
 * Marketing supplies it and nothing else here changes.
 */
function FooterCell({ account }: { account: SocialAccount }) {
  const Icon = ICONS[account.id]
  return (
    <>
      <Icon size={FOOTER_ICON_SIZE} strokeWidth={1.5} aria-hidden="true" />
      <span className="text-[10.5px] tracking-[0.06em] font-[family-name:var(--font-inter)]">
        {account.label}
      </span>
    </>
  )
}

const TONE = {
  live: 'text-white/55 hover:text-gold',
  unverified:
    'border-b border-dotted border-white/40 pb-1 text-white/40 hover:border-gold hover:text-gold',
  missing: 'text-white/20',
}

function LiveLink({ account }: { account: SocialAccount }) {
  return (
    <a
      href={account.url!}
      target="_blank"
      rel="noopener noreferrer"
      className={`${FOOTER_CELL} ${FOCUS} ${TONE.live} transition-colors duration-300`}
    >
      <FooterCell account={account} />
      <span className="sr-only">NJS Royale on {account.label} (opens in a new tab)</span>
    </a>
  )
}

/** Supplied but unconfirmed. A real link, so it can be checked by clicking. */
function UnverifiedLink({ account }: { account: SocialAccount }) {
  return (
    <a
      href={account.url!}
      target="_blank"
      rel="noopener noreferrer"
      title={`${account.label} — supplied by Marketing, not yet confirmed. Open to check.`}
      className={`${FOOTER_CELL} ${FOCUS} ${TONE.unverified} transition-colors duration-300`}
    >
      <FooterCell account={account} />
      <span className="sr-only">
        NJS Royale on {account.label}, supplied but not yet confirmed (opens in a new tab)
      </span>
    </a>
  )
}

/** No address yet. Not focusable: there is nowhere to go. */
function MissingLink({ account }: { account: SocialAccount }) {
  return (
    <span
      className={`${FOOTER_CELL} ${TONE.missing}`}
      title={`${account.label} — no link supplied yet`}
    >
      <FooterCell account={account} />
      <span className="sr-only">{account.label}, no link supplied yet</span>
    </span>
  )
}

export default function SocialLinks() {
  const live = LIVE_SOCIAL_ACCOUNTS
  const unverified = SHOW_UNVERIFIED_SOCIAL ? AWAITING_VERIFICATION : []
  const missing = SHOW_UNVERIFIED_SOCIAL ? AWAITING_LINK : []

  if (live.length === 0 && unverified.length === 0 && missing.length === 0) return null


  // Hairline separators between cells, as in the reference. divide-x draws
  // them between list items without an extra element per gap, and the colour
  // is the same gold hairline used for the column dividers.
  const row = (
    <ul className="flex flex-wrap items-stretch justify-center divide-x divide-gold/20">
      {live.map((a) => (
        <li key={a.id} className="flex">
          <LiveLink account={a} />
        </li>
      ))}
      {unverified.map((a) => (
        <li key={a.id} className="flex">
          <UnverifiedLink account={a} />
        </li>
      ))}
      {missing.map((a) => (
        <li key={a.id} className="flex">
          <MissingLink account={a} />
        </li>
      ))}
    </ul>
  )

  return (
    <nav aria-label="NJS Royale on social media" className="flex justify-center">
      {row}
    </nav>
  )
}
