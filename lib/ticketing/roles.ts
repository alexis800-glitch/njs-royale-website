// Role-based access for ticketing staff.
//
// =========================================================================
// WHAT THIS IS AND WHAT IT IS NOT
// =========================================================================
//
// This file defines the PERMISSION MODEL: four roles, the operations each may
// perform, and one function that decides. That part is real, is tested, and is
// what the API routes enforce.
//
// It is NOT an authentication system, and this project does not have one. There
// is no user table, no password, no session, no identity provider. So
// `staffFromHeaders` below resolves a role from a per-role shared secret held
// in the environment, which is adequate for a protected preview being shown to
// NJS and is NOT adequate for an event taking money at a gate. Specifically, a
// shared secret cannot tell you WHICH member of entrance staff scanned a
// ticket, cannot be revoked for one person, and cannot be rotated without
// telling everybody at once.
//
// Choosing the real mechanism is on the open-decisions list, because it is a
// business decision about how NJS staff accounts are managed, not a technical
// detail. What matters here is that the permission model does not have to
// change when it is chosen: routes ask `can(role, permission)`, and whatever
// establishes the role plugs in above that line.
//
// The audit trail is built for named operators, not shared ones: AdmissionRecord
// carries `operator`, and it is written from whatever identity the request
// carries. Under shared secrets that value is the role name, which is honest
// but not useful; under real accounts it becomes a person without any other
// change.

import { NAMED_STAFF_ACCOUNTS_REQUIRED } from './config.ts'

/** The four roles NJS specified. */
export type Role =
  /** Sets up events, categories, prices and capacities; reissues and voids tickets. */
  | 'ticketing-admin'
  /** Verifies bank transfers, handles refunds, reconciles. */
  | 'finance'
  /** Scans at the gate. */
  | 'entrance'
  /** Reads everything, changes nothing. */
  | 'management'

export const ROLES: readonly Role[] = ['ticketing-admin', 'finance', 'entrance', 'management']

export type Permission =
  // Catalogue
  | 'event:read'
  | 'event:write'
  // Orders
  | 'order:read'
  | 'order:cancel'
  // Payments
  | 'transfer:verify'
  | 'payment:refund'
  // Tickets
  | 'ticket:read'
  | 'ticket:issue'
  | 'ticket:void'
  // Gate
  | 'gate:scan'
  | 'gate:admit'
  // Reporting
  | 'report:sales'
  | 'report:finance'
  | 'report:admissions'
  | 'report:reconciliation'

/**
 * Who may do what.
 *
 * Written out in full rather than derived from a hierarchy, because these roles
 * are not a hierarchy: Finance may refund but may not admit at a gate, and
 * entrance staff may admit but must not see revenue. A "levels" model would
 * force one of those to be wrong.
 *
 * Management is read-only by design. It is the role most likely to be handed
 * out casually, so the one that should be least able to change anything.
 */
const PERMISSIONS: Record<Role, readonly Permission[]> = {
  'ticketing-admin': [
    'event:read',
    'event:write',
    'order:read',
    'order:cancel',
    'ticket:read',
    'ticket:issue',
    'ticket:void',
    'report:sales',
    'report:admissions',
  ],
  finance: [
    'event:read',
    'order:read',
    'order:cancel',
    'transfer:verify',
    'payment:refund',
    'ticket:read',
    'ticket:void',
    'report:sales',
    'report:finance',
    'report:reconciliation',
  ],
  entrance: [
    'event:read',
    'ticket:read',
    'gate:scan',
    'gate:admit',
    'report:admissions',
  ],
  management: [
    'event:read',
    'order:read',
    'ticket:read',
    'report:sales',
    'report:finance',
    'report:admissions',
    'report:reconciliation',
  ],
}

export function can(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role].indexOf(permission) !== -1
}

export function permissionsFor(role: Role): readonly Permission[] {
  return PERMISSIONS[role]
}

/** Deliberately narrow: entrance staff must never be able to read money. */
export const FINANCIAL_PERMISSIONS: readonly Permission[] = [
  'report:finance',
  'report:reconciliation',
  'payment:refund',
  'transfer:verify',
]

export interface Staff {
  role: Role
  /**
   * Who acted, for the audit trail.
   *
   * Under shared secrets this is the role name. Under real staff accounts it
   * becomes a person, and nothing else here changes.
   */
  operator: string
}

/**
 * Resolves a role from a shared per-role key in request headers.
 *
 * PREVIEW ONLY, AND SUPERSEDED. Each role's secret is read from the
 * environment, and a role whose secret is unset cannot be assumed at all — so
 * an unconfigured deployment grants nothing rather than everything.
 *
 * It returns null outright once NAMED_STAFF_ACCOUNTS_REQUIRED is set, which is
 * how the shared-key path is retired: one constant, and every key stops
 * working at once. Until then this remains the preview's mechanism, and its
 * deficiency is named in lib/ticketing/staff.ts rather than glossed over —
 * it cannot say WHICH member of staff acted.
 *
 * Comparison is length-checked then constant-time, because a shared secret
 * compared with `===` leaks its prefix through timing just as a signature does.
 */
export function staffFromHeaders(
  headers: { get(name: string): string | null },
  compare: (a: string, b: string) => boolean = timingSafeStringEqual,
): Staff | null {
  if (NAMED_STAFF_ACCOUNTS_REQUIRED) return null

  const presented = headers.get('x-njs-staff-key')
  if (!presented) return null

  for (const role of ROLES) {
    const expected = process.env[secretEnvName(role)]
    if (!expected || expected.length < 16) continue
    if (compare(presented, expected)) {
      return { role, operator: role }
    }
  }
  return null
}

export function secretEnvName(role: Role): string {
  return `TICKETING_STAFF_KEY_${role.toUpperCase().replace(/-/g, '_')}`
}

/**
 * Constant-time string comparison, without node:crypto so this module stays
 * importable anywhere. A length mismatch is reported immediately, which is
 * acceptable: the length of a staff key is not the secret.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let difference = 0
  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return difference === 0
}
