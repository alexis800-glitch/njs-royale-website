// References, serials and ticket signatures.
//
// Three jobs, kept together because they share one alphabet and one rule about
// what may appear in a QR code.
//
// =========================================================================
// THE ALPHABET
// =========================================================================
//
// Crockford base32, minus the letters that are misread when a guest reads a
// reference down the telephone to Accounts: I, L and O look like 1 and 0, and U
// is dropped by Crockford to avoid an unfortunate four-letter accident. What is
// left is 10 digits and 20 letters, all unambiguous, all uppercase.
//
// Uppercase matters for a second reason. A QR code can encode its contents in
// ALPHANUMERIC mode — digits, uppercase A-Z, space and $ % * + - . / : — which
// packs 2 characters into 11 bits instead of 8 bits per byte. A payload kept
// inside that charset is roughly a third smaller as a QR symbol, which means
// fewer modules, larger modules at the same print size, and a code that scans
// from further away in poor light at a gate at night. So the payload uses this
// alphabet and a ':' separator, and nothing else.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { TICKETING_ENABLED } from './config.ts'

/** 32 unambiguous uppercase characters. Index is the symbol's value. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * A random identifier of `length` characters from the alphabet.
 *
 * Rejection sampling, not modulo: `byte % 32` would favour the first 8 symbols
 * because 256 is not a multiple of 32... which it is, in fact, so modulo would
 * be uniform here. It is written as a mask anyway (`byte & 31`) because that is
 * uniform by construction and stays correct if the alphabet ever changes length,
 * rather than being correct by a coincidence a later edit could break.
 */
export function randomCode(length: number): string {
  if (length <= 0) throw new Error('randomCode length must be positive')
  // Two bytes per character, so a changed alphabet length can reject freely.
  const bytes = randomBytes(length * 2)
  let out = ''
  let i = 0
  while (out.length < length) {
    if (i >= bytes.length) {
      // Exhausted the buffer — only reachable with a non-power-of-two alphabet.
      return out + randomCode(length - out.length)
    }
    const value = bytes[i++]!
    if (ALPHABET.length === 32) {
      out += ALPHABET[value & 31]
      continue
    }
    const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length
    if (value < limit) out += ALPHABET[value % ALPHABET.length]
  }
  return out
}

/**
 * Entropy in a code of `length` characters, in bits. For the comment above the
 * reference format, and for a test to assert the margin rather than trust it.
 */
export function codeEntropyBits(length: number): number {
  return Math.floor(length * Math.log2(ALPHABET.length))
}

// ---------------------------------------------------------------------------
// Order references
// ---------------------------------------------------------------------------

/**
 * An order reference: NJS-D19-7F3K2P.
 *
 * Three parts, because each does something:
 *
 *   NJS   the resort, so a reference found on its own is identifiable
 *   D19   the event, so Accounts can sort a bank statement without a lookup
 *   6 chars  30 bits of randomness, so a reference cannot be guessed
 *
 * Unguessable matters more than it looks. A reference is the thing a guest
 * quotes to retrieve their order, so a guessable one is an enumeration attack
 * on other people's orders. 30 bits is about a billion possibilities against an
 * event selling hundreds of tickets — a hit rate of roughly one in a million
 * even after a million attempts, and the API rate-limits long before that.
 */
export const REFERENCE_RANDOM_LENGTH = 6

export function orderReference(eventPrefix: string): string {
  return `NJS-${eventPrefix}-${randomCode(REFERENCE_RANDOM_LENGTH)}`
}

/** Ticket serial: T-9HK4M2QX. Printed under the QR code for a human to read out. */
export const SERIAL_RANDOM_LENGTH = 8

export function ticketSerial(): string {
  return `T-${randomCode(SERIAL_RANDOM_LENGTH)}`
}

/** Internal row identifier. Not shown to a guest; not in a QR code. */
export function newId(): string {
  return randomCode(26)
}

// ---------------------------------------------------------------------------
// Ticket signatures
// ---------------------------------------------------------------------------

/**
 * The QR payload version. Bump it when the signed fields change.
 *
 * It is inside the signed material, so an old payload cannot be replayed as a
 * new one, and a gate reading a version it does not understand refuses rather
 * than guessing.
 */
export const PAYLOAD_VERSION = 'NJS1'

/** Signature length in base32 characters. 16 x 5 = 80 bits. */
export const SIGNATURE_LENGTH = 16

/**
 * A development signing key, used only where TICKETING_ENABLED is true.
 *
 * It is a constant in a public repository, so it is worthless as a secret and
 * is not pretending otherwise. Its only purpose is that a developer can walk
 * the journey without first provisioning a secret. On production
 * TICKETING_ENABLED is false and no ticket is issued at all; and
 * requireSigningKey() refuses to fall back when VERCEL_ENV is 'production', so
 * the fallback cannot be reached there even if the master gate were changed.
 */
const DEVELOPMENT_KEY = 'njs-ticketing-development-key-not-a-secret'

let warnedAboutDevelopmentKey = false

/**
 * The HMAC key for ticket signatures.
 *
 * TICKET_SIGNING_SECRET is a server-side secret, set per environment. It must
 * be long: a short key turns an 80-bit signature into a key nobody has to
 * break, because they can guess it instead.
 */
export function requireSigningKey(): string {
  const configured = process.env.TICKET_SIGNING_SECRET
  if (configured && configured.length >= 32) return configured

  if (process.env.VERCEL_ENV === 'production') {
    // Unreachable while ticketing is gated off production, and a loud failure
    // rather than a silent weak key if that ever changes.
    throw new Error('TICKET_SIGNING_SECRET is required to issue tickets on production')
  }
  if (configured && configured.length > 0) {
    throw new Error('TICKET_SIGNING_SECRET is set but shorter than 32 characters')
  }
  if (!TICKETING_ENABLED) {
    throw new Error('Ticket signing requested while ticketing is disabled')
  }
  if (!warnedAboutDevelopmentKey) {
    warnedAboutDevelopmentKey = true
    console.warn(
      JSON.stringify({
        event: 'ticketing_development_signing_key',
        detail: 'TICKET_SIGNING_SECRET is unset; using the development key. Never on production.',
      }),
    )
  }
  return DEVELOPMENT_KEY
}

/** The fields a signature covers. Everything a gate must be able to trust offline. */
export interface SignedTicketFields {
  serial: string
  eventId: string
  categoryId: string
  admits: number
}

/**
 * The exact bytes that get signed.
 *
 * Length-prefixed, not simply joined. `a:b` and `a:b` joined from different
 * splits can collide — ('a','b') and ('a:b','') produce the same string with a
 * plain join, so one ticket's signature could verify another's fields. Prefixing
 * each field with its length makes the encoding unambiguous.
 */
function signingMaterial(fields: SignedTicketFields): string {
  const parts = [PAYLOAD_VERSION, fields.serial, fields.eventId, fields.categoryId, String(fields.admits)]
  return parts.map((p) => `${p.length}:${p}`).join('|')
}

/** base32 of the first ceil(5n/8) bytes of the digest, truncated to n characters. */
function base32Truncated(digest: Buffer, length: number): string {
  let bits = 0
  let value = 0
  let out = ''
  for (let i = 0; i < digest.length; i++) {
    value = (value << 8) | digest[i]!
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
      if (out.length === length) return out
    }
  }
  return out
}

export function signTicketFields(fields: SignedTicketFields, key = requireSigningKey()): string {
  const mac = createHmac('sha256', key).update(signingMaterial(fields)).digest()
  return base32Truncated(mac, SIGNATURE_LENGTH)
}

/**
 * The QR payload: NJS1:T-9HK4M2QX:SIGNATURE16CHARS
 *
 * Only the serial travels, not the event or the category. The gate looks those
 * up — or, offline, reads them from its cached manifest — and verifies the
 * signature against what it looked up. So a payload cannot assert a category it
 * was not issued for: changing the category changes the signed material, and
 * the signature then fails.
 *
 * Every character is in the QR alphanumeric charset. A test asserts it.
 */
export function ticketPayload(fields: SignedTicketFields, key?: string): string {
  return `${PAYLOAD_VERSION}:${fields.serial}:${signTicketFields(fields, key)}`
}

export interface ParsedPayload {
  version: string
  serial: string
  signature: string
}

/** Parses without verifying. A malformed payload is not an error worth detail. */
export function parsePayload(payload: string): ParsedPayload | null {
  const parts = payload.trim().toUpperCase().split(':')
  if (parts.length !== 3) return null
  const [version, serial, signature] = parts as [string, string, string]
  if (version !== PAYLOAD_VERSION) return null
  if (serial.length < 3 || signature.length !== SIGNATURE_LENGTH) return null
  return { version, serial, signature }
}

/**
 * Whether a payload's signature matches the fields the gate looked up.
 *
 * Constant-time comparison. A fast-exit comparison leaks, through timing, how
 * many leading characters of a forged signature were right, which turns an
 * 80-bit guess into 16 guesses of one character.
 */
export function verifyTicketSignature(
  signature: string,
  fields: SignedTicketFields,
  key?: string,
): boolean {
  const expected = signTicketFields(fields, key)
  const a = Buffer.from(signature.toUpperCase(), 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/** The QR alphanumeric charset, exported so a test can assert payloads stay inside it. */
export const QR_ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'
