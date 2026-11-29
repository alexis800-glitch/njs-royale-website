import { Facebook, Instagram, Linkedin, MessageCircle, Music2, type LucideIcon } from 'lucide-react'
import {
  LIVE_SOCIAL_ACCOUNTS,
  PENDING_SOCIAL_ACCOUNTS,
  SHOW_PENDING_SOCIAL,
  SOCIAL_ENQUIRY_NOTE,
  type SocialAccount,
  type SocialPlatformId,
} from '@/lib/social'

/**
 * Which mark stands for which platform.
 *
 * Facebook, Instagram and LinkedIn are lucide's own. TikTok and WhatsApp are
 * stand-ins: lucide ships neither, and drawing either trademark from memory
 * would put an unofficial, probably wrong mark beside the resort's name. Both
 * are flagged `iconIsPlaceholder` in lib/social.ts and both are waiting on
 * Marketing anyway — TikTok for its official monochrome SVG, WhatsApp for the
 * Business number.
 */
const ICONS: Record<SocialPlatformId, LucideIcon> = {
  facebook: Facebook,
  instagram: Instagram,
  linkedin: Linkedin,
  tiktok: Music2,
  whatsapp: MessageCircle,
}

// The social row, in two weights.
//
// `footer` is the quiet one: icons at the same muted tone as the legal links,
// so the row reads as part of the footer furniture rather than competing with
// the wordmark. `enquiry` sits under the contact grid and borrows that grid's
// gold-tinted icons and uppercase eyebrow, so it looks like it was always
// there.
//
// Links open in a new tab, which is the one place that is right: a guest who
// taps Instagram from the enquiry section is not finished with the enquiry
// section. Each carries rel="noopener noreferrer" and an sr-only note, matching
// the convention already used for the map link and the policy links.
//
// Nothing renders when there is nothing confirmed to show. On production that
// means the section is simply absent until Marketing's links are verified —
// a row of grey, unclickable icons would look broken to a guest, and a linked
// icon pointing at an unverified account would be worse.

const ICON_SIZE = 18

function AccountLink({ account }: { account: SocialAccount }) {
  const Icon = ICONS[account.id]
  return (
    <a
      href={account.url!}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-11 w-11 items-center justify-center text-white/45 transition-colors duration-300 hover:text-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-[#050D18]"
    >
      <Icon size={ICON_SIZE} strokeWidth={1.25} aria-hidden="true" />
      <span className="sr-only">
        NJS Royale on {account.label} (opens in a new tab)
      </span>
    </a>
  )
}

/**
 * An account that is not ready to publish.
 *
 * Deliberately not a link and not focusable: there is nowhere to go. It exists
 * so the design can be reviewed before the URLs arrive, and it appears on
 * preview builds only.
 */
function PendingAccount({ account }: { account: SocialAccount }) {
  const Icon = ICONS[account.id]
  return (
    <span
      className="inline-flex h-11 w-11 items-center justify-center text-white/15"
      title={`${account.label} — link not yet confirmed`}
    >
      <Icon size={ICON_SIZE} strokeWidth={1.25} aria-hidden="true" />
      <span className="sr-only">{account.label}, link not yet confirmed</span>
    </span>
  )
}

export default function SocialLinks({ variant }: { variant: 'footer' | 'enquiry' }) {
  const live = LIVE_SOCIAL_ACCOUNTS
  const pending = SHOW_PENDING_SOCIAL ? PENDING_SOCIAL_ACCOUNTS : []

  // Nothing confirmed and nothing to preview: render nothing at all.
  if (live.length === 0 && pending.length === 0) return null

  const row = (
    <ul className="flex flex-wrap items-center justify-center gap-1">
      {live.map((account) => (
        <li key={account.id}>
          <AccountLink account={account} />
        </li>
      ))}
      {pending.map((account) => (
        <li key={account.id}>
          <PendingAccount account={account} />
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
      {SHOW_PENDING_SOCIAL && live.length === 0 && (
        <p className="mx-auto mt-3 max-w-md text-gold/60 text-[11px] uppercase tracking-[1.5px] font-[family-name:var(--font-inter)]">
          Preview only — links awaiting confirmation from Marketing
        </p>
      )}
    </section>
  )
}
