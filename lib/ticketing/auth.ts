// One place where a request becomes a person and a role.
//
// Two mechanisms, in a deliberate order:
//
//   1. a named staff account's session token, in `x-njs-staff-token`
//   2. a shared per-role key, in `x-njs-staff-key`
//
// The token is tried first so that once accounts exist, a device holding both
// uses the one that can be attributed to a person. The shared key is refused
// outright once NAMED_STAFF_ACCOUNTS_REQUIRED is set — see
// sharedKeysPermitted() in staff.ts — which is how the fallback is retired
// without touching any route.
//
// Every route calls this and nothing else. Routes then ask
// `can(identity.role, permission)` exactly as before: the permission model in
// roles.ts is untouched by D7, which is what it was written to allow.

import { staffFromHeaders } from './roles.ts'
import {
  identityFromToken,
  sharedKeysPermitted,
  type StaffDirectory,
  type StaffIdentity,
} from './staff.ts'

export const STAFF_TOKEN_HEADER = 'x-njs-staff-token'
export const STAFF_KEY_HEADER = 'x-njs-staff-key'

export interface AuthDeps {
  /** Null where no directory is configured, which is the in-memory preview. */
  directory: StaffDirectory | null
  now: () => Date
}

/**
 * Resolves the staff identity for a request, or null.
 *
 * Null means "not signed in" and nothing more specific. A caller must not try
 * to explain which mechanism failed: an endpoint that says "your token expired
 * but your shared key would have worked" is an endpoint that teaches an
 * attacker the shape of the system.
 */
export async function resolveStaff(
  request: { headers: { get(name: string): string | null } },
  deps: AuthDeps,
): Promise<StaffIdentity | null> {
  const token = request.headers.get(STAFF_TOKEN_HEADER)
  if (token && deps.directory) {
    const identity = await identityFromToken(token, {
      directory: deps.directory,
      now: deps.now,
    })
    if (identity.ok) return identity.value
    // A presented-but-invalid token is NOT allowed to fall through to a shared
    // key. Otherwise an expired session would silently downgrade a named member
    // of staff to an anonymous role, and the audit trail would quietly lose the
    // person at exactly the moment something went wrong.
    return null
  }

  if (!sharedKeysPermitted()) return null

  const shared = staffFromHeaders(request.headers)
  if (!shared) return null
  return {
    role: shared.role,
    operator: shared.operator,
    accountId: null,
    displayName: shared.role,
    via: 'shared-key',
  }
}
