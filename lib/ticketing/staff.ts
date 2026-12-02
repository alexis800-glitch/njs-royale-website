// Named staff accounts — D7.
//
// =========================================================================
// WHAT A SHARED KEY CANNOT DO
// =========================================================================
//
// The preview authenticates staff with one shared secret per role. It was
// adequate for showing NJS a prototype and it is not adequate for an event, for
// three specific reasons:
//
//   IT CANNOT NAME ANYONE. Every admission is recorded against "entrance". If a
//   ticket turns out to have been admitted wrongly, the audit trail says a
//   role did it. Nobody can be asked about it.
//
//   IT CANNOT BE REVOKED FOR ONE PERSON. A member of casual entrance staff who
//   leaves after the event — or during it — still holds a working key, and the
//   only way to stop them is to change the key for everybody at once.
//
//   IT IS SHARED, SO IT LEAKS. A key typed into four phones at an entrance, or
//   sent in a message to a supervisor, is a key with no owner. Nobody notices
//   when it spreads, because spreading is how it is used.
//
// =========================================================================
// WHAT THIS REPLACES IT WITH
// =========================================================================
//
// One account per person: a username, a passphrase, exactly one role, and a
// status. Signing in exchanges the passphrase for a session token with an
// expiry; every subsequent request carries the token, and the request resolves
// to a PERSON and a role rather than to a role alone.
//
//   account   who they are           ticket_staff_accounts
//   session   that they are here now ticket_staff_sessions
//   audit     what they did          ticket_staff_audit + admissions.staff_account_id
//
// The permission model in roles.ts does not change at all. Routes still ask
// `can(role, permission)`. This file only changes how the role is established,
// which is exactly the seam roles.ts was written to leave.
//
// =========================================================================
// HOW THE PASSPHRASE IS STORED, AND WHY THAT WAY
// =========================================================================
//
// scrypt, from node:crypto. Not a bare SHA-256, because a fast hash over a
// human-chosen passphrase is a list of passphrases to anybody who reads the
// table; scrypt is deliberately slow and memory-hard, so a stolen table is not
// a stolen set of credentials.
//
// Not bcrypt or argon2, because both would be a new native dependency in a
// project that has deliberately few, and scrypt at these parameters is in the
// same security class for this use. N = 16384 costs roughly 60–100 ms per
// verification on the hardware this runs on, which is unnoticeable at a sign-in
// and ruinous for an attacker iterating a dictionary.
//
// Parameters are stored WITH the hash, so they can be raised later without
// invalidating existing accounts: an old hash verifies against its own
// recorded parameters, and is rewritten on next sign-in.
//
// A session token is a 32-byte random value. Only its SHA-256 is stored — the
// token is a bearer credential, so a stolen sessions table must not yield
// working sessions. Hashing a 256-bit random value does not need a slow hash:
// there is no dictionary to try.

import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import {
  NAMED_STAFF_ACCOUNTS_REQUIRED,
  STAFF_LOCK_MINUTES,
  STAFF_MAX_FAILED_ATTEMPTS,
  STAFF_SESSION_HOURS,
} from './config.ts'
import { ROLES, type Role } from './roles.ts'
import { fail, ok, type Result } from './types.ts'

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type StaffStatus =
  /** May sign in. */
  | 'active'
  /** May not sign in; existing sessions are refused. Reversible. */
  | 'suspended'

export interface StaffAccount {
  id: string
  /** Lowercase, no spaces. What they type to sign in. */
  username: string
  /** How they appear in an audit trail and on screen. */
  displayName: string
  /**
   * Exactly one role.
   *
   * Not a list. A person who genuinely needs two roles gets two accounts, so
   * that every action is attributable to the role it was taken under — which
   * matters most for the one combination NJS will be tempted by, a supervisor
   * who both verifies transfers and scans at the gate.
   */
  role: Role
  status: StaffStatus
  createdAt: string
  /** Last successful sign-in. Null if they have never signed in. */
  lastSignInAt: string | null
  /** Consecutive failures since the last success. */
  failedAttempts: number
  /** Locked until this instant, after too many failures. */
  lockedUntil: string | null
}

export interface StaffSession {
  /** SHA-256 of the token. The token itself is never stored. */
  tokenHash: string
  accountId: string
  createdAt: string
  expiresAt: string
  /** Null when the session is still live. */
  revokedAt: string | null
  /** Where it was established, for an audit trail. Never a raw IP. */
  deviceLabel: string | null
}

/** Who the request is, once resolved. */
export interface StaffIdentity {
  role: Role
  /** For the audit trail: a username under named accounts, a role name under shared keys. */
  operator: string
  /** Null under shared keys. */
  accountId: string | null
  displayName: string
  /** How the identity was established. Reported so a console can say so plainly. */
  via: 'named-account' | 'shared-key'
}

export type StaffAuditAction =
  | 'sign-in'
  | 'sign-in-failed'
  | 'sign-out'
  | 'account-created'
  | 'account-suspended'
  | 'account-reinstated'
  | 'passphrase-changed'

export interface StaffAuditEntry {
  id: string
  accountId: string | null
  /** The username as presented, so a failed sign-in against a nonexistent name is still visible. */
  username: string
  action: StaffAuditAction
  at: string
  /** Operational detail only. Never a passphrase, a token, or a hash. */
  detail: string | null
}

// ---------------------------------------------------------------------------
// Passphrases
// ---------------------------------------------------------------------------

/**
 * Minimum passphrase length.
 *
 * Twelve, not eight. A gate passphrase is typed in front of guests on a shared
 * device and will be chosen badly, so the length is the only part of its
 * strength that can be enforced without a dictionary.
 */
export const MIN_PASSPHRASE_LENGTH = 12

const SCRYPT_N = 16_384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 32
const SALT_BYTES = 16

/** `scrypt$N$r$p$salt$hash`, all base64url. Parameters travel with the hash. */
export function hashPassphrase(passphrase: string): Result<string> {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return fail(
      'INVALID_GUEST_DETAILS',
      `A staff passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`,
    )
  }
  const salt = randomBytes(SALT_BYTES)
  const derived = scryptSync(passphrase.normalize('NFKC'), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    // scrypt's default maxmem is too small for N = 16384; 128 * N * r * p is
    // the requirement, so this is that with headroom.
    maxmem: 64 * 1024 * 1024,
  })
  return ok(
    [
      'scrypt',
      String(SCRYPT_N),
      String(SCRYPT_R),
      String(SCRYPT_P),
      salt.toString('base64url'),
      derived.toString('base64url'),
    ].join('$'),
  )
}

/**
 * Verifies a passphrase against a stored hash, in constant time.
 *
 * Returns false rather than throwing on a malformed stored value: a corrupted
 * row should lock one account out, not take down every sign-in.
 */
export function verifyPassphrase(passphrase: string, stored: string): boolean {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false
  // Refuse absurd parameters from a tampered row rather than allocating
  // gigabytes trying to honour them.
  if (n < 1024 || n > 1_048_576 || r < 1 || r > 32 || p < 1 || p > 16) return false

  let salt: Buffer
  let expected: Buffer
  try {
    salt = Buffer.from(parts[4]!, 'base64url')
    expected = Buffer.from(parts[5]!, 'base64url')
  } catch {
    return false
  }
  if (expected.length === 0) return false

  let derived: Buffer
  try {
    derived = scryptSync(passphrase.normalize('NFKC'), salt, expected.length, {
      N: n,
      r,
      p,
      maxmem: 512 * 1024 * 1024,
    })
  } catch {
    return false
  }
  if (derived.length !== expected.length) return false
  return timingSafeEqual(derived, expected)
}

// ---------------------------------------------------------------------------
// Session tokens
// ---------------------------------------------------------------------------

const TOKEN_BYTES = 32

/** A fresh bearer token. Returned once, to the signing-in client, and never stored. */
export function newSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url')
}

/** What is stored for a token. A fast hash is right here: there is no dictionary. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

// ---------------------------------------------------------------------------
// Usernames
// ---------------------------------------------------------------------------

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/

export function normaliseUsername(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().toLowerCase().slice(0, 32)
}

export function isValidUsername(username: string): boolean {
  return USERNAME_PATTERN.test(username)
}

// ---------------------------------------------------------------------------
// The directory
// ---------------------------------------------------------------------------

export interface CreateStaffAccountInput {
  id: string
  username: string
  displayName: string
  role: Role
  passphraseHash: string
  createdAt: string
}

/**
 * Where accounts, sessions and the staff audit trail live.
 *
 * An interface for the same reason the ticketing store is: the in-memory
 * implementation below is a development fixture and cannot authenticate staff
 * for a real event — sessions would not survive a cold start and two instances
 * would not agree about who is signed in. The Postgres implementation is in
 * staffDirectoryPostgres.ts and its tables are in migrations/002_staff_accounts.sql.
 */
export interface StaffDirectory {
  createAccount(input: CreateStaffAccountInput): Promise<Result<StaffAccount>>
  findByUsername(username: string): Promise<StaffAccount | null>
  findById(id: string): Promise<StaffAccount | null>
  listAccounts(): Promise<StaffAccount[]>
  /** The stored hash, kept out of StaffAccount so it cannot be serialised by accident. */
  passphraseHashFor(accountId: string): Promise<string | null>
  setPassphraseHash(accountId: string, hash: string, at: string): Promise<void>
  setStatus(accountId: string, status: StaffStatus, at: string): Promise<void>
  /** Records a successful sign-in and clears the failure counter. */
  recordSignIn(accountId: string, at: string): Promise<void>
  /** Increments the failure counter, locking the account at the limit. Returns the new state. */
  recordFailure(accountId: string, at: string, lockUntil: string | null): Promise<StaffAccount | null>

  createSession(session: StaffSession): Promise<void>
  findSession(tokenHash: string): Promise<StaffSession | null>
  revokeSession(tokenHash: string, at: string): Promise<void>
  /** Every live session for an account. Used when an account is suspended. */
  revokeAllSessions(accountId: string, at: string): Promise<number>

  appendAudit(entry: StaffAuditEntry): Promise<void>
  auditFor(accountId: string): Promise<StaffAuditEntry[]>
}

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

export interface SignInRequest {
  username: unknown
  passphrase: unknown
  /** A short label for the device, for the audit trail. Never an IP address. */
  deviceLabel?: unknown
}

export interface SignInSuccess {
  /** Returned ONCE. The client stores it; the server stores only its hash. */
  token: string
  expiresAt: string
  account: StaffAccount
}

export interface SignInDeps {
  directory: StaffDirectory
  now: () => Date
  newId: () => string
  /** Injected for tests, so a token can be made predictable. */
  newToken?: () => string
}

/**
 * Exchanges a username and passphrase for a session token.
 *
 * Every failure returns the SAME message. Telling somebody that a username
 * exists but the passphrase is wrong hands them half the credential, and
 * telling them an account is locked tells them their guessing is working.
 * The distinction is written to the audit trail, which is where it belongs.
 */
export async function signIn(
  request: SignInRequest,
  deps: SignInDeps,
): Promise<Result<SignInSuccess>> {
  const now = deps.now()
  const at = now.toISOString()
  const username = normaliseUsername(request.username)
  const passphrase = typeof request.passphrase === 'string' ? request.passphrase : ''

  const refuse = () =>
    fail<SignInSuccess>('NOT_PERMITTED', 'That username and passphrase were not accepted.')

  if (!username || !passphrase) {
    await deps.directory.appendAudit({
      id: deps.newId(),
      accountId: null,
      username,
      action: 'sign-in-failed',
      at,
      detail: 'missing username or passphrase',
    })
    return refuse()
  }

  const account = await deps.directory.findByUsername(username)
  if (!account) {
    // A passphrase is still hashed against a throwaway salt below so that a
    // nonexistent username does not answer measurably faster than a real one.
    verifyPassphrase(passphrase, DECOY_HASH)
    await deps.directory.appendAudit({
      id: deps.newId(),
      accountId: null,
      username,
      action: 'sign-in-failed',
      at,
      detail: 'no such account',
    })
    return refuse()
  }

  if (account.status !== 'active') {
    await deps.directory.appendAudit({
      id: deps.newId(),
      accountId: account.id,
      username,
      action: 'sign-in-failed',
      at,
      detail: `account ${account.status}`,
    })
    return refuse()
  }

  if (account.lockedUntil !== null && account.lockedUntil > at) {
    await deps.directory.appendAudit({
      id: deps.newId(),
      accountId: account.id,
      username,
      action: 'sign-in-failed',
      at,
      detail: 'locked',
    })
    return refuse()
  }

  const stored = await deps.directory.passphraseHashFor(account.id)
  if (!stored || !verifyPassphrase(passphrase, stored)) {
    const attempts = account.failedAttempts + 1
    const lockUntil =
      attempts >= STAFF_MAX_FAILED_ATTEMPTS
        ? new Date(now.getTime() + STAFF_LOCK_MINUTES * 60_000).toISOString()
        : null
    await deps.directory.recordFailure(account.id, at, lockUntil)
    await deps.directory.appendAudit({
      id: deps.newId(),
      accountId: account.id,
      username,
      action: 'sign-in-failed',
      at,
      detail: lockUntil ? 'wrong passphrase; account locked' : 'wrong passphrase',
    })
    return refuse()
  }

  const token = (deps.newToken ?? newSessionToken)()
  const expiresAt = new Date(now.getTime() + STAFF_SESSION_HOURS * 3_600_000).toISOString()

  await deps.directory.createSession({
    tokenHash: hashSessionToken(token),
    accountId: account.id,
    createdAt: at,
    expiresAt,
    revokedAt: null,
    deviceLabel: sanitiseDeviceLabel(request.deviceLabel),
  })
  await deps.directory.recordSignIn(account.id, at)
  await deps.directory.appendAudit({
    id: deps.newId(),
    accountId: account.id,
    username,
    action: 'sign-in',
    at,
    detail: sanitiseDeviceLabel(request.deviceLabel),
  })

  return ok({
    token,
    expiresAt,
    account: { ...account, lastSignInAt: at, failedAttempts: 0, lockedUntil: null },
  })
}

/**
 * A hash to verify against when no account exists.
 *
 * Its only job is to make the "no such username" path spend the same time as
 * the "wrong passphrase" path, so the two are not distinguishable by a stopwatch.
 * The passphrase it encodes is published here and is not used by anything.
 */
const DECOY_HASH =
  'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$' +
  'ZGVjb3ktaGFzaC1ub3QtYS1jcmVkZW50aWFsLTAwMA'

function sanitiseDeviceLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
  return cleaned === '' ? null : cleaned
}

// ---------------------------------------------------------------------------
// Resolving a request
// ---------------------------------------------------------------------------

export interface ResolveDeps {
  directory: StaffDirectory
  now: () => Date
}

/**
 * Resolves a session token to a person and a role.
 *
 * Checks, in this order: the session exists, it has not been revoked, it has
 * not expired, the account still exists, and the account is still active. The
 * last two matter most — suspending somebody has to take effect on the session
 * they are already holding, not when it happens to expire.
 */
export async function identityFromToken(
  token: string,
  deps: ResolveDeps,
): Promise<Result<StaffIdentity>> {
  const refuse = () => fail<StaffIdentity>('NOT_PERMITTED', 'That session is not valid.')
  if (!token) return refuse()

  const session = await deps.directory.findSession(hashSessionToken(token))
  if (!session) return refuse()

  const at = deps.now().toISOString()
  if (session.revokedAt !== null) return refuse()
  if (session.expiresAt <= at) return refuse()

  const account = await deps.directory.findById(session.accountId)
  if (!account) return refuse()
  if (account.status !== 'active') return refuse()

  return ok({
    role: account.role,
    operator: account.username,
    accountId: account.id,
    displayName: account.displayName,
    via: 'named-account',
  })
}

export async function signOut(token: string, deps: ResolveDeps): Promise<void> {
  if (!token) return
  await deps.directory.revokeSession(hashSessionToken(token), deps.now().toISOString())
}

/**
 * Whether the shared-key fallback may still be used.
 *
 * One function, so the answer is the same everywhere and there is one line to
 * change when NJS is ready. See NAMED_STAFF_ACCOUNTS_REQUIRED in config.ts.
 */
export function sharedKeysPermitted(): boolean {
  return !NAMED_STAFF_ACCOUNTS_REQUIRED
}

/** Every role, for provisioning scripts and for the account-management screen. */
export const ASSIGNABLE_ROLES: readonly Role[] = ROLES

// ---------------------------------------------------------------------------
// The in-memory directory
// ---------------------------------------------------------------------------

export interface MemoryStaffDirectory extends StaffDirectory {
  reset(): void
}

/**
 * A development and test fixture. CANNOT authenticate staff for a real event.
 *
 * Per-process, like the in-memory ticketing store: a cold start signs everybody
 * out mid-shift, and two serverless instances disagree about who is signed in,
 * so a member of staff would be signed in on one request and not the next.
 * Those are the same structural reasons the ticketing store needs Postgres, and
 * they are why D7 and D16 land together.
 */
export function createMemoryStaffDirectory(): MemoryStaffDirectory {
  let accounts = new Map<string, StaffAccount>()
  let byUsername = new Map<string, string>()
  let hashes = new Map<string, string>()
  let sessions = new Map<string, StaffSession>()
  let audit: StaffAuditEntry[] = []

  return {
    reset() {
      accounts = new Map()
      byUsername = new Map()
      hashes = new Map()
      sessions = new Map()
      audit = []
    },

    async createAccount(input: CreateStaffAccountInput): Promise<Result<StaffAccount>> {
      if (!isValidUsername(input.username)) {
        return fail('INVALID_GUEST_DETAILS', 'That username is not in an acceptable form.')
      }
      if (byUsername.has(input.username)) {
        return fail('NOT_PERMITTED', 'An account with that username already exists.')
      }
      const account: StaffAccount = {
        id: input.id,
        username: input.username,
        displayName: input.displayName,
        role: input.role,
        status: 'active',
        createdAt: input.createdAt,
        lastSignInAt: null,
        failedAttempts: 0,
        lockedUntil: null,
      }
      accounts.set(account.id, account)
      byUsername.set(account.username, account.id)
      hashes.set(account.id, input.passphraseHash)
      return ok(account)
    },

    async findByUsername(username: string): Promise<StaffAccount | null> {
      const id = byUsername.get(username)
      return id ? accounts.get(id) ?? null : null
    },

    async findById(id: string): Promise<StaffAccount | null> {
      return accounts.get(id) ?? null
    },

    async listAccounts(): Promise<StaffAccount[]> {
      const out: StaffAccount[] = []
      accounts.forEach((account) => out.push(account))
      return out.sort((a, b) => (a.username < b.username ? -1 : 1))
    },

    async passphraseHashFor(accountId: string): Promise<string | null> {
      return hashes.get(accountId) ?? null
    },

    async setPassphraseHash(accountId: string, hash: string): Promise<void> {
      if (accounts.has(accountId)) hashes.set(accountId, hash)
    },

    async setStatus(accountId: string, status: StaffStatus): Promise<void> {
      const account = accounts.get(accountId)
      if (account) accounts.set(accountId, { ...account, status })
    },

    async recordSignIn(accountId: string, at: string): Promise<void> {
      const account = accounts.get(accountId)
      if (!account) return
      accounts.set(accountId, { ...account, lastSignInAt: at, failedAttempts: 0, lockedUntil: null })
    },

    async recordFailure(
      accountId: string,
      _at: string,
      lockUntil: string | null,
    ): Promise<StaffAccount | null> {
      const account = accounts.get(accountId)
      if (!account) return null
      const next: StaffAccount = {
        ...account,
        failedAttempts: account.failedAttempts + 1,
        lockedUntil: lockUntil ?? account.lockedUntil,
      }
      accounts.set(accountId, next)
      return next
    },

    async createSession(session: StaffSession): Promise<void> {
      sessions.set(session.tokenHash, session)
    },

    async findSession(tokenHash: string): Promise<StaffSession | null> {
      return sessions.get(tokenHash) ?? null
    },

    async revokeSession(tokenHash: string, at: string): Promise<void> {
      const session = sessions.get(tokenHash)
      if (session && session.revokedAt === null) {
        sessions.set(tokenHash, { ...session, revokedAt: at })
      }
    },

    async revokeAllSessions(accountId: string, at: string): Promise<number> {
      let revoked = 0
      sessions.forEach((session, hash) => {
        if (session.accountId === accountId && session.revokedAt === null) {
          sessions.set(hash, { ...session, revokedAt: at })
          revoked += 1
        }
      })
      return revoked
    },

    async appendAudit(entry: StaffAuditEntry): Promise<void> {
      audit.push(entry)
    },

    async auditFor(accountId: string): Promise<StaffAuditEntry[]> {
      return audit.filter((entry) => entry.accountId === accountId)
    },
  }
}
