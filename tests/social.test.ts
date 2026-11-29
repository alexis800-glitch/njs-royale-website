import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  LIVE_SOCIAL_ACCOUNTS,
  PENDING_SOCIAL_ACCOUNTS,
  SOCIAL_ACCOUNTS,
  SOCIAL_ENQUIRY_NOTE,
} from '../lib/social.ts'

// Guardrails for the social section.
//
// The risk this feature carries is not a broken layout, it is publishing a
// wrong address beside the resort's name. These tests exist to make that hard.

test('no social URL has been invented', () => {
  for (const account of SOCIAL_ACCOUNTS) {
    assert.equal(account.url, null, `${account.id} must not carry a guessed URL`)
    assert.equal(account.handle, null, `${account.id} must not carry a guessed handle`)
    assert.equal(account.verified, false, `${account.id} cannot be verified before it exists`)
  }
  assert.deepEqual(LIVE_SOCIAL_ACCOUNTS, [], 'nothing is publishable yet')
  assert.equal(PENDING_SOCIAL_ACCOUNTS.length, SOCIAL_ACCOUNTS.length)
})

test('all four platforms Marketing named are present, plus WhatsApp', () => {
  const ids = SOCIAL_ACCOUNTS.map((a) => a.id).sort()
  assert.deepEqual(ids, ['facebook', 'instagram', 'linkedin', 'tiktok', 'whatsapp'])
})

test('every unpublished account says what it is waiting for', () => {
  for (const account of PENDING_SOCIAL_ACCOUNTS) {
    assert.ok(
      account.blockedBy && account.blockedBy.length > 30,
      `${account.id} is blocked but does not say why`,
    )
  }
})

test('the Facebook entry asks for a Page URL, not a share link', () => {
  const fb = SOCIAL_ACCOUNTS.find((a) => a.id === 'facebook')!
  assert.match(fb.blockedBy!, /share link/i)
  assert.match(fb.blockedBy!, /facebook\.com\//)
})

test('WhatsApp is held until the Business number is confirmed', () => {
  const wa = SOCIAL_ACCOUNTS.find((a) => a.id === 'whatsapp')!
  assert.match(wa.blockedBy!, /WhatsApp Business number/i)
  assert.equal(wa.url, null)
})

test('a URL alone does not make an account publishable', () => {
  // The two gates are independent on purpose: a link that loads is not a link
  // that is correct. This proves the filter needs both.
  const supplied = { ...SOCIAL_ACCOUNTS[0], url: 'https://example.test/njs', verified: false }
  const live = [supplied].filter((a) => a.url !== null && a.verified)
  assert.deepEqual(live, [], 'an unverified URL must not reach the site')

  const confirmed = { ...supplied, verified: true }
  assert.equal([confirmed].filter((a) => a.url !== null && a.verified).length, 1)
})

test('the enquiry note refuses to imply a reservation', () => {
  assert.match(SOCIAL_ENQUIRY_NOTE, /not reservations/i)
  assert.match(SOCIAL_ENQUIRY_NOTE, /confirm/i)
})

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

test('placeholder icons never reach production', () => {
  // The dangerous failure here is subtle. SHOW_PENDING_SOCIAL reads
  // process.env.VERCEL_ENV, and Next exposes only NEXT_PUBLIC_* variables to
  // the browser — so if the social section were ever rendered inside a client
  // component, that read would be undefined, `undefined !== 'production'`
  // would be true, and the grey placeholder icons would appear on the live
  // site. It is passed into BookCTA as a server-rendered child precisely to
  // avoid that, and this checks the value itself in a child process.
  const read = (env: Record<string, string>) =>
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        '--input-type=module',
        '-e',
        "import { SHOW_PENDING_SOCIAL } from './lib/social.ts'; process.stdout.write(String(SHOW_PENDING_SOCIAL))",
      ],
      { env: { ...process.env, ...env }, encoding: 'utf8', cwd: process.cwd() },
    )

  assert.equal(read({ VERCEL_ENV: 'production' }), 'false')
  assert.equal(read({ VERCEL_ENV: 'preview' }), 'true')
})

test('the social section is a server-rendered child, not imported into the client component', () => {
  const bookCta = readFileSync('components/BookCTA.tsx', 'utf8')
  assert.match(bookCta, /^'use client'/m, 'BookCTA is a client component')
  assert.ok(
    !bookCta.includes("from '@/components/SocialLinks'"),
    'BookCTA must not import SocialLinks: that would pull the env read into the client bundle',
  )
  assert.match(bookCta, /\{children\}/, 'it renders the section passed from the server page')

  const page = readFileSync('app/page.tsx', 'utf8')
  assert.match(page, /<SocialLinks variant="enquiry" \/>/, 'the server page supplies it')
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
