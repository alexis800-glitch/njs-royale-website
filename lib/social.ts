// Official NJS Royale social accounts.
//
// Marketing supplied Instagram, LinkedIn and TikTok on 29 November 2026, and
// Facebook's interim share URL afterward. On 30 November, the NJS owner
// explicitly confirmed that all four belong to NJS Royale Beach Resort and
// authorised publication. This is owner confirmation, not a platform API check.
//
// WHY A MACHINE CANNOT DO THAT CONFIRMATION. Verification was attempted and is
// not possible from a server. Instagram returns HTTP 200 and an identical
// ~537 KB JavaScript shell for `njsbeachresort` and for a handle invented on
// the spot; TikTok returns 200 and the same 1,462-byte block page for
// `@njs_royale` and for nonsense; LinkedIn answers 403 behind a bot challenge.
// Nothing in any response names the resort. A `verified: true` set by fetching
// would therefore mean "this URL did not error", which is not what the word
// should mean next to a business's identity.
//
// There is also a specific confusion to guard against. NJS Royale Event Center
// is a related but SEPARATE property — different address, its own sites at
// njsroyale.com and njsroyale.com.ng, its own social presence, and its own
// logo in this repository. A handle like `njs_royale` could plausibly belong
// to either. Whoever confirms these must check they are the BEACH RESORT's
// accounts and not the event centre's.
//
// NJS owner confirmation is the publication authority. Automated bot-block
// responses were inconclusive; the Facebook share URL is an approved interim
// link until Marketing supplies a permanent Page URL.
//
// No third-party script, SDK, pixel or embed is used anywhere in this feature.
// These are plain anchors. Nothing loads from Meta, LinkedIn or TikTok until a
// guest chooses to click.

import { RESORT_PHONES, type ResortPhone } from './location.ts'

export type SocialPlatformId = 'facebook' | 'instagram' | 'linkedin' | 'tiktok' | 'whatsapp'

/** How the account is drawn when there is no approved brand mark. */
export type SocialMark = 'icon' | 'text'

export interface SocialAccount {
  id: SocialPlatformId
  /** As a guest would say it, and what the accessible name is built from. */
  label: string
  /** The canonical profile URL, or null while none has been supplied. */
  url: string | null
  /** For display beside the label where useful. Null when not known. */
  handle: string | null
  /** Who supplied the address. Null when nobody has. */
  suppliedBy: string | null
  /**
   * Set only once a person has opened the account and confirmed it belongs to
   * NJS Royale BEACH RESORT. Never set by a fetch: see the note above.
   */
  verified: boolean
  /** Plain-language reason this is not published yet. Null once it is. */
  blockedBy: string | null
  /**
   * 'text' where no approved brand mark exists. A tasteful wordmark is better
   * than either blocking the whole section or shipping a trademark drawn from
   * memory.
   */
  mark: SocialMark
  /**
   * Kept out of the UI altogether — not even as a preview placeholder.
   *
   * Distinct from merely lacking a URL: a held account is one the business has
   * asked not to show yet, so showing a greyed placeholder would still put the
   * platform's name on the page before that decision is made. The record stays
   * here so the number and the reason are not lost.
   */
  onHold: boolean
}

export const SOCIAL_ACCOUNTS: SocialAccount[] = [
  {
    id: 'instagram',
    label: 'Instagram',
    url: 'https://www.instagram.com/njsbeachresort',
    handle: '@njsbeachresort',
    suppliedBy: 'Marketing, 29 November 2026',
    verified: true,
    blockedBy: null,
    mark: 'icon',
    onHold: false,
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    url: 'https://www.linkedin.com/company/njs-royale-beach-resort/',
    handle: 'njs-royale-beach-resort',
    suppliedBy: 'Marketing, 29 November 2026',
    verified: true,
    blockedBy: null,
    mark: 'icon',
    onHold: false,
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    url: 'https://www.tiktok.com/@njs_royale',
    handle: '@njs_royale',
    suppliedBy: 'Marketing, 29 November 2026',
    verified: true,
    blockedBy: null,
    // No approved TikTok mark is available and lucide ships none, so the
    // account is drawn as a wordmark rather than blocking the section or
    // inventing a logo.
    mark: 'text',
    onHold: false,
  },
  {
    id: 'facebook',
    // The share link as Marketing supplied it, unaltered. It carries a
    // `mibextid` tracking parameter that serves us no purpose and should go
    // once the canonical Page URL arrives — but it is NOT stripped here,
    // because the link cannot be tested in either form, and silently altering
    // a URL somebody else verified by eye is the wrong kind of tidy.
    label: 'Facebook',
    url: 'https://www.facebook.com/share/1DeVSXubSJ/?mibextid=wwXIfr',
    handle: null,
    suppliedBy: 'Marketing via Alex, 29 November 2026 — approved for interim use',
    verified: true,
    blockedBy: null,
    mark: 'icon',
    onHold: false,
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    url: null,
    handle: null,
    suppliedBy: null,
    verified: false,
    blockedBy:
      'Held by instruction until Mrs. Doris confirms the official WhatsApp Business number. The resort publishes two numbers and neither is confirmed as active on WhatsApp Business, so there is not even a candidate to link \u2014 and a wa.me link to a number without an account sends guests nowhere. Hidden from the preview as well, so the platform name does not appear before that decision.',
    mark: 'icon',
    onHold: true,
  },
]

/** Everything the UI may consider. A held account is excluded outright. */
const DISPLAYABLE = SOCIAL_ACCOUNTS.filter((a) => !a.onHold)

/**
 * Which of the resort's published numbers WhatsApp will use.
 *
 * Null on purpose: neither has been confirmed as active on WhatsApp Business,
 * and naming one would be choosing for Mrs. Doris.
 *
 * Typed as a ResortPhone from lib/location.ts rather than a bare string, so
 * that whoever fills it in CANNOT reach for a third number. The instruction is
 * to use only the appropriate approved number, and a loose string would let
 * an old or personal line be wired to wa.me months from now with nothing to
 * stop it. A test enforces that whatever lands here is one of RESORT_PHONES.
 */
export const WHATSAPP_NUMBER: ResortPhone | null = null

/** @deprecated Read WHATSAPP_NUMBER. Kept so nothing silently reads a string. */
export const WHATSAPP_CANDIDATE_NUMBER: string | null = WHATSAPP_NUMBER
  ? (WHATSAPP_NUMBER as ResortPhone).e164
  : null

/** Fit to publish: owner-confirmed on 30 November 2026, and not on hold. */
export const LIVE_SOCIAL_ACCOUNTS = DISPLAYABLE.filter((a) => a.url !== null && a.verified)

/**
 * Supplied but unconfirmed. Rendered as real, clickable links on preview
 * builds only, so that confirming them is a matter of clicking each one.
 */
export const AWAITING_VERIFICATION = DISPLAYABLE.filter((a) => a.url !== null && !a.verified)

/** No address yet. */
export const AWAITING_LINK = DISPLAYABLE.filter((a) => a.url === null)

/** Recorded, but deliberately absent from every surface. */
export const ON_HOLD_ACCOUNTS = SOCIAL_ACCOUNTS.filter((a) => a.onHold)

/**
 * Whether to show unpublished accounts for review.
 *
 * Preview only, using the same derivation that keeps the invitation proofs off
 * production (see PROOFS_ENABLED in lib/firstLook.ts).
 *
 * THIS IS DECIDED WHEN THE PAGE IS RENDERED, WHICH FOR THESE PAGES IS BUILD
 * TIME. The home page, /careers and the policy pages are statically
 * prerendered, so the value is baked in by `next build` rather than read per
 * request. Vercel sets VERCEL_ENV during the build, so a production build
 * closes the gate and a preview build opens it — but it does mean that serving
 * a locally-made build with VERCEL_ENV=production set only at start time will
 * still show them, because they were already written into the HTML. Verify
 * this gate by building with the variable set, never by starting with it set.
 */
export const SHOW_UNVERIFIED_SOCIAL = process.env.VERCEL_ENV !== 'production'

/**
 * Whether the social section has anything to render at all.
 *
 * The owner-confirmed accounts now render on production. If none is active in
 * the future, the entire social column disappears rather than leaving an empty
 * heading and ornament.
 */
export const HAS_VISIBLE_SOCIAL =
  LIVE_SOCIAL_ACCOUNTS.length > 0 ||
  (SHOW_UNVERIFIED_SOCIAL && AWAITING_VERIFICATION.length + AWAITING_LINK.length > 0)

/**
 * What the social section may and may not say.
 *
 * Social channels take enquiries; they do not take reservations. A guest who
 * sends a direct message must not come away believing a room is held. Kept to
 * one short line so it sits inside the footer design rather than disrupting
 * it, but kept: the links now appear beside an "Enquire Now" call to action,
 * which is exactly where that inference would be made.
 */
export const SOCIAL_ENQUIRY_NOTE = 'For enquiries — not a reservation channel.'
