// Validation for a ticket order.
//
// Reuses lib/registrations/normalise.ts rather than writing a second set of
// cleaners: the site already has one considered answer to "what does a Nigerian
// telephone number look like", and having two would mean the ticketing record
// and the registration record disagreed about the same guest.
//
// Framework-free, so the API route, the service and the tests can all import it.

import { normaliseEmail, normalisePhone, sanitiseText } from '../registrations/normalise.ts'
import { LIMITS } from './config.ts'
import type { GuestDetails, TicketCategory } from './types.ts'

export type FieldErrors = Record<string, string>

export const FIELD_LIMITS = {
  fullName: 120,
  email: 254,
  phone: 32,
  partyName: 120,
} as const

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Shortest plausible international number, in digits. Guards typos, not formats. */
const MIN_PHONE_DIGITS = 10
const MAX_PHONE_DIGITS = 15

export interface OrderRequestFields {
  fullName?: unknown
  email?: unknown
  phone?: unknown
  partyName?: unknown
  /** categoryId -> quantity. */
  quantities?: unknown
}

export interface ValidatedOrder {
  guest: GuestDetails
  /** Only categories with a quantity above zero. */
  quantities: { categoryId: string; quantity: number }[]
}

export type ValidationResult =
  | { ok: true; value: ValidatedOrder }
  | { ok: false; errors: FieldErrors; message?: string }

export function validateOrderRequest(
  input: OrderRequestFields,
  categories: TicketCategory[],
): ValidationResult {
  const errors: FieldErrors = {}

  const fullName = sanitiseText(input.fullName, FIELD_LIMITS.fullName)
  if (!fullName) errors.fullName = 'Enter the lead guest’s full name.'
  else if (fullName.length < 2) errors.fullName = 'Enter the lead guest’s full name.'

  const email = normaliseEmail(input.email).slice(0, FIELD_LIMITS.email)
  if (!email) errors.email = 'Enter an email address — the tickets are sent to it.'
  else if (!EMAIL_PATTERN.test(email))
    errors.email = 'Enter an email address in the format name@example.com.'

  const phoneDisplay = sanitiseText(input.phone, FIELD_LIMITS.phone)
  const phone = normalisePhone(phoneDisplay)
  if (!phoneDisplay) errors.phone = 'Enter a telephone number.'
  else if (phone.length < MIN_PHONE_DIGITS || phone.length > MAX_PHONE_DIGITS)
    errors.phone = 'Enter a telephone number including the area code.'

  const partyNameRaw = sanitiseText(input.partyName, FIELD_LIMITS.partyName)
  const partyName = partyNameRaw === '' ? null : partyNameRaw

  // ── Quantities ────────────────────────────────────────────────────────────
  const quantities: { categoryId: string; quantity: number }[] = []
  const raw = input.quantities
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors, message: 'Choose at least one ticket.' }
  }
  const supplied = raw as Record<string, unknown>

  let total = 0
  for (const key of Object.keys(supplied)) {
    const category = categories.find((c) => c.id === key)
    if (!category) {
      // An unknown category is not a field error a guest can fix; it means the
      // page and the server disagree, which is worth refusing outright.
      return { ok: false, errors, message: 'That ticket type is not available.' }
    }
    const value = supplied[key]
    const quantity = typeof value === 'number' ? value : Number(value)
    if (!Number.isInteger(quantity) || quantity < 0) {
      errors[`quantity:${key}`] = 'Choose a whole number of tickets.'
      continue
    }
    if (quantity === 0) continue
    if (quantity > LIMITS.maxPerCategory) {
      errors[`quantity:${key}`] =
        `Up to ${LIMITS.maxPerCategory} ${category.name} tickets can be ordered at once. For a larger party, please call us.`
      continue
    }
    quantities.push({ categoryId: key, quantity })
    total += quantity
  }

  if (quantities.length === 0 && Object.keys(errors).length === 0) {
    return { ok: false, errors, message: 'Choose at least one ticket.' }
  }
  if (total > LIMITS.maxPerOrder) {
    return {
      ok: false,
      errors,
      message: `Up to ${LIMITS.maxPerOrder} tickets can be ordered at once. For a larger party, please call us.`,
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors }

  // Stable order, so the stored lines and the displayed lines agree and so two
  // identical orders produce identical rows.
  quantities.sort((a, b) => {
    const rankA = categories.find((c) => c.id === a.categoryId)?.rank ?? 0
    const rankB = categories.find((c) => c.id === b.categoryId)?.rank ?? 0
    return rankA - rankB
  })

  return {
    ok: true,
    value: {
      guest: { fullName, email, phone, phoneDisplay, partyName },
      quantities,
    },
  }
}
