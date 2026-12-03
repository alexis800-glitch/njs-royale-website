// Reproducible synthetic guests, orders and payment fates.
//
// =========================================================================
// WHY A SEEDED GENERATOR RATHER THAN RANDOM DATA
// =========================================================================
//
// A UAT run that cannot be repeated is not evidence. With a fixed seed, run
// number 200 of this suite produces the same 200 guests, the same category
// mix and the same payment outcomes as run number 1 — so a failure can be
// reproduced, bisected and shown to somebody else.
//
// Math.random() is deliberately not used anywhere in this file. The generator
// below is a small xorshift, chosen because it is three lines, has no
// dependencies and is identical on every Node version.
//
// =========================================================================
// WHY THESE CONTACT DETAILS CANNOT REACH A REAL PERSON
// =========================================================================
//
// Names: invented. Any resemblance to a real guest is coincidental, and no
// name here was taken from the registrations table or from any NJS record.
//
// Emails: every address ends in `.test`. RFC 2606 reserves `.test` as a
// top-level domain that must never be installed in the public DNS, so an
// address at `@example.test` cannot be delivered anywhere by anyone, whatever
// a misconfigured mail setting does. The suite also sends nothing: there is no
// mail transport in the test harness at all.
//
// Phones: the Nigerian 0700 non-geographic range, with a fixed 555 block,
// rather than an 080/081/090 mobile prefix. A number from this fixture
// misdialled by a member of staff does not ring a guest's telephone.

import {
  CATEGORY_REGULAR,
  CATEGORY_TABLE_6,
  CATEGORY_VIP,
} from '../../lib/ticketing/catalogue.ts'
import type { PaymentMethod } from '../../lib/ticketing/types.ts'

// ---------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------

/** xorshift32. Deterministic, dependency-free, identical across Node versions. */
export function seeded(seed: number) {
  let state = seed >>> 0
  if (state === 0) state = 0x9e3779b9
  return {
    /** Next integer in [0, max). */
    int(max: number): number {
      state ^= state << 13
      state >>>= 0
      state ^= state >>> 17
      state ^= state << 5
      state >>>= 0
      return state % max
    },
    pick<T>(items: readonly T[]): T {
      return items[this.int(items.length)]!
    },
  }
}

// ---------------------------------------------------------------------------
// Invented people
// ---------------------------------------------------------------------------

const FIRST_NAMES = [
  'Adaeze', 'Bankole', 'Chiamaka', 'Damilare', 'Efe', 'Folasade', 'Gbemi',
  'Hauwa', 'Ifeoma', 'Jumoke', 'Kelechi', 'Lanre', 'Maryam', 'Ndidi',
  'Obiageli', 'Pelumi', 'Rukayat', 'Segun', 'Temitope', 'Uchenna',
  'Yewande', 'Zainab', 'Ayotunde', 'Blessing', 'Chukwuemeka', 'Dayo',
] as const

const LAST_NAMES = [
  'Abiodun', 'Balogun', 'Chukwu', 'Dauda', 'Eze', 'Fashola', 'Gowon',
  'Hassan', 'Ibrahim', 'Jegede', 'Kalu', 'Lawal', 'Mohammed', 'Nwosu',
  'Okonkwo', 'Peters', 'Quadri', 'Rotimi', 'Sanusi', 'Tijani',
  'Uzoma', 'Williams', 'Yakubu', 'Zubair',
] as const

export interface SyntheticGuest {
  /** 1-based, stable across runs. Appears in the email so a record is traceable. */
  index: number
  fullName: string
  email: string
  phone: string
  partyName: string | null
}

export function syntheticGuest(index: number, rng: ReturnType<typeof seeded>): SyntheticGuest {
  const first = rng.pick(FIRST_NAMES)
  const last = rng.pick(LAST_NAMES)
  // The index is in the local part so that a row in a report can be traced
  // back to the attempt that produced it without guessing.
  const email = `uat.guest.${String(index).padStart(3, '0')}@example.test`
  // 0700 555 xxxx: non-geographic range, fixed 555 block.
  const phone = `0700555${String(1000 + (index % 9000))}`
  return {
    index,
    fullName: `${first} ${last}`,
    email,
    phone,
    partyName: index % 7 === 0 ? `${last} party` : null,
  }
}

// ---------------------------------------------------------------------------
// What each attempt buys, and what becomes of the payment
// ---------------------------------------------------------------------------

/**
 * The fate scripted for an attempt.
 *
 * Every branch the brief asks about is represented, and assigned by index
 * rather than by chance, so each run exercises all of them and the counts are
 * the same every time.
 */
export type PaymentFate =
  /** Card paid, verified, tickets issued. */
  | 'card-succeeded'
  /** Card paid, then the provider redelivers the same webhook. */
  | 'card-succeeded-duplicate-webhook'
  /** Card declined. The hold must be released. */
  | 'card-failed'
  /** Guest left the hosted checkout. The hold must be released. */
  | 'card-abandoned'
  /** Guest never came back and never decided. The hold must lapse on its own. */
  | 'card-left-pending'
  /** Card paid and later refunded. Tickets must be void. */
  | 'card-refunded'
  /** Guest cancelled before paying. */
  | 'card-cancelled'
  /** Transfer declared, Accounts confirms the exact amount. */
  | 'transfer-verified'
  /** Transfer declared, Accounts finds a short payment. Must NOT issue tickets. */
  | 'transfer-wrong-amount'
  /** Transfer declared and never seen on the statement. Stays outstanding. */
  | 'transfer-unverified'

/** Fixed rotation. Primes against the category rotation so the mix is not aligned. */
export const FATE_ROTATION: readonly PaymentFate[] = [
  'card-succeeded',
  'card-succeeded',
  'card-failed',
  'card-succeeded',
  'card-abandoned',
  'transfer-verified',
  'card-succeeded',
  'card-left-pending',
  'card-succeeded-duplicate-webhook',
  'transfer-wrong-amount',
  'card-succeeded',
  'card-refunded',
  'card-succeeded',
  'transfer-unverified',
  'card-cancelled',
  'card-succeeded',
  'card-failed',
]

export function fateFor(index: number): PaymentFate {
  return FATE_ROTATION[index % FATE_ROTATION.length]!
}

export function methodFor(fate: PaymentFate): PaymentMethod {
  return fate.slice(0, 8) === 'transfer' ? 'bank-transfer' : 'paystack'
}

/**
 * The basket for an attempt.
 *
 * Weighted the way a real opening plausibly sells: mostly Regular, some VIP, a
 * few tables, and a minority of mixed baskets — because a mixed basket is the
 * case where a per-line capacity check and a per-order total can disagree, and
 * it would be the least-tested path if the generator only ever bought one
 * category at a time.
 */
export function basketFor(index: number, rng: ReturnType<typeof seeded>): Record<string, number> {
  const shape = index % 10
  if (shape === 0) {
    // Mixed: Regular and VIP together.
    return { [CATEGORY_REGULAR]: 1 + rng.int(3), [CATEGORY_VIP]: 1 + rng.int(2) }
  }
  if (shape === 1) return { [CATEGORY_TABLE_6]: 1 }
  if (shape === 2) return { [CATEGORY_VIP]: 1 + rng.int(3) }
  if (shape === 3) {
    // Mixed: a table plus Regular tickets for guests not at the table.
    return { [CATEGORY_REGULAR]: 1 + rng.int(2), [CATEGORY_TABLE_6]: 1 }
  }
  if (shape === 4) return { [CATEGORY_VIP]: 1 + rng.int(2) }
  return { [CATEGORY_REGULAR]: 1 + rng.int(4) }
}

export interface SyntheticAttempt {
  guest: SyntheticGuest
  basket: Record<string, number>
  fate: PaymentFate
  method: PaymentMethod
}

/**
 * The whole run, generated once.
 *
 * @param count how many booking attempts to generate.
 * @param seed  fixed by the caller, so the run is reproducible.
 */
export function syntheticRun(count: number, seed = 20_261_219): SyntheticAttempt[] {
  const rng = seeded(seed)
  const attempts: SyntheticAttempt[] = []
  for (let index = 1; index <= count; index++) {
    const fate = fateFor(index)
    attempts.push({
      guest: syntheticGuest(index, rng),
      basket: basketFor(index, rng),
      fate,
      method: methodFor(fate),
    })
  }
  return attempts
}
