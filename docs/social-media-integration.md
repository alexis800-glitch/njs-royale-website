# Social media integration — Phase 1 assessment

Read-only assessment accompanying the Phase 1 branch. **Nothing is activated.
No Zoho connection exists, no customer record is created, no subscription is
bought, no platform app is registered.**

Written for Alex and the marketing team.

---

## 1. The links, and what verification actually established

Marketing supplied three addresses on 29 November 2026. They are recorded in
`lib/social.ts`, attributed, and **not yet published**, because confirming
that an address belongs to the resort is a different act from receiving it.

| Platform | Supplied | Status |
| --- | --- | --- |
| Instagram | `instagram.com/njsbeachresort` | Recorded, unconfirmed |
| LinkedIn | `linkedin.com/company/njs-royale-beach-resort/` | Recorded, unconfirmed |
| TikTok | `tiktok.com/@njs_royale` | Recorded, unconfirmed — see the warning below |
| Facebook | — | Share link not passed through |
| WhatsApp | — | Held pending WhatsApp Business confirmation |

### Why a machine cannot confirm these

Verification was attempted and the result is unambiguous: **it is not possible
from a server.**

| Request | Result |
| --- | --- |
| `instagram.com/njsbeachresort` | HTTP 200, 537,808-byte JavaScript shell |
| `instagram.com/<a handle invented on the spot>` | HTTP 200, 537,738-byte shell |
| `tiktok.com/@njs_royale` | HTTP 200, 1,462-byte block page |
| `tiktok.com/<nonsense>` | HTTP 200, 1,462-byte block page |
| `linkedin.com/company/njs-royale-beach-resort/` | HTTP 403, bot challenge |

The platforms answer **identically for a real handle and a fabricated one**,
and nothing in any response names the resort. A `verified: true` set by
fetching would therefore mean only "this URL did not error" — which is not
what the word should mean beside a business's identity. Independent web search
found no corroborating reference to any of the three accounts either.

So confirmation is a person's job: open each account while signed in, or
confirm from inside it. **The preview build renders the three supplied links
as real, clickable links precisely so this can be done in one pass.**
Production publishes only what comes back confirmed.

### A specific risk worth naming

**NJS Royale Event Center is a separate property.** Different address
(Richland Garden Estate, Lekki-Epe Expressway, versus the resort's Mosere-Kogo
Village), its own websites at `njsroyale.com` and `njsroyale.com.ng`, its own
social presence, and its own logo already sitting in this repository.

The TikTok handle `njs_royale` does not name the beach resort, and would suit
the event centre at least as well. Whoever confirms these must check they
belong to the **beach resort** and not the sibling brand. Publishing the event
centre's TikTok under the resort's name would be a quiet, hard-to-spot error.

### Still outstanding

- **Facebook** — the share link itself was not passed through, so there was
  nothing to resolve. Independent search did not locate the Page. Needed: the
  Page's own `facebook.com/<pagename>` or `facebook.com/profile.php?id=<id>`
  address. A share link can expire, leaks a referrer, and does not say which
  Page it lands on.
- **Instagram account type** — only a Professional account linked to the
  Facebook Page can ever support messaging APIs later. Worth confirming now.
- **WhatsApp** — held for Mrs. Doris. The resort now publishes **two**
  numbers, Restaurant Reservations `0704 732 4244` and General Enquiries
  `0814 308 5252`, and **neither is confirmed as active on WhatsApp
  Business** — so there is not even a candidate to link. A `wa.me` link to a
  number without an account sends guests nowhere. (The number previously
  recorded here was withdrawn by Mrs. Shuler on 30 November 2026.)
- **TikTok brand mark** — no approved asset, and `lucide-react` ships none.
  Rather than block the section or draw a trademark from memory, TikTok now
  renders as a tasteful wordmark. Swap in the official monochrome SVG when
  Marketing supplies it.

---

## 2. Zoho: what exists today

**Nothing on the website side.** `zoho` appears nowhere in the repository —
no Zoho Social, no Zoho CRM, no SalesIQ, no forms integration, no script, no
environment variable. Connecting one would be new work, not a reconnection.

**Marketing has confirmed that Salvation Omamomo created a Zoho Social
account.** Three things about it remain unverified and none can be checked
from here:

| Unverified | Why it matters |
| --- | --- |
| **Subscription and plan** | Decides which channels and which API features are available at all, and the cost |
| **Connected channels** | Whether the Facebook Page, Instagram, LinkedIn and TikTok accounts are actually attached — and, given the sibling brand, *which* accounts |
| **Ownership and access** | It sits under an individual staff account today, exactly as the Google Business Profile did |

That last point is the same pattern as the Business Profile: a business asset
created under one person's login. The same remedy applies — an NJS-controlled
administrator account, each person with their own login, no shared passwords —
and it is easier to do now than after channels, history and scheduled posts
have accumulated.

Worth asking Salvation for a screenshot of the Zoho Social **plan page** and
the **connected channels** list, rather than any credential.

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
