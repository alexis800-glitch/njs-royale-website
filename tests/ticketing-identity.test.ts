import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PAYLOAD_VERSION,
  QR_ALPHANUMERIC,
  SIGNATURE_LENGTH,
  codeEntropyBits,
  orderReference,
  parsePayload,
  randomCode,
  signTicketFields,
  ticketPayload,
  ticketSerial,
  verifyTicketSignature,
  type SignedTicketFields,
} from '../lib/ticketing/identity.ts'

const KEY = 'a-test-signing-key-of-at-least-32-characters'

const FIELDS: SignedTicketFields = {
  serial: 'T-9HK4M2QX',
  eventId: 'njs-phase-one-opening-2026-12-19',
  categoryId: 'table-6',
  admits: 6,
}

test('a payload verifies against the fields it was signed for', () => {
  const payload = ticketPayload(FIELDS, KEY)
  const parsed = parsePayload(payload)
  assert.ok(parsed)
  assert.equal(parsed!.version, PAYLOAD_VERSION)
  assert.equal(parsed!.serial, FIELDS.serial)
  assert.equal(verifyTicketSignature(parsed!.signature, FIELDS, KEY), true)
})

test('a payload does NOT verify for a different category — so it cannot upgrade itself', () => {
  // The attack this closes: a Regular ticket holder editing the category in a
  // payload to admit to the VIP area. The category is inside the signed
  // material, so changing it invalidates the signature.
  const payload = ticketPayload(FIELDS, KEY)
  const parsed = parsePayload(payload)!
  assert.equal(verifyTicketSignature(parsed.signature, { ...FIELDS, categoryId: 'vip' }, KEY), false)
})

test('a payload does not verify for a different admission count', () => {
  const parsed = parsePayload(ticketPayload(FIELDS, KEY))!
  assert.equal(verifyTicketSignature(parsed.signature, { ...FIELDS, admits: 60 }, KEY), false)
})

test('a payload does not verify for a different event', () => {
  const parsed = parsePayload(ticketPayload(FIELDS, KEY))!
  assert.equal(verifyTicketSignature(parsed.signature, { ...FIELDS, eventId: 'other' }, KEY), false)
})

test('a payload does not verify under a different key', () => {
  const parsed = parsePayload(ticketPayload(FIELDS, KEY))!
  assert.equal(verifyTicketSignature(parsed.signature, FIELDS, `${KEY}-rotated`), false)
})

test('the signed material is unambiguous: shifting a separator cannot collide', () => {
  // Without length-prefixing, ('a','b') and ('a:b','') can produce the same
  // joined string, so one ticket's signature could verify another's fields.
  const a = signTicketFields({ serial: 'A', eventId: 'B', categoryId: 'C', admits: 1 }, KEY)
  const b = signTicketFields({ serial: 'A:B', eventId: 'C', categoryId: '', admits: 1 }, KEY)
  assert.notEqual(a, b)
})

test('every character of a payload is inside the QR alphanumeric charset', () => {
  // Alphanumeric mode packs 2 characters into 11 bits instead of 8 bits per
  // byte, which means a smaller symbol, larger modules at the same print size,
  // and a code that scans from further away in poor light.
  for (let i = 0; i < 200; i++) {
    const payload = ticketPayload({ ...FIELDS, serial: ticketSerial() }, KEY)
    for (const character of payload.split('')) {
      assert.ok(
        QR_ALPHANUMERIC.indexOf(character) !== -1,
        `'${character}' in ${payload} is outside the QR alphanumeric charset`,
      )
    }
  }
})

test('a malformed payload is rejected rather than half-parsed', () => {
  assert.equal(parsePayload(''), null)
  assert.equal(parsePayload('nonsense'), null)
  assert.equal(parsePayload('NJS1:T-ABC'), null)
  assert.equal(parsePayload('NJS0:T-ABCDEFGH:0123456789ABCDEF'), null, 'wrong version')
  assert.equal(parsePayload('NJS1:T-ABCDEFGH:TOOSHORT'), null, 'short signature')
  assert.equal(parsePayload('NJS1:T-ABCDEFGH:0123456789ABCDEF:EXTRA'), null, 'extra field')
})

test('a payload parses case-insensitively, because a scanner may uppercase it', () => {
  const payload = ticketPayload(FIELDS, KEY)
  const parsed = parsePayload(payload.toLowerCase())
  assert.ok(parsed)
  assert.equal(verifyTicketSignature(parsed!.signature, FIELDS, KEY), true)
})

test('signatures are the declared length', () => {
  assert.equal(signTicketFields(FIELDS, KEY).length, SIGNATURE_LENGTH)
})

test('codes avoid the characters that are misread down a telephone', () => {
  const sample = randomCode(4000)
  for (const forbidden of ['I', 'L', 'O', 'U']) {
    assert.equal(
      sample.indexOf(forbidden),
      -1,
      `'${forbidden}' is ambiguous when a guest reads a reference to Accounts`,
    )
  }
  assert.match(sample, /^[0-9A-HJKMNP-TV-Z]+$/)
})

test('an order reference has enough entropy that it cannot be enumerated', () => {
  // A reference is how a guest retrieves their order, so a guessable one is an
  // enumeration attack on other people's tickets.
  assert.ok(codeEntropyBits(6) >= 30, 'six characters should carry at least 30 bits')
  const reference = orderReference('D19')
  assert.match(reference, /^NJS-D19-[0-9A-HJKMNP-TV-Z]{6}$/)
})

test('references and serials do not repeat across many draws', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 5000; i++) seen.add(orderReference('D19'))
  assert.equal(seen.size, 5000, 'references collided, which would merge two guests’ orders')

  const serials = new Set<string>()
  for (let i = 0; i < 5000; i++) serials.add(ticketSerial())
  assert.equal(serials.size, 5000)
})

test('the character distribution is not visibly skewed', () => {
  // A modulo bias would concentrate codes on the first few symbols, which
  // reduces the real entropy below what codeEntropyBits claims.
  const sample = randomCode(32000)
  const counts = new Map<string, number>()
  for (const character of sample.split('')) {
    counts.set(character, (counts.get(character) ?? 0) + 1)
  }
  assert.equal(counts.size, 32, 'every symbol in the alphabet should appear')
  const expected = 32000 / 32
  counts.forEach((count, character) => {
    assert.ok(
      Math.abs(count - expected) < expected * 0.35,
      `'${character}' appeared ${count} times against an expected ${expected}`,
    )
  })
})
