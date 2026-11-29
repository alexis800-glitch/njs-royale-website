// Official NJS Royale social accounts.
//
// NOTHING IN THIS FILE IS INVENTED. Every url below is null, because Marketing
// has not yet supplied the links, and a social profile URL is business
// identity: a guessed handle is at best a dead link and at worst someone
// else's account carrying the resort's name. The structure is ready; the
// values are not.
//
// Two gates stand between an entry here and a link on the live site:
//
//   url        the address Marketing supplies
//   verified   a person opened it and confirmed it is the NJS account
//
// `verified` is separate on purpose. A URL that loads is not a URL that is
// correct — a share link, a redirect, a renamed handle and a lookalike account
// all resolve perfectly well in a browser. Only an account confirmed by
// someone with access to it should be published beside the resort's name.
//
// No third-party script, SDK, pixel or embed is used anywhere in this feature.
// These are plain anchors. Nothing loads from Meta, LinkedIn or TikTok until a
// guest chooses to click, which keeps the content-security policy untouched
// and keeps guests untracked on our pages.

export type SocialPlatformId = 'facebook' | 'instagram' | 'linkedin' | 'tiktok' | 'whatsapp'

export interface SocialAccount {
  id: SocialPlatformId
  /** As a guest would say it, and what the accessible name is built from. */
  label: string
  /**
   * The canonical profile URL. Null until Marketing supplies one.
   *
   * For Facebook this must be the Page's own address — facebook.com/<pagename>
   * or facebook.com/profile.php?id=<id>. A share link (fb.me/…, l.facebook.com/…,
   * or anything carrying a tracking token) is not a Page URL: it can expire, it
   * leaks a referrer, and it tells us nothing about which Page it lands on.
   */
  url: string | null
  /** '@njsroyale', for display. Null until known. */
  handle: string | null
  /** Set only once a person has opened the URL and confirmed the account. */
  verified: boolean
  /** Plain-language reason this is not live yet. Null once it is. */
  blockedBy: string | null
  /**
   * True where no official mark is available and the UI must substitute a
   * stand-in. Which icon is a presentation decision and lives in the
   * component; this module stays pure data so it can be reasoned about, and
   * tested, without React.
   */
  iconIsPlaceholder: boolean
}

export const SOCIAL_ACCOUNTS: SocialAccount[] = [
  {
    id: 'facebook',
    label: 'Facebook',
    url: null,
    handle: null,
    verified: false,
    blockedBy:
      'Awaiting the Page URL from Marketing. The link circulated so far looks like a share link; the canonical facebook.com/<pagename> address is needed instead.',
    iconIsPlaceholder: false,
  },
  {
    id: 'instagram',
    label: 'Instagram',
    url: null,
    handle: null,
    verified: false,
    blockedBy: 'Awaiting the profile URL from Marketing.',
    iconIsPlaceholder: false,
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    url: null,
    handle: null,
    verified: false,
    blockedBy:
      'Awaiting the company page URL from Marketing. A LinkedIn company page and a personal profile are different things; the resort wants the company page.',
    iconIsPlaceholder: false,
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    url: null,
    handle: null,
    verified: false,
    blockedBy:
      'Awaiting the profile URL from Marketing, and TikTok’s official monochrome brand SVG. lucide-react ships no TikTok icon, and drawing a trademark from memory would put an unofficial mark next to the resort’s name.',
    iconIsPlaceholder: true,
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    url: null,
    handle: null,
    verified: false,
    blockedBy:
      'Held back by instruction until the official NJS WhatsApp Business number is confirmed. The number on the site today is a telephone line, not a confirmed WhatsApp Business account, and linking wa.me to the wrong number sends guests nowhere.',
    iconIsPlaceholder: true,
  },
]

/** Accounts fit to publish: supplied, and confirmed by a person. */
export const LIVE_SOCIAL_ACCOUNTS = SOCIAL_ACCOUNTS.filter((a) => a.url !== null && a.verified)

/** Everything still waiting on something. */
export const PENDING_SOCIAL_ACCOUNTS = SOCIAL_ACCOUNTS.filter((a) => !(a.url !== null && a.verified))

/**
 * Whether to show unpublished accounts in a muted, non-interactive state.
 *
 * Preview only, using the same derivation that keeps the invitation proofs off
 * production (see PROOFS_ENABLED in lib/firstLook.ts). Marketing needs to see
 * the design before the links exist; a guest must never see a row of dead grey
 * icons. On production the section renders only confirmed accounts, and renders
 * nothing at all while there are none.
 *
 * THIS IS DECIDED WHEN THE PAGE IS RENDERED, WHICH FOR THESE PAGES IS BUILD
 * TIME. The home page, /careers and the policy pages are statically
 * prerendered, so the value is baked into the HTML by `next build` rather than
 * read per request. Vercel sets VERCEL_ENV during the build, so a production
 * build closes the gate and a preview build opens it, which is the behaviour
 * wanted — but it does mean that serving a locally-made build with
 * VERCEL_ENV=production set only at start time will still show the
 * placeholders, because they were already written into the HTML. Verify this
 * gate by building with the variable set, not by starting with it set.
 */
export const SHOW_PENDING_SOCIAL = process.env.VERCEL_ENV !== 'production'

/**
 * What the social section may and may not say.
 *
 * Social channels take enquiries; they do not take reservations. A guest who
 * sends a direct message must not come away believing a room is held, so the
 * enquiry area says so in one line rather than leaving it to be inferred.
 */
export const SOCIAL_ENQUIRY_NOTE =
  'We welcome enquiries on social media. Messages there are not reservations, and no booking is confirmed until the resort confirms it directly.'
