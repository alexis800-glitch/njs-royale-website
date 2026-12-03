// Named staff accounts — D7.
//
// The questions these answer are the three a shared key cannot:
//
//   WHO acted?           every admission carries an account id
//   Can ONE person be    suspending an account revokes the session in the
//   stopped?             device's hand, not whenever it expires
//   Does the credential  scrypt, so a stolen table is not a stolen set of
//   survive the table?   credentials

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'

import {
  MIN_PASSPHRASE_LENGTH,
  createMemoryStaffDirectory,
  hashPassphrase,
  hashSessionToken,
  identityFromToken,
  isValidUsername,
  newSessionToken,
  normaliseUsername,
  sharedKeysPermitted,
  signIn,
  signOut,
  verifyPassphrase,
  type StaffDirectory,
} from '../lib/ticketing/staff.ts'
import { resolveStaff, STAFF_KEY_HEADER, STAFF_TOKEN_HEADER } from '../lib/ticketing/auth.ts'
import {
  NAMED_STAFF_ACCOUNTS_REQUIRED,
  STAFF_LOCK_MINUTES,
  STAFF_MAX_FAILED_ATTEMPTS,
  STAFF_SESSION_HOURS,
} from '../lib/ticketing/config.ts'
import { can, permissionsFor, secretEnvName, type Role } from '../lib/ticketing/roles.ts'

const PASSPHRASE = 'anchor-beacon-canvas-dolphin-ember'

function harness(start = new Date('2026-12-19T09:00:00.000Z')) {
  const directory = createMemoryStaffDirectory()
  let clock = start
  return {
    directory: directory as StaffDirectory,
    concrete: directory,
    now: () => clock,
    advanceMinutes(minutes: number) {
      clock = new Date(clock.getTime() + minutes * 60_000)
    },
    deps() {
      return { directory: directory as StaffDirectory, now: () => clock, newId: () => randomUUID() }
    },
  }
}

async function makeAccount(
  h: ReturnType<typeof harness>,
  username: string,
  role: Role,
  passphrase = PASSPHRASE,
) {
  const hashed = hashPassphrase(passphrase)
  assert.equal(hashed.ok, true)
  if (!hashed.ok) throw new Error('unreachable')
  const created = await h.directory.createAccount({
    id: randomUUID(),
    username,
    displayName: `Staff ${username}`,
    role,
    passphraseHash: hashed.value,
    createdAt: h.now().toISOString(),
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) throw new Error('unreachable')
  return created.value
}

// ---------------------------------------------------------------------------
// Passphrases
// ---------------------------------------------------------------------------

test('a passphrase is stored as scrypt with its parameters, never in the clear', () => {
  const hashed = hashPassphrase(PASSPHRASE)
  assert.equal(hashed.ok, true)
  if (!hashed.ok) return

  // The passphrase must not appear in what is stored, in any form.
  assert.equal(hashed.value.indexOf(PASSPHRASE), -1)
  assert.equal(hashed.value.indexOf('anchor'), -1)

  // Parameters travel with the hash, so they can be raised later without
  // invalidating accounts that exist.
  const parts = hashed.value.split('$')
  assert.equal(parts.length, 6)
  assert.equal(parts[0], 'scrypt')
  assert.ok(Number(parts[1]) >= 16_384, 'the work factor must not be lowered quietly')

  assert.equal(verifyPassphrase(PASSPHRASE, hashed.value), true)
  assert.equal(verifyPassphrase(PASSPHRASE + 'x', hashed.value), false)
  assert.equal(verifyPassphrase('', hashed.value), false)
})

test('the same passphrase hashes differently every time', () => {
  const a = hashPassphrase(PASSPHRASE)
  const b = hashPassphrase(PASSPHRASE)
  assert.equal(a.ok && b.ok, true)
  if (!a.ok || !b.ok) return
  // A per-account salt. Without it, two members of staff who happened to choose
  // the same passphrase would be visibly identical in the table.
  assert.notEqual(a.value, b.value)
  assert.equal(verifyPassphrase(PASSPHRASE, a.value), true)
  assert.equal(verifyPassphrase(PASSPHRASE, b.value), true)
})

test('a short passphrase is refused outright', () => {
  const short = hashPassphrase('a'.repeat(MIN_PASSPHRASE_LENGTH - 1))
  assert.equal(short.ok, false)
  const exact = hashPassphrase('a'.repeat(MIN_PASSPHRASE_LENGTH))
  assert.equal(exact.ok, true)
})

test('a malformed or tampered stored hash fails verification rather than throwing', () => {
  // A corrupted row should lock one account out, not take down every sign-in.
  for (const broken of [
    '',
    'not-a-hash',
    'scrypt$16384$8$1$only-four-parts',
    'bcrypt$16384$8$1$AAAA$BBBB',
    // Absurd parameters from a tampered row: honouring these would allocate
    // gigabytes, which is a denial of service dressed as a credential check.
    'scrypt$99999999$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA',
    'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$',
  ]) {
    assert.equal(verifyPassphrase(PASSPHRASE, broken), false, `accepted ${broken}`)
  }
})

test('unicode passphrases are normalised, so the same typing always works', () => {
  // e + combining acute, versus the precomposed character. A phone keyboard may
  // produce either, and a member of staff must not be locked out by which.
  const decomposed = 'café-beacon-canvas-dolphin'
  const precomposed = 'café-beacon-canvas-dolphin'
  const hashed = hashPassphrase(decomposed)
  assert.equal(hashed.ok, true)
  if (!hashed.ok) return
  assert.equal(verifyPassphrase(precomposed, hashed.value), true)
})

// ---------------------------------------------------------------------------
// Session tokens
// ---------------------------------------------------------------------------

test('a session token is high-entropy and only its hash is ever stored', async () => {
  const h = harness()
  const account = await makeAccount(h, 'uat.entrance.one', 'entrance')

  const result = await signIn({ username: account.username, passphrase: PASSPHRASE }, h.deps())
  assert.equal(result.ok, true)
  if (!result.ok) return

  // 32 random bytes, base64url.
  assert.ok(result.value.token.length >= 40, result.value.token)
  assert.match(result.value.token, /^[A-Za-z0-9_-]+$/)

  const stored = await h.directory.findSession(hashSessionToken(result.value.token))
  assert.ok(stored, 'the session must be stored under the hash of the token')
  // The raw token must not be recoverable from what is stored.
  assert.equal(stored.tokenHash.indexOf(result.value.token), -1)
  assert.match(stored.tokenHash, /^[0-9a-f]{64}$/)
})

test('two tokens are never the same', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 200; i++) {
    const token = newSessionToken()
    assert.equal(seen.has(token), false)
    seen.add(token)
  }
})

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

test('signing in returns a session that resolves to a person and a role', async () => {
  const h = harness()
  const account = await makeAccount(h, 'uat.finance.one', 'finance')

  const signedIn = await signIn(
    { username: 'UAT.Finance.One', passphrase: PASSPHRASE, deviceLabel: 'Finance laptop' },
    h.deps(),
  )
  assert.equal(signedIn.ok, true, signedIn.ok ? '' : signedIn.error.message)
  if (!signedIn.ok) return

  const identity = await identityFromToken(signedIn.value.token, {
    directory: h.directory,
    now: h.now,
  })
  assert.equal(identity.ok, true)
  if (!identity.ok) return

  // A PERSON, not a role name. This is the whole of D7 in one assertion.
  assert.equal(identity.value.accountId, account.id)
  assert.equal(identity.value.operator, 'uat.finance.one')
  assert.equal(identity.value.displayName, 'Staff uat.finance.one')
  assert.equal(identity.value.role, 'finance')
  assert.equal(identity.value.via, 'named-account')

  // The permission model is untouched: it still answers from the role.
  assert.equal(can(identity.value.role, 'transfer:verify'), true)
  assert.equal(can(identity.value.role, 'gate:admit'), false)
})

test('every sign-in failure gives the same message', async () => {
  const h = harness()
  await makeAccount(h, 'uat.entrance.two', 'entrance')
  await h.directory.setStatus((await h.directory.findByUsername('uat.entrance.two'))!.id, 'active', h.now().toISOString())
  await makeAccount(h, 'uat.suspended', 'entrance')
  const suspended = (await h.directory.findByUsername('uat.suspended'))!
  await h.directory.setStatus(suspended.id, 'suspended', h.now().toISOString())

  const messages: string[] = []
  for (const attempt of [
    { username: 'uat.entrance.two', passphrase: 'wrong-passphrase-entirely' },
    { username: 'nobody.at.all', passphrase: PASSPHRASE },
    { username: 'uat.suspended', passphrase: PASSPHRASE },
    { username: '', passphrase: PASSPHRASE },
    { username: 'uat.entrance.two', passphrase: '' },
  ]) {
    const result = await signIn(attempt, h.deps())
    assert.equal(result.ok, false, `accepted ${JSON.stringify(attempt)}`)
    if (!result.ok) messages.push(result.error.message)
  }

  // Telling somebody a username exists but the passphrase is wrong hands them
  // half the credential; telling them an account is suspended tells them their
  // guessing is working. One message for all of it.
  assert.equal(new Set(messages).size, 1, `distinct messages: ${messages.join(' | ')}`)
})

test('the audit trail records what the response does not', async () => {
  const h = harness()
  const account = await makeAccount(h, 'uat.admin.one', 'ticketing-admin')

  await signIn({ username: 'uat.admin.one', passphrase: 'wrong-passphrase-x' }, h.deps())
  await signIn({ username: 'uat.admin.one', passphrase: PASSPHRASE, deviceLabel: 'Front desk' }, h.deps())

  const entries = await h.directory.auditFor(account.id)
  assert.equal(entries.length, 2)
  assert.equal(entries[0]!.action, 'sign-in-failed')
  assert.equal(entries[0]!.detail, 'wrong passphrase')
  assert.equal(entries[1]!.action, 'sign-in')
  assert.equal(entries[1]!.detail, 'Front desk')

  // And no credential reaches the audit trail.
  for (const entry of entries) {
    assert.equal((entry.detail ?? '').indexOf(PASSPHRASE), -1)
  }
})

test('a device label is sanitised, and an empty one becomes null', async () => {
  const h = harness()
  const account = await makeAccount(h, 'uat.entrance.three', 'entrance')
  await signIn(
    {
      username: 'uat.entrance.three',
      passphrase: PASSPHRASE,
      deviceLabel: '  Gate\u0000 one\n\n  phone  ',
    },
    h.deps(),
  )
  const entries = await h.directory.auditFor(account.id)
  assert.equal(entries[0]!.detail, 'Gate one phone')
})

// ---------------------------------------------------------------------------
// Lockout
// ---------------------------------------------------------------------------

test('an account locks after repeated failures and unlocks on its own', async () => {
  const h = harness()
  await makeAccount(h, 'uat.guessed', 'entrance')

  for (let attempt = 1; attempt <= STAFF_MAX_FAILED_ATTEMPTS; attempt++) {
    const result = await signIn({ username: 'uat.guessed', passphrase: 'wrong-wrong-wrong' }, h.deps())
    assert.equal(result.ok, false)
  }

  // The correct passphrase is now refused too. That is the point: a gate
  // passphrase typed on a shared phone is guessable by whoever picks the phone
  // up, so the lock has to hold even against the right answer arriving late.
  const locked = await signIn({ username: 'uat.guessed', passphrase: PASSPHRASE }, h.deps())
  assert.equal(locked.ok, false)

  const account = await h.directory.findByUsername('uat.guessed')
  assert.ok(account)
  assert.equal(account.failedAttempts >= STAFF_MAX_FAILED_ATTEMPTS, true)
  assert.notEqual(account.lockedUntil, null)

  // Shorter than a shift, so a locked-out member of staff is not out of action
  // for the evening.
  assert.ok(STAFF_LOCK_MINUTES <= 60)

  h.advanceMinutes(STAFF_LOCK_MINUTES + 1)
  const after = await signIn({ username: 'uat.guessed', passphrase: PASSPHRASE }, h.deps())
  assert.equal(after.ok, true, after.ok ? '' : after.error.message)

  // And a success clears the counter.
  const cleared = await h.directory.findByUsername('uat.guessed')
  assert.equal(cleared?.failedAttempts, 0)
  assert.equal(cleared?.lockedUntil, null)
})

// ---------------------------------------------------------------------------
// Revocation — the thing a shared key cannot do
// ---------------------------------------------------------------------------

test('suspending one person stops that person, and nobody else', async () => {
  const h = harness()
  await makeAccount(h, 'uat.leaver', 'entrance')
  await makeAccount(h, 'uat.stayer', 'entrance')

  const leaver = await signIn({ username: 'uat.leaver', passphrase: PASSPHRASE }, h.deps())
  const stayer = await signIn({ username: 'uat.stayer', passphrase: PASSPHRASE }, h.deps())
  assert.equal(leaver.ok && stayer.ok, true)
  if (!leaver.ok || !stayer.ok) return

  // Both are working.
  assert.equal((await identityFromToken(leaver.value.token, { directory: h.directory, now: h.now })).ok, true)
  assert.equal((await identityFromToken(stayer.value.token, { directory: h.directory, now: h.now })).ok, true)

  const account = await h.directory.findByUsername('uat.leaver')
  await h.directory.setStatus(account!.id, 'suspended', h.now().toISOString())

  // The suspension takes effect on the session they are ALREADY holding. Under
  // a shared key the only way to stop one person is to change the key for
  // everybody, mid-event, at a gate.
  const after = await identityFromToken(leaver.value.token, { directory: h.directory, now: h.now })
  assert.equal(after.ok, false)

  const colleague = await identityFromToken(stayer.value.token, { directory: h.directory, now: h.now })
  assert.equal(colleague.ok, true, 'suspending one person must not sign everybody out')

  // And they cannot sign back in.
  const retry = await signIn({ username: 'uat.leaver', passphrase: PASSPHRASE }, h.deps())
  assert.equal(retry.ok, false)
})

test('signing out revokes that session and no other', async () => {
  const h = harness()
  await makeAccount(h, 'uat.shift.one', 'entrance')
  const first = await signIn({ username: 'uat.shift.one', passphrase: PASSPHRASE }, h.deps())
  const second = await signIn({ username: 'uat.shift.one', passphrase: PASSPHRASE }, h.deps())
  assert.equal(first.ok && second.ok, true)
  if (!first.ok || !second.ok) return

  await signOut(first.value.token, { directory: h.directory, now: h.now })

  assert.equal((await identityFromToken(first.value.token, { directory: h.directory, now: h.now })).ok, false)
  // The same person's other device is still signed in, which is correct: a
  // supervisor signing out of the office laptop should not sign their own
  // gate phone out mid-queue.
  assert.equal((await identityFromToken(second.value.token, { directory: h.directory, now: h.now })).ok, true)
})

test('a session expires, and an expired one is refused', async () => {
  const h = harness()
  await makeAccount(h, 'uat.shift.two', 'entrance')
  const signedIn = await signIn({ username: 'uat.shift.two', passphrase: PASSPHRASE }, h.deps())
  assert.equal(signedIn.ok, true)
  if (!signedIn.ok) return

  // Long enough to cover a shift, short enough that a phone left in a drawer
  // does not stay signed in for a week.
  assert.ok(STAFF_SESSION_HOURS >= 8 && STAFF_SESSION_HOURS <= 24)

  h.advanceMinutes(STAFF_SESSION_HOURS * 60 - 1)
  assert.equal((await identityFromToken(signedIn.value.token, { directory: h.directory, now: h.now })).ok, true)

  h.advanceMinutes(2)
  assert.equal((await identityFromToken(signedIn.value.token, { directory: h.directory, now: h.now })).ok, false)
})

test('an invented or truncated token is refused', async () => {
  const h = harness()
  await makeAccount(h, 'uat.shift.three', 'entrance')
  const signedIn = await signIn({ username: 'uat.shift.three', passphrase: PASSPHRASE }, h.deps())
  assert.equal(signedIn.ok, true)
  if (!signedIn.ok) return

  for (const bad of [
    '',
    'not-a-token',
    signedIn.value.token.slice(0, -1),
    signedIn.value.token + 'x',
    hashSessionToken(signedIn.value.token), // the stored hash is not a token
  ]) {
    const result = await identityFromToken(bad, { directory: h.directory, now: h.now })
    assert.equal(result.ok, false, `accepted ${bad}`)
  }
})

// ---------------------------------------------------------------------------
// Usernames and roles
// ---------------------------------------------------------------------------

test('a username is normalised and validated', () => {
  assert.equal(normaliseUsername('  Ada.Okoro  '), 'ada.okoro')
  assert.equal(normaliseUsername(42), '')
  for (const good of ['ada.okoro', 'gate-1', 'f_adeyemi', 'ab1']) {
    assert.equal(isValidUsername(good), true, good)
  }
  for (const bad of ['a', 'ab', 'Ada', 'ada okoro', '.ada', 'ada.', 'ada@njs', 'a'.repeat(40)]) {
    assert.equal(isValidUsername(bad), false, bad)
  }
})

test('an account has exactly one role, and a duplicate username is refused', async () => {
  const h = harness()
  const account = await makeAccount(h, 'uat.one.role', 'finance')
  assert.equal(typeof account.role, 'string')

  const again = await h.directory.createAccount({
    id: randomUUID(),
    username: 'uat.one.role',
    displayName: 'Someone else',
    role: 'entrance',
    passphraseHash: 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA',
    createdAt: h.now().toISOString(),
  })
  assert.equal(again.ok, false)
})

test('a person needing two roles gets two accounts, each separately attributable', async () => {
  const h = harness()
  // The combination NJS will be tempted by: a supervisor who both confirms
  // transfers and scans at the gate. Two accounts, so every action is
  // attributable to the role it was taken under.
  const finance = await makeAccount(h, 'ada.finance', 'finance')
  const gate = await makeAccount(h, 'ada.gate', 'entrance')
  assert.notEqual(finance.id, gate.id)

  assert.equal(can(finance.role, 'transfer:verify'), true)
  assert.equal(can(finance.role, 'gate:admit'), false)
  assert.equal(can(gate.role, 'gate:admit'), true)
  assert.equal(can(gate.role, 'transfer:verify'), false)

  // And entrance staff still cannot read money, whichever account they hold.
  for (const permission of permissionsFor(gate.role)) {
    assert.notEqual(permission, 'report:finance')
    assert.notEqual(permission, 'report:reconciliation')
  }
})

// ---------------------------------------------------------------------------
// The resolver, and the shared-key fallback
// ---------------------------------------------------------------------------

function headers(values: Record<string, string>) {
  return {
    headers: {
      get(name: string): string | null {
        return values[name.toLowerCase()] ?? null
      },
    },
  }
}

test('the resolver prefers a named account over a shared key on the same device', async () => {
  const h = harness()
  await makeAccount(h, 'uat.both', 'entrance')
  const signedIn = await signIn({ username: 'uat.both', passphrase: PASSPHRASE }, h.deps())
  assert.equal(signedIn.ok, true)
  if (!signedIn.ok) return

  const key = 'a-shared-entrance-key-of-sufficient-length'
  process.env[secretEnvName('entrance')] = key
  try {
    const identity = await resolveStaff(
      headers({ [STAFF_TOKEN_HEADER]: signedIn.value.token, [STAFF_KEY_HEADER]: key }),
      { directory: h.directory, now: h.now },
    )
    assert.ok(identity)
    // The one that can be attributed to a person wins.
    assert.equal(identity.via, 'named-account')
    assert.equal(identity.operator, 'uat.both')
    assert.notEqual(identity.accountId, null)
  } finally {
    delete process.env[secretEnvName('entrance')]
  }
})

test('an expired token does NOT fall through to a shared key', async () => {
  const h = harness()
  await makeAccount(h, 'uat.expiring', 'entrance')
  const signedIn = await signIn({ username: 'uat.expiring', passphrase: PASSPHRASE }, h.deps())
  assert.equal(signedIn.ok, true)
  if (!signedIn.ok) return

  h.advanceMinutes(STAFF_SESSION_HOURS * 60 + 1)

  const key = 'a-shared-entrance-key-of-sufficient-length'
  process.env[secretEnvName('entrance')] = key
  try {
    const identity = await resolveStaff(
      headers({ [STAFF_TOKEN_HEADER]: signedIn.value.token, [STAFF_KEY_HEADER]: key }),
      { directory: h.directory, now: h.now },
    )
    // Refused outright. Falling through would silently demote a named member of
    // staff to an anonymous role, and the audit trail would lose the person at
    // exactly the moment something went wrong.
    assert.equal(identity, null)
  } finally {
    delete process.env[secretEnvName('entrance')]
  }
})

test('the shared-key fallback still works while it is permitted, and is attributable to nobody', async () => {
  const h = harness()
  const key = 'a-shared-finance-key-of-sufficient-length'
  process.env[secretEnvName('finance')] = key
  try {
    const identity = await resolveStaff(headers({ [STAFF_KEY_HEADER]: key }), {
      directory: h.directory,
      now: h.now,
    })
    assert.equal(sharedKeysPermitted(), true, 'the preview still needs the fallback')
    assert.ok(identity)
    assert.equal(identity.role, 'finance')
    assert.equal(identity.via, 'shared-key')
    // Null is the measure of the gap: every admission recorded this way cannot
    // say which member of staff made it.
    assert.equal(identity.accountId, null)
    assert.equal(identity.operator, 'finance')
  } finally {
    delete process.env[secretEnvName('finance')]
  }
})

test('nothing is granted without a credential, and an unset role key grants nothing', async () => {
  const h = harness()
  assert.equal(await resolveStaff(headers({}), { directory: h.directory, now: h.now }), null)
  // A role whose key is unset cannot be assumed at all, so an unconfigured
  // deployment grants nothing rather than everything.
  assert.equal(
    await resolveStaff(headers({ [STAFF_KEY_HEADER]: 'anything-at-all-whatsoever' }), {
      directory: h.directory,
      now: h.now,
    }),
    null,
  )
})

test('a short shared key is refused even if it matches, so a weak key cannot be set', async () => {
  const h = harness()
  process.env[secretEnvName('management')] = 'short'
  try {
    const identity = await resolveStaff(headers({ [STAFF_KEY_HEADER]: 'short' }), {
      directory: h.directory,
      now: h.now,
    })
    assert.equal(identity, null)
  } finally {
    delete process.env[secretEnvName('management')]
  }
})

test('the shared-key path is retired by one constant, not by editing every route', () => {
  // The switch exists, defaults to the safe-for-today position, and is a
  // constant rather than an environment variable — so which authentication
  // mechanism is in force is not one dashboard typo away from changing.
  assert.equal(NAMED_STAFF_ACCOUNTS_REQUIRED, false)
  assert.equal(sharedKeysPermitted(), !NAMED_STAFF_ACCOUNTS_REQUIRED)
})

test('the resolver needs no directory to fall back, so the preview keeps working', async () => {
  // Deployments with no ticketing database have no staff directory worth the
  // name. The fallback must not depend on one.
  const key = 'a-shared-management-key-of-sufficient-length'
  process.env[secretEnvName('management')] = key
  try {
    const identity = await resolveStaff(headers({ [STAFF_KEY_HEADER]: key }), {
      directory: null,
      now: () => new Date(),
    })
    assert.ok(identity)
    assert.equal(identity.role, 'management')
  } finally {
    delete process.env[secretEnvName('management')]
  }
})
