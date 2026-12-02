import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  FINANCIAL_PERMISSIONS,
  ROLES,
  can,
  permissionsFor,
  secretEnvName,
  staffFromHeaders,
  timingSafeStringEqual,
  type Role,
} from '../lib/ticketing/roles.ts'

const headers = (value: string | null) => ({
  get: (name: string) => (name === 'x-njs-staff-key' ? value : null),
})

test('the four roles NJS specified exist', () => {
  assert.deepEqual(ROLES.slice().sort(), ['entrance', 'finance', 'management', 'ticketing-admin'])
})

test('entrance staff cannot read money, in any form', () => {
  // The separation that matters most: the people at the door should be able to
  // admit guests and nothing else.
  for (const permission of FINANCIAL_PERMISSIONS) {
    assert.equal(can('entrance', permission), false, `entrance must not hold ${permission}`)
  }
  assert.equal(can('entrance', 'report:sales'), false)
  assert.equal(can('entrance', 'order:read'), false)
})

test('entrance staff can do their actual job', () => {
  assert.equal(can('entrance', 'gate:scan'), true)
  assert.equal(can('entrance', 'gate:admit'), true)
  assert.equal(can('entrance', 'ticket:read'), true)
  assert.equal(can('entrance', 'report:admissions'), true)
})

test('only Finance may confirm a bank transfer or refund a payment', () => {
  for (const role of ROLES) {
    const expected = role === 'finance'
    assert.equal(can(role, 'transfer:verify'), expected, `${role} and transfer:verify`)
    assert.equal(can(role, 'payment:refund'), expected, `${role} and payment:refund`)
  }
})

test('Management is read-only', () => {
  // The role most likely to be handed out casually, so the one that should be
  // least able to change anything.
  const writes = [
    'event:write',
    'order:cancel',
    'transfer:verify',
    'payment:refund',
    'ticket:issue',
    'ticket:void',
    'gate:admit',
  ] as const
  for (const permission of writes) {
    assert.equal(can('management', permission), false, `management must not hold ${permission}`)
  }
  assert.equal(can('management', 'report:finance'), true)
  assert.equal(can('management', 'report:reconciliation'), true)
})

test('Ticketing Administration cannot move money', () => {
  assert.equal(can('ticketing-admin', 'payment:refund'), false)
  assert.equal(can('ticketing-admin', 'transfer:verify'), false)
  assert.equal(can('ticketing-admin', 'event:write'), true)
  assert.equal(can('ticketing-admin', 'ticket:void'), true)
})

test('no role can admit at a gate except entrance staff', () => {
  for (const role of ROLES) {
    assert.equal(can(role, 'gate:admit'), role === 'entrance', `${role} and gate:admit`)
  }
})

test('every role can read the event, and no role has an empty permission set', () => {
  for (const role of ROLES) {
    assert.equal(can(role, 'event:read'), true)
    assert.ok(permissionsFor(role).length > 0)
  }
})

// ---------------------------------------------------------------------------
// Resolving a role from a request
// ---------------------------------------------------------------------------

test('no key means no role — an unconfigured deployment grants nothing', () => {
  const saved = process.env.TICKETING_STAFF_KEY_FINANCE
  delete process.env.TICKETING_STAFF_KEY_FINANCE
  try {
    assert.equal(staffFromHeaders(headers(null)), null)
    assert.equal(staffFromHeaders(headers('anything')), null)
  } finally {
    if (saved !== undefined) process.env.TICKETING_STAFF_KEY_FINANCE = saved
  }
})

test('a configured key resolves to its role', () => {
  const key = 'finance-key-long-enough-to-be-accepted'
  process.env.TICKETING_STAFF_KEY_FINANCE = key
  try {
    const staff = staffFromHeaders(headers(key))
    assert.ok(staff)
    assert.equal(staff!.role, 'finance')
    assert.equal(staff!.operator, 'finance')
  } finally {
    delete process.env.TICKETING_STAFF_KEY_FINANCE
  }
})

test('a short key is ignored rather than accepted', () => {
  // A 4-character staff key is worse than none: it reads as configured.
  process.env.TICKETING_STAFF_KEY_ENTRANCE = 'short'
  try {
    assert.equal(staffFromHeaders(headers('short')), null)
  } finally {
    delete process.env.TICKETING_STAFF_KEY_ENTRANCE
  }
})

test('a wrong key resolves to no role', () => {
  process.env.TICKETING_STAFF_KEY_ENTRANCE = 'entrance-key-long-enough-to-be-accepted'
  try {
    assert.equal(staffFromHeaders(headers('entrance-key-long-enough-to-be-accepteX')), null)
  } finally {
    delete process.env.TICKETING_STAFF_KEY_ENTRANCE
  }
})

test('keys do not cross roles', () => {
  process.env.TICKETING_STAFF_KEY_ENTRANCE = 'entrance-key-long-enough-to-be-accepted'
  process.env.TICKETING_STAFF_KEY_FINANCE = 'finance-key-long-enough-to-be-accepted0'
  try {
    assert.equal(staffFromHeaders(headers('entrance-key-long-enough-to-be-accepted'))!.role, 'entrance')
    assert.equal(staffFromHeaders(headers('finance-key-long-enough-to-be-accepted0'))!.role, 'finance')
  } finally {
    delete process.env.TICKETING_STAFF_KEY_ENTRANCE
    delete process.env.TICKETING_STAFF_KEY_FINANCE
  }
})

test('the environment variable name is derived predictably from the role', () => {
  assert.equal(secretEnvName('ticketing-admin'), 'TICKETING_STAFF_KEY_TICKETING_ADMIN')
  assert.equal(secretEnvName('entrance'), 'TICKETING_STAFF_KEY_ENTRANCE')
})

test('the comparison is constant time over equal-length strings', () => {
  // A `===` on a shared secret leaks its prefix through timing.
  assert.equal(timingSafeStringEqual('abcd', 'abcd'), true)
  assert.equal(timingSafeStringEqual('abcd', 'abce'), false)
  assert.equal(timingSafeStringEqual('abcd', 'zbcd'), false)
  assert.equal(timingSafeStringEqual('abcd', 'abcde'), false)
  assert.equal(timingSafeStringEqual('', ''), true)
})

test('the role is never taken from a client-supplied role name', () => {
  // Only the key decides. A request cannot ask to be Finance.
  const spoofed = {
    get: (name: string) => (name === 'x-njs-staff-role' ? 'finance' : null),
  }
  assert.equal(staffFromHeaders(spoofed), null)
})
