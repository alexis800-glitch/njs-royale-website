import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  AWAITING_LINK,
  AWAITING_VERIFICATION,
  LIVE_SOCIAL_ACCOUNTS,
  SOCIAL_ACCOUNTS,
  ON_HOLD_ACCOUNTS,
  SOCIAL_ENQUIRY_NOTE,
  WHATSAPP_CANDIDATE_NUMBER,
  WHATSAPP_NUMBER,
} from '../lib/social.ts'
import { RESORT_PHONES } from '../lib/location.ts'

// Guardrails for the social section.
//
// The risk is not a broken layout, it is publishing a wrong address beside the
// resort's name. These make that hard, while allowing a confirmed account
// through the moment someone confirms it.

// ---------------------------------------------------------------------------
// The model supports verified accounts
// ---------------------------------------------------------------------------

test('an account publishes only with both an address and a confirmation', () => {
  const supplied = { ...SOCIAL_ACCOUNTS[0], url: 'https://example.test/njs', verified: false }
  assert.equal([supplied].filter((a) => a.url !== null && a.verified).length, 0)

  const confirmed = { ...supplied, verified: true }
  assert.equal([confirmed].filter((a) => a.url !== null && a.verified).length, 1)
})

test('the buckets partition every account exactly once, held ones included', () => {
  const total =
    LIVE_SOCIAL_ACCOUNTS.length +
    AWAITING_VERIFICATION.length +
    AWAITING_LINK.length +
    ON_HOLD_ACCOUNTS.length
  assert.equal(total, SOCIAL_ACCOUNTS.length)
  const ids = [
    ...LIVE_SOCIAL_ACCOUNTS,
    ...AWAITING_VERIFICATION,
    ...AWAITING_LINK,
    ...ON_HOLD_ACCOUNTS,
  ].map((a) => a.id)
  assert.equal(new Set(ids).size, ids.length, 'no account appears in two buckets')
})

test('WhatsApp is held back from every surface, preview included', () => {
  assert.deepEqual(ON_HOLD_ACCOUNTS.map((a) => a.id), ['whatsapp'])
  const whatsapp = SOCIAL_ACCOUNTS.find((a) => a.id === 'whatsapp')!
  assert.equal(whatsapp.onHold, true)
  assert.match(whatsapp.blockedBy!, /Mrs\. Doris/)

  // Absent from everything the UI can draw from — not merely unlinked.
  for (const bucket of [LIVE_SOCIAL_ACCOUNTS, AWAITING_VERIFICATION, AWAITING_LINK]) {
    assert.ok(!bucket.some((a) => a.id === 'whatsapp'), 'a held account must not reach the UI')
  }
  // And no number is presumed to be the WhatsApp one: the resort publishes
  // two, and neither is confirmed on WhatsApp Business.
  assert.equal(WHATSAPP_NUMBER, null)
  assert.equal(WHATSAPP_CANDIDATE_NUMBER, null)
})

// ---------------------------------------------------------------------------
// What Marketing supplied
// ---------------------------------------------------------------------------

test('all four supplied addresses are recorded, attributed, and unconfirmed', () => {
  const supplied = ['instagram', 'linkedin', 'tiktok', 'facebook'] as const
  for (const id of supplied) {
    const a = SOCIAL_ACCOUNTS.find((x) => x.id === id)!
    assert.ok(a.url, `${id} should carry the supplied URL`)
    assert.match(a.url!, /^https:\/\//, `${id} must be https`)
    assert.ok(a.suppliedBy, `${id} must record who supplied it`)
    // Not confirmed: a fetch cannot establish identity, so nothing here claims it.
    assert.equal(a.verified, false, `${id} must not be marked verified by a machine`)
  }
  assert.deepEqual(AWAITING_VERIFICATION.map((a) => a.id).sort(), [
    'facebook',
    'instagram',
    'linkedin',
    'tiktok',
  ])
  assert.deepEqual(LIVE_SOCIAL_ACCOUNTS, [], 'nothing publishes until someone confirms it')
})

test('each supplied URL is the platform it claims to be', () => {
  const expected: Record<string, RegExp> = {
    instagram: /^https:\/\/www\.instagram\.com\//,
    linkedin: /^https:\/\/www\.linkedin\.com\/company\//,
    tiktok: /^https:\/\/www\.tiktok\.com\/@/,
    facebook: /^https:\/\/www\.facebook\.com\//,
  }
  for (const [id, pattern] of Object.entries(expected)) {
    const a = SOCIAL_ACCOUNTS.find((x) => x.id === id)!
    assert.match(a.url!, pattern, `${id} URL is on the wrong host or path shape`)
  }
})

test('the TikTok entry warns about the sibling brand', () => {
  // NJS Royale Event Center is a separate property with its own accounts, and
  // `njs_royale` does not name the beach resort. Whoever confirms it needs to
  // be told to check which business it belongs to.
  const tiktok = SOCIAL_ACCOUNTS.find((a) => a.id === 'tiktok')!
  assert.match(tiktok.blockedBy!, /Event Center/i)
})

// ---------------------------------------------------------------------------
// What is still missing
// ---------------------------------------------------------------------------

test('every supplied address now has a link, so nothing is awaiting one', () => {
  // WhatsApp also lacks a URL but is held, so it is not offered to the UI at all.
  assert.deepEqual(AWAITING_LINK.map((a) => a.id), [])

  const fb = SOCIAL_ACCOUNTS.find((a) => a.id === 'facebook')!
  assert.ok(fb.url, 'the supplied share link is recorded')
  // Recorded EXACTLY as supplied, tracking parameter and all: it could not be
  // tested in either form, so trimming it would be changing an untested URL.
  assert.equal(fb.url, 'https://www.facebook.com/share/1DeVSXubSJ/?mibextid=wwXIfr')
  // It is a share link, not a Page URL, and remains unpublished.
  assert.equal(fb.verified, false)
  assert.match(fb.url!, /\/share\//)
  assert.match(fb.blockedBy!, /could not be resolved/i)
  assert.match(fb.blockedBy!, /facebook\.com\//)

  const wa = SOCIAL_ACCOUNTS.find((a) => a.id === 'whatsapp')!
  assert.equal(wa.url, null, 'no wa.me link until the Business account is confirmed')
  assert.match(wa.blockedBy!, /WhatsApp Business/i)
})

test('WhatsApp can only ever use one of the authorised numbers', () => {
  // Null today. The assertion that matters is the one below: whenever this is
  // filled in, it must be one of the two numbers Mrs. Shuler authorised — not
  // a third number someone reaches for months from now.
  // Copied to a local first: TypeScript does not carry the null-narrowing of
  // an imported binding into a closure.
  const chosen = WHATSAPP_NUMBER
  if (chosen !== null) {
    assert.ok(
      RESORT_PHONES.some((p) => p.e164 === chosen.e164),
      'WhatsApp must use an authorised resort number',
    )
  }
  assert.equal(WHATSAPP_CANDIDATE_NUMBER, null)

  // Looks for an actual wa.me URL, not the word. The comments in lib/social.ts
  // discuss wa.me at length to explain why there is no link yet, and banning
  // the mention would push that reasoning out of the file.
  const waUrl = /https?:\/\/(?:api\.whatsapp\.com|wa\.me)\//
  for (const file of ['lib/social.ts', 'components/SocialLinks.tsx']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), waUrl, `${file} must not build a WhatsApp link yet`)
  }

  // And no published number may sit in a url field.
  for (const a of SOCIAL_ACCOUNTS) {
    for (const digits of ['7047324244', '8143085252']) {
      assert.ok(!a.url?.includes(digits), `${a.id} must not link a telephone number`)
    }
  }
})

test('every unpublished account says what it is waiting for', () => {
  for (const a of [...AWAITING_VERIFICATION, ...AWAITING_LINK]) {
    assert.ok(a.blockedBy && a.blockedBy.length > 30, `${a.id} is blocked but does not say why`)
  }
})

// ---------------------------------------------------------------------------
// TikTok renders without a trademark
// ---------------------------------------------------------------------------

test('TikTok is drawn as a wordmark, not an invented logo', () => {
  const tiktok = SOCIAL_ACCOUNTS.find((a) => a.id === 'tiktok')!
  assert.equal(tiktok.mark, 'text')
  const component = readFileSync('components/SocialLinks.tsx', 'utf8')
  assert.match(component, /account\.mark === 'text'/, 'the component must honour the text mark')
})

// ---------------------------------------------------------------------------
// Reservations
// ---------------------------------------------------------------------------

test('the note still refuses to imply a reservation', () => {
  assert.match(SOCIAL_ENQUIRY_NOTE, /not a reservation channel/i)
})

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

test('unconfirmed accounts never reach production', () => {
  // SHOW_UNVERIFIED_SOCIAL reads process.env.VERCEL_ENV, and Next exposes only
  // NEXT_PUBLIC_* to the browser — so if this were rendered inside a client
  // component the read would be undefined, the gate would open, and
  // unconfirmed links would appear on the live site.
  const read = (env: Record<string, string>) =>
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        '--input-type=module',
        '-e',
        "import { SHOW_UNVERIFIED_SOCIAL } from './lib/social.ts'; process.stdout.write(String(SHOW_UNVERIFIED_SOCIAL))",
      ],
      { env: { ...process.env, ...env }, encoding: 'utf8', cwd: process.cwd() },
    )
  assert.equal(read({ VERCEL_ENV: 'production' }), 'false')
  assert.equal(read({ VERCEL_ENV: 'preview' }), 'true')
})

test('the social row exists in the footer and nowhere else', () => {
  // The duplicate under the enquiry section is gone. Only the footer renders it.
  const footer = readFileSync('components/Footer.tsx', 'utf8')
  assert.match(footer, /<SocialLinks \/>/, 'the footer renders the row')

  for (const file of ['app/page.tsx', 'components/BookCTA.tsx']) {
    const source = readFileSync(file, 'utf8')
    assert.ok(!source.includes('SocialLinks'), `${file} must not render a second copy`)
  }

  // And BookCTA no longer takes the children prop that existed only to host it.
  const bookCta = readFileSync('components/BookCTA.tsx', 'utf8')
  assert.match(bookCta, /^'use client'/m)
  assert.ok(!bookCta.includes('{children}'), 'the children slot is no longer needed')
})

// ---------------------------------------------------------------------------
// No third-party anything
// ---------------------------------------------------------------------------

test('the social feature loads no third-party script, SDK or embed', () => {
  for (const file of ['components/SocialLinks.tsx', 'lib/social.ts']) {
    const source = readFileSync(file, 'utf8')
    for (const marker of [
      'connect.facebook.net',
      'platform.linkedin.com',
      'instagram.com/embed',
      'tiktok.com/embed',
      '<script',
      'dangerouslySetInnerHTML',
      'iframe',
    ]) {
      assert.ok(!source.includes(marker), `${file} must not contain ${marker}`)
    }
  }
})

test('external links carry the safe rel and announce the new tab', () => {
  const source = readFileSync('components/SocialLinks.tsx', 'utf8')
  assert.match(source, /rel="noopener noreferrer"/)
  assert.match(source, /target="_blank"/)
  assert.match(source, /opens in a new tab/)
})
