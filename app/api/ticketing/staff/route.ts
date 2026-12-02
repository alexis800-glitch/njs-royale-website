import { randomUUID } from 'node:crypto'
import { NAMED_STAFF_ACCOUNTS_REQUIRED, TICKETING_ENABLED } from '@/lib/ticketing/config'
import { resolveStaff, STAFF_TOKEN_HEADER } from '@/lib/ticketing/auth'
import { permissionsFor } from '@/lib/ticketing/roles'
import { signIn, signOut } from '@/lib/ticketing/staff'
import { staffDirectory, usingDurableStore } from '@/lib/ticketing/server'
import {
  bucketKey,
  clientIp,
  isSameOrigin,
  json,
  rateLimit,
  readJsonBody,
  tooManyRequests,
} from '@/lib/ticketing/http'

// Staff sign-in and sign-out — D7.
//
// POST { action: 'sign-in', username, passphrase, deviceLabel? }
//   → { ok, token, expiresAt, role, permissions, … }
// POST { action: 'sign-out' }  with the token in x-njs-staff-token
//
// =========================================================================
// WHY THE TOKEN IS RETURNED IN THE BODY AND NOT SET AS A COOKIE
// =========================================================================
//
// The entrance console is used on a shared device at a gate. A cookie would
// persist silently across whoever picks the phone up next, which at a gate
// means the admission that gets recorded is attributed to whoever signed in
// first that evening. Returning the token to the console makes signing out — or
// simply closing the console — an actual sign-out, and makes "who is signed in"
// something the operator can see.
//
// =========================================================================
// WHAT IS RATE LIMITED, AND WHY MORE TIGHTLY THAN THE REST
// =========================================================================
//
// Sign-in is the one endpoint where guessing pays, so it has its own bucket
// keyed on the caller and a per-account lockout behind it (see staff.ts). Two
// layers, because the per-IP limit is defeated by many devices and the
// per-account lockout is defeated by spreading guesses across accounts.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }
  if (!isSameOrigin(request, request.headers.get('host'))) {
    return json(403, { ok: false, message: 'This request could not be accepted.' })
  }

  const ip = clientIp(request)
  const limit = rateLimit(bucketKey('staff-auth', ip))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const body = await readJsonBody(request)
  if (!body.ok) return body.response

  const directory = staffDirectory()
  const now = () => new Date()

  if (body.value.action === 'sign-out') {
    await signOut(request.headers.get(STAFF_TOKEN_HEADER) ?? '', { directory, now })
    // Always 200. Whether that token was valid is not something an unsigned-in
    // caller needs to learn from a sign-out.
    return json(200, { ok: true })
  }

  if (body.value.action !== 'sign-in') {
    return json(400, { ok: false, message: 'Unknown action.' })
  }

  const result = await signIn(
    {
      username: body.value.username,
      passphrase: body.value.passphrase,
      deviceLabel: body.value.deviceLabel,
    },
    { directory, now, newId: () => randomUUID() },
  )
  if (!result.ok) {
    // One message for every failure — wrong name, wrong passphrase, suspended,
    // locked. The distinction is in the audit trail, where it belongs, not in a
    // response that would teach an attacker which half they got right.
    return json(401, { ok: false, code: result.error.code, message: result.error.message })
  }

  const { account, token, expiresAt } = result.value
  return json(200, {
    ok: true,
    token,
    expiresAt,
    role: account.role,
    permissions: permissionsFor(account.role),
    operator: account.username,
    displayName: account.displayName,
    // Said plainly, because a session in the in-memory directory does not
    // survive a cold start and will not be recognised by a second instance.
    // Somebody rehearsing at a gate needs to know that is why they were signed
    // out, rather than concluding the system is unreliable.
    durableStore: usingDurableStore(),
    namedAccountsRequired: NAMED_STAFF_ACCOUNTS_REQUIRED,
  })
}

/** Who am I? The console calls this on load; it never includes a credential. */
export async function GET(request: Request) {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }
  const limit = rateLimit(bucketKey('staff-whoami', clientIp(request)))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const staff = await resolveStaff(request, {
    directory: staffDirectory(),
    now: () => new Date(),
  })
  if (!staff) {
    return json(401, { ok: false, code: 'NOT_PERMITTED', message: 'Not signed in.' })
  }
  return json(200, {
    ok: true,
    role: staff.role,
    permissions: permissionsFor(staff.role),
    operator: staff.operator,
    displayName: staff.displayName,
    via: staff.via,
    accountId: staff.accountId,
  })
}
