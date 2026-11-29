# Social media integration — Phase 1 assessment

Read-only assessment accompanying the Phase 1 branch. **Nothing is activated.
No Zoho connection exists, no customer record is created, no subscription is
bought, no platform app is registered.**

Written for Alex and the marketing team.

---

## 1. The links Marketing supplied

**None reached me.** No Facebook, Instagram, LinkedIn or TikTok URL appears in
the request, in this repository, or in any project note. I have therefore
verified nothing, and invented nothing.

`lib/social.ts` carries all five platforms with `url: null`, `handle: null`
and `verified: false`. A social profile URL is business identity: a guessed
handle is at best a dead link and at worst somebody else's account sitting
beside the resort's name. A test fails the build if any of those values is
filled in without being verified.

Two gates stand between a supplied link and a published one:

| Gate | Meaning |
| --- | --- |
| `url` | The address Marketing supplies |
| `verified` | A person opened it and confirmed it is the NJS account |

They are separate on purpose. A URL that loads is not a URL that is correct —
a share link, a redirect, a renamed handle and a lookalike account all resolve
perfectly well in a browser.

### What to send back, per platform

- **Facebook** — the Page's own address, `facebook.com/<pagename>` or
  `facebook.com/profile.php?id=<id>`. Not an `fb.me/…`, `l.facebook.com/…` or
  any link carrying a tracking token. A share link can expire, it leaks a
  referrer, and it does not tell us which Page it lands on. This is the one
  the brief already flagged, and it is the right flag.
- **Instagram** — the profile URL, and whether the account is Personal,
  Creator or Professional. Only a Professional account linked to the Facebook
  Page can ever support messaging APIs later.
- **LinkedIn** — the **company page**, not a personal profile. They are
  different objects with different permissions.
- **TikTok** — the profile URL, **and TikTok's official monochrome brand SVG**.
  `lucide-react` ships no TikTok icon, and drawing a trademark from memory
  would put an unofficial, probably wrong mark next to the resort's name. The
  build currently substitutes a neutral glyph and flags it as a placeholder.
- **WhatsApp** — held back by instruction until the official **WhatsApp
  Business** number is confirmed. The number on the site today is a telephone
  line; `wa.me` against a number with no WhatsApp Business account sends
  guests nowhere.

---

## 2. Zoho: what exists today

**Nothing, on the website side.** `zoho` appears nowhere in the repository —
no Zoho Social, no Zoho CRM, no SalesIQ, no forms integration, no script, no
environment variable.

Whether Marketing holds a Zoho Social subscription is outside what I can see
from here and needs their confirmation, along with which plan and who
administers it.

What the site *does* have, and what any CRM work must respect rather than
bypass:

| Existing | Where |
| --- | --- |
| The only lead capture | `POST /api/registrations` → Neon Postgres |
| Consent model | `ConsentProvider`, `consent_marketing`, `consent_version`, `consent_decided_at` |
| The only marketing integration | Meta Pixel + Conversions API, consent-gated |
| Mail | Microsoft 365, not Google Workspace |

---

## 3. Connecting enquiries to Zoho CRM — what it would take

### API and authentication

- A **Self Client** or server-based OAuth app in the Zoho developer console,
  producing a client ID and client secret. Zoho's own guidance is that the
  client-credentials flow suits one-time tasks such as migration or testing,
  and that ongoing integrations should use self-client or server-based
  authorisation.
- **The data centre matters for every call.** The accounts server is specific
  to the region the client is registered in, and the token response returns an
  `api_domain` that subsequent calls must use. A client that must reach users
  in other data centres has to enable Multi-DC support; the client ID is
  shared across regions but the secret can differ.
- Credentials live **server-side only**, as Vercel *sensitive* environment
  variables — never `NEXT_PUBLIC_`, never in a client bundle.

### Subscription — unconfirmed

I could not confirm from Zoho's documentation which CRM edition is required
for API access, nor which Zoho Social plan is required for the Social↔CRM
link, nor the API call limits per plan. **Confirm these with Zoho before
budgeting.** They are the three questions that decide cost.

### Engineering

- A server route, modelled on the existing registrations route: validate on
  the server, never trust the client, never return provider detail in an error.
- **Idempotency.** A retried request must not create a second lead. The
  booking work already uses an idempotency key for exactly this.
- A decision on the record model — Lead or Contact — and a field mapping.
- Failure handling that does not lose an enquiry when Zoho is unreachable.

---

## 4. Automated social lead capture — the platform requirements

This is the expensive part, and none of it is possible before the accounts
themselves are confirmed.

### Meta (Facebook and Instagram)

- Retrieving lead data requires **App Review**, submitted with
  `leads_retrieval` and `pages_manage_ads`, followed by **Business
  Verification**.
- Messenger conversations need Page access tokens and `pages_messaging`;
  Instagram Direct additionally needs `instagram_basic` and
  `instagram_manage_messages`. `business_management` is a dependency of
  several of these.
- **Advanced Access** — which is what reading messages from people who have no
  role on the app means — requires App Review and Business Verification.
- A separate **Tech Provider access verification** applies to `leads_retrieval`,
  `instagram_basic`, `pages_show_list` and `business_management`, independent
  of App Review.
- Instagram messaging requires a **Professional** account linked to the Page.

Meta's documentation changes often and several of the pages consulted were
months old; confirm current requirements before submitting anything.

### LinkedIn and TikTok

Both gate lead-generation APIs behind partner or developer-app approval.
Specific programme names and tiers were **not verified** and should be
confirmed directly rather than taken from this document.

---

## 5. Privacy, access and permission requirements

These come before automated capture, not after.

### Privacy (NDPA 2023)

- **Lawful basis.** The site already has a consent model with a version and a
  decision timestamp. Any CRM flow must reuse it, not route around it.
- **A direct message is not marketing consent.** Someone asking a question on
  Instagram has not agreed to be added to a CRM and marketed to. Treat an
  enquiry as an enquiry.
- **The privacy policy must name Zoho as a processor, and name the data centre
  region, before any personal data flows.** The policy already discloses the
  Neon (AWS London) location and the Meta transfer; Zoho would be a third
  disclosure, including the cross-border position.
- A **data processing agreement** with Zoho.
- Retention and deletion rules, and a route for a guest to ask for erasure.

### Access

- Each person uses their **own** Zoho account with role-based access. No shared
  logins and no shared passwords — the same principle that applies to the
  Google Business Profile handover.
- A named administrator, and an off-boarding step when staff change.
- **Related finding, still open:** the production `DATABASE_URL` and
  `DATABASE_URL_UNPOOLED` on Vercel are flagged `readable-secret`. Any Zoho
  credentials must be added as **sensitive**, and that existing finding should
  be closed before more secrets join them.

---

## 6. Recommended sequence

| Phase | What | Blocked by |
| --- | --- | --- |
| **1 — this branch** | Footer and enquiry links, no third-party code | Marketing's four URLs + TikTok brand SVG |
| **1b** | WhatsApp link | Official WhatsApp Business number |
| **2** | Manual enquiry handling into Zoho CRM | Subscription, plan and admin confirmed |
| **3** | Automated capture from social | Phase 2, plus App Review, Business Verification, DPA and a privacy-policy update |
| **4** | VAP | Phase 3, plus a VAP integration decision of its own |

Phase 1 deliberately adds **no third-party script, SDK, pixel or embed**.
The links are plain anchors: nothing loads from Meta, LinkedIn or TikTok until
a guest chooses to click. The content-security policy is untouched and guests
are not tracked on our pages by this feature.

---

## 7. What this document does not establish

- Whether any NJS social account exists, and at what address.
- Whether a Zoho Social subscription exists, on what plan, administered by whom.
- Zoho's edition and plan requirements for CRM API access and the Social↔CRM
  link, and the per-plan API limits.
- LinkedIn and TikTok lead-API programme requirements.
- What VAP needs, which has not been specified anywhere I can see.

Sources consulted: Zoho's OAuth self-client, multi-DC and client-credentials
documentation; Meta's permissions reference, Messenger Platform overview,
Instagram Platform overview, Lead Ads guide and access-verification page.
