import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import {
  APPROVED_EVENTS,
  CATEGORY_REGULAR,
  CATEGORY_TABLE_6,
  CATEGORY_VIP,
  capacityFor,
  findCategory,
  findEvent,
  priceFor,
} from '../lib/ticketing/catalogue.ts'
import { PRICES_APPROVED } from '../lib/ticketing/config.ts'

// The guard tests. These exist so that inventing a price fails the build rather
// than reaching a guest.

test('the APPROVED catalogue carries no prices and no capacities', () => {
  for (const event of APPROVED_EVENTS) {
    for (const category of event.categories) {
      assert.equal(
        category.price,
        null,
        `${category.name} has a price. NJS has not approved prices; it must stay null.`,
      )
      assert.equal(
        category.capacity,
        null,
        `${category.name} has a capacity. NJS has not approved capacities; it must stay null.`,
      )
      assert.deepEqual(
        category.benefits,
        [],
        `${category.name} lists benefits. Marketing has not approved any.`,
      )
    }
  }
})

test('PRICES_APPROVED is false until NJS approves prices in a reviewed commit', () => {
  assert.equal(PRICES_APPROVED, false)
})

test('the three categories NJS specified are present, with the right admission counts', () => {
  const event = APPROVED_EVENTS[0]!
  const ids = event.categories.map((c) => c.id)
  assert.deepEqual(ids.slice().sort(), [CATEGORY_REGULAR, CATEGORY_TABLE_6, CATEGORY_VIP].slice().sort())

  const byId = new Map(event.categories.map((c) => [c.id, c]))
  assert.equal(byId.get(CATEGORY_REGULAR)!.admits, 1)
  assert.equal(byId.get(CATEGORY_VIP)!.admits, 1)
  // The whole point of the category: one ticket, six people.
  assert.equal(byId.get(CATEGORY_TABLE_6)!.admits, 6)
})

test('priceFor refuses a null price rather than defaulting to zero', () => {
  const category = { ...APPROVED_EVENTS[0]!.categories[0]!, price: null }
  const result = priceFor(category)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'PRICE_NOT_SET')
})

test('capacityFor treats null as UNKNOWN, not unlimited', () => {
  const category = { ...APPROVED_EVENTS[0]!.categories[0]!, capacity: null }
  const result = capacityFor(category)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'CAPACITY_NOT_SET')
})

test('a zero capacity is a real answer, distinct from unknown', () => {
  const category = { ...APPROVED_EVENTS[0]!.categories[0]!, capacity: 0 }
  const result = capacityFor(category)
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.value, 0)
})

test('an unknown event and an unknown category are refused, not guessed', () => {
  const missing = findEvent('not-an-event')
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.error.code, 'EVENT_NOT_FOUND')

  const event = findEvent('phase-one-opening')
  assert.equal(event.ok, true)
  if (event.ok) {
    const category = findCategory(event.value, 'not-a-category')
    assert.equal(category.ok, false)
    if (!category.ok) assert.equal(category.error.code, 'CATEGORY_NOT_FOUND')
  }
})

test('the indicative overlay is gated on the environment, not on a plain variable', () => {
  // The whole file is read rather than the value imported, because the value in
  // THIS process depends on this process's environment. What matters is that
  // the gate is derived from VERCEL_ENV and cannot be switched on by setting
  // some other variable.
  const source = readFileSync('lib/ticketing/config.ts', 'utf8')
  assert.match(
    source,
    /export const TICKETING_ENABLED = process\.env\.VERCEL_ENV !== 'production'/,
    'TICKETING_ENABLED must be derived from VERCEL_ENV',
  )
  assert.match(
    source,
    /export const SHOW_INDICATIVE_AMOUNTS = TICKETING_ENABLED && !PRICES_APPROVED/,
    'the indicative overlay must depend on the master gate',
  )
  assert.doesNotMatch(
    source,
    /TICKETING_ENABLED = process\.env\.TICKETING_ENABLED/,
    'a feature that can take money must not be one dashboard typo from live',
  )
})

test('live payments are not authorised, and that is a constant rather than a variable', () => {
  const source = readFileSync('lib/ticketing/config.ts', 'utf8')
  assert.match(source, /export const LIVE_PAYMENTS_AUTHORISED = false/)
})
