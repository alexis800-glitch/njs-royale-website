import { Facebook, Instagram, Linkedin, MessageCircle, type LucideIcon } from 'lucide-react'
import {
  AWAITING_LINK,
  AWAITING_VERIFICATION,
  LIVE_SOCIAL_ACCOUNTS,
  SHOW_UNVERIFIED_SOCIAL,
  SOCIAL_ENQUIRY_NOTE,
  type SocialAccount,
  type SocialPlatformId,
} from '@/lib/social'

// The social row, in two weights and three states.
//
// `footer` is the quiet one: the same muted tone as the legal links, so the
// row reads as footer furniture rather than competing with the wordmark.
// `enquiry` sits under the contact grid and borrows that grid's gold-tinted
// icons and uppercase eyebrow.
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
  tiktok: MessageCircle, // unused: TikTok renders as a wordmark
  whatsapp: MessageCircle,
}

const ICON_SIZE = 18
const CELL = 'inline-flex h-11 min-w-11 items-center justify-center px-2'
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
function Mark({ account }: { account: SocialAccount }) {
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
  return <Icon size={ICON_SIZE} strokeWidth={1.25} aria-hidden="true" />
}

function LiveLink({ account }: { account: SocialAccount }) {
  return (
    <a
      href={account.url!}
      target="_blank"
      rel="noopener noreferrer"
      className={`${CELL} ${FOCUS} text-white/45 transition-colors duration-300 hover:text-gold`}
    >
      <Mark account={account} />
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
      // A dotted RULE under the cell rather than text-decoration. An underline
      // draws under text and so showed beneath the TikTok wordmark but under
      // none of the icons, which left a reviewer unable to see which entries
      // were clickable — the one thing this state exists to communicate.
      className={`${CELL} ${FOCUS} border-b border-dotted border-white/40 pb-1 text-white/40 transition-colors duration-300 hover:border-gold hover:text-gold`}
    >
      <Mark account={account} />
      <span className="sr-only">
        NJS Royale on {account.label}, supplied but not yet confirmed (opens in a new tab)
      </span>
    </a>
  )
}

/** No address yet. Not focusable: there is nowhere to go. */
function MissingLink({ account }: { account: SocialAccount }) {
  return (
    <span className={`${CELL} text-white/15`} title={`${account.label} — no link supplied yet`}>
      <Mark account={account} />
      <span className="sr-only">{account.label}, no link supplied yet</span>
    </span>
  )
}

export default function SocialLinks({ variant }: { variant: 'footer' | 'enquiry' }) {
  const live = LIVE_SOCIAL_ACCOUNTS
  const unverified = SHOW_UNVERIFIED_SOCIAL ? AWAITING_VERIFICATION : []
  const missing = SHOW_UNVERIFIED_SOCIAL ? AWAITING_LINK : []

  if (live.length === 0 && unverified.length === 0 && missing.length === 0) return null

  const row = (
    <ul className="flex flex-wrap items-center justify-center gap-1">
      {live.map((a) => (
        <li key={a.id}>
          <LiveLink account={a} />
        </li>
      ))}
      {unverified.map((a) => (
        <li key={a.id}>
          <UnverifiedLink account={a} />
        </li>
      ))}
      {missing.map((a) => (
        <li key={a.id}>
          <MissingLink account={a} />
        </li>
      ))}
    </ul>
  )

  if (variant === 'footer') {
    return (
      <nav aria-label="NJS Royale on social media" className="flex items-center">
        {row}
      </nav>
    )
  }

  return (
    <section
      aria-labelledby="social-heading"
      className="mt-12 border-t border-white/7 pt-10 text-center"
    >
      <h3
        id="social-heading"
        className="text-white/45 text-[10px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]"
      >
        Follow NJS Royale
      </h3>
      <div className="mt-3 flex justify-center">{row}</div>
      <p className="mx-auto mt-4 max-w-md text-white/40 text-[12.5px] leading-relaxed font-[family-name:var(--font-inter)]">
        {SOCIAL_ENQUIRY_NOTE}
      </p>
      {SHOW_UNVERIFIED_SOCIAL && live.length === 0 && (
        <p className="mx-auto mt-3 max-w-md text-gold/60 text-[11px] uppercase tracking-[1.5px] font-[family-name:var(--font-inter)]">
          Preview only — dotted links are supplied but unconfirmed; open each to check
        </p>
      )}
    </section>
  )
}
