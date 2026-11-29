import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  AWAITING_LINK,
  AWAITING_VERIFICATION,
  LIVE_SOCIAL_ACCOUNTS,
  SOCIAL_ACCOUNTS,
  SOCIAL_ENQUIRY_NOTE,
  WHATSAPP_CANDIDATE_NUMBER,
} from '../lib/social.ts'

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

test('the three buckets partition every account exactly once', () => {
  const total = LIVE_SOCIAL_ACCOUNTS.length + AWAITING_VERIFICATION.length + AWAITING_LINK.length
  assert.equal(total, SOCIAL_ACCOUNTS.length)
  const ids = [...LIVE_SOCIAL_ACCOUNTS, ...AWAITING_VERIFICATION, ...AWAITING_LINK].map((a) => a.id)
  assert.equal(new Set(ids).size, ids.length, 'no account appears in two buckets')
})

// ---------------------------------------------------------------------------
// What Marketing supplied
// ---------------------------------------------------------------------------

test('the three supplied addresses are recorded, attributed, and unconfirmed', () => {
  const supplied = ['instagram', 'linkedin', 'tiktok'] as const
  for (const id of supplied) {
    const a = SOCIAL_ACCOUNTS.find((x) => x.id === id)!
    assert.ok(a.url, `${id} should carry the supplied URL`)
    assert.match(a.url!, /^https:\/\//, `${id} must be https`)
    assert.ok(a.suppliedBy, `${id} must record who supplied it`)
    // Not confirmed: a fetch cannot establish identity, so nothing here claims it.
    assert.equal(a.verified, false, `${id} must not be marked verified by a machine`)
  }
  assert.deepEqual(AWAITING_VERIFICATION.map((a) => a.id).sort(), ['instagram', 'linkedin', 'tiktok'])
  assert.deepEqual(LIVE_SOCIAL_ACCOUNTS, [], 'nothing publishes until someone confirms it')
})

test('each supplied URL is the platform it claims to be', () => {
  const expected: Record<string, RegExp> = {
    instagram: /^https:\/\/www\.instagram\.com\//,
    linkedin: /^https:\/\/www\.linkedin\.com\/company\//,
    tiktok: /^https:\/\/www\.tiktok\.com\/@/,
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

test('Facebook and WhatsApp carry no address, and say why', () => {
  assert.deepEqual(AWAITING_LINK.map((a) => a.id).sort(), ['facebook', 'whatsapp'])

  const fb = SOCIAL_ACCOUNTS.find((a) => a.id === 'facebook')!
  assert.equal(fb.url, null)
  assert.match(fb.blockedBy!, /share link/i)
  assert.match(fb.blockedBy!, /facebook\.com\//)

  const wa = SOCIAL_ACCOUNTS.find((a) => a.id === 'whatsapp')!
  assert.equal(wa.url, null, 'no wa.me link until the Business account is confirmed')
  assert.match(wa.blockedBy!, /WhatsApp Business/i)
})

test('the enquiry number is recorded but never turned into a link', () => {
  assert.equal(WHATSAPP_CANDIDATE_NUMBER, '+2347075334158')

  // Looks for an actual wa.me URL, not the word. The comments in lib/social.ts
  // discuss wa.me at length to explain why there is no link yet, and banning
  // the mention would push that reasoning out of the file.
  const waUrl = /https?:\/\/(?:api\.whatsapp\.com|wa\.me)\//
  for (const file of ['lib/social.ts', 'components/SocialLinks.tsx']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), waUrl, `${file} must not build a WhatsApp link yet`)
  }

  // And the number itself must not be sitting in a url field.
  for (const a of SOCIAL_ACCOUNTS) {
    assert.ok(!a.url?.includes('7075334158'), `${a.id} must not link the enquiry number`)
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

test('the enquiry note refuses to imply a reservation', () => {
  assert.match(SOCIAL_ENQUIRY_NOTE, /not reservations/i)
  assert.match(SOCIAL_ENQUIRY_NOTE, /confirm/i)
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

test('the social section is a server-rendered child, not imported into the client component', () => {
  const bookCta = readFileSync('components/BookCTA.tsx', 'utf8')
  assert.match(bookCta, /^'use client'/m)
  assert.ok(
    !bookCta.includes("from '@/components/SocialLinks'"),
    'BookCTA must not import SocialLinks: that would pull the env read into the client bundle',
  )
  assert.match(bookCta, /\{children\}/)
  assert.match(readFileSync('app/page.tsx', 'utf8'), /<SocialLinks variant="enquiry" \/>/)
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
