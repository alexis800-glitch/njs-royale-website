// Synthetic UAT figures. FICTIONAL. NOT NJS PRICES.
//
// =========================================================================
// WHY THESE NUMBERS LIVE HERE AND NOWHERE ELSE
// =========================================================================
//
// The engine cannot be exercised end to end without an amount and a capacity,
// and Marketing has approved neither. So this fixture supplies both — and it
// supplies them from tests/, which is never imported by a page, a route or a
// component, and is not part of any deployed bundle.
//
// lib/ticketing/catalogue.ts is deliberately NOT touched. Its prices and
// capacities remain null, its safeguards remain in force, and the test that
// asserts the approved catalogue carries no amounts still passes. A number
// written into that file would become indistinguishable from an approved one;
// a number written here cannot be mistaken for anything but a test fixture.
//
// =========================================================================
// THE FIGURES, AND WHY THEY LOOK LIKE THIS
// =========================================================================
//
// ₦12,345 / ₦45,678 / ₦123,456 were supplied as synthetic test values. They are
// kept exactly as supplied, because their shape is useful: each is an odd
// number with no trailing zeros, so a rounding bug, a kobo/naira confusion or a
// silently dropped line shows up as a wrong total rather than hiding inside a
// tidy figure. A price of ₦10,000 would multiply and divide cleanly through
// almost any mistake.
//
// They are also obviously not considered pricing, which is the point. No guest
// ever sees them: the UAT suite runs in Node, not in a browser, and the
// indicative overlay that preview deployments use is a separate mechanism in
// catalogue.ts with its own visible labelling.
//
// =========================================================================
// WHY THE EVENT ID IS NOT THE REAL ONE
// =========================================================================
//
// A synthetic ticket must never validate at a real gate. Tickets are signed
// over their event id, so giving this fixture its own id means a ticket issued
// under UAT fails the gate's entitlement check against the opening event even
// if the signing key were shared. Reusing OPENING_EVENT_ID would have left
// nothing but operator discipline between a test ticket and the door.

import { RESORT_ADDRESS_LINES } from '../../lib/location.ts'
import {
  CATEGORY_REGULAR,
  CATEGORY_TABLE_6,
  CATEGORY_VIP,
} from '../../lib/ticketing/catalogue.ts'
import { money, type TicketCategory, type TicketedEvent } from '../../lib/ticketing/types.ts'
import type { EventSource } from '../../lib/ticketing/service.ts'
import { ok, fail, type Result } from '../../lib/ticketing/types.ts'

/** Loud enough that it cannot appear in a report without being noticed. */
export const SYNTHETIC_WARNING = 'SYNTHETIC TEST DATA — FICTIONAL FIGURES, NOT NJS PRICES'

export const SYNTHETIC_EVENT_ID = 'uat-synthetic-event-not-an-njs-event'
export const SYNTHETIC_EVENT_SLUG = 'uat-synthetic'

/** The fictional unit prices, in kobo. */
export const SYNTHETIC_PRICES_MINOR = {
  [CATEGORY_REGULAR]: 1_234_500, // ₦12,345
  [CATEGORY_VIP]: 4_567_800, // ₦45,678
  [CATEGORY_TABLE_6]: 12_345_600, // ₦123,456
} as const

/** The fictional capacities, in units. A Table for 6 unit is one table. */
export const SYNTHETIC_CAPACITIES = {
  [CATEGORY_REGULAR]: 150,
  [CATEGORY_VIP]: 60,
  [CATEGORY_TABLE_6]: 20,
} as const

/** How many people each unit admits. Structural, and the same as the real catalogue. */
export const SYNTHETIC_ADMITS = {
  [CATEGORY_REGULAR]: 1,
  [CATEGORY_VIP]: 1,
  [CATEGORY_TABLE_6]: 6,
} as const

export const SYNTHETIC_CATEGORY_IDS = [CATEGORY_REGULAR, CATEGORY_VIP, CATEGORY_TABLE_6] as const
export type SyntheticCategoryId = (typeof SYNTHETIC_CATEGORY_IDS)[number]

function syntheticCategories(): TicketCategory[] {
  return [
    {
      id: CATEGORY_REGULAR,
      name: 'Regular',
      summary: 'Synthetic test category. Not an NJS offer.',
      admits: SYNTHETIC_ADMITS[CATEGORY_REGULAR],
      price: money(SYNTHETIC_PRICES_MINOR[CATEGORY_REGULAR]),
      capacity: SYNTHETIC_CAPACITIES[CATEGORY_REGULAR],
      benefits: [],
      rank: 1,
    },
    {
      id: CATEGORY_VIP,
      name: 'VIP',
      summary: 'Synthetic test category. Not an NJS offer.',
      admits: SYNTHETIC_ADMITS[CATEGORY_VIP],
      price: money(SYNTHETIC_PRICES_MINOR[CATEGORY_VIP]),
      capacity: SYNTHETIC_CAPACITIES[CATEGORY_VIP],
      benefits: [],
      rank: 2,
    },
    {
      id: CATEGORY_TABLE_6,
      name: 'Table for 6',
      summary: 'Synthetic test category. Not an NJS offer.',
      admits: SYNTHETIC_ADMITS[CATEGORY_TABLE_6],
      price: money(SYNTHETIC_PRICES_MINOR[CATEGORY_TABLE_6]),
      capacity: SYNTHETIC_CAPACITIES[CATEGORY_TABLE_6],
      benefits: [],
      rank: 3,
    },
  ]
}

/**
 * The synthetic event.
 *
 * `salesStatus: 'on-sale'` because the point of the fixture is to exercise the
 * sale path. The approved event stays 'announced'.
 */
export function syntheticEvent(
  overrides: Partial<TicketedEvent> = {},
): TicketedEvent {
  return {
    id: SYNTHETIC_EVENT_ID,
    slug: SYNTHETIC_EVENT_SLUG,
    name: `UAT Synthetic Event — ${SYNTHETIC_WARNING}`,
    tagline: SYNTHETIC_WARNING,
    description: SYNTHETIC_WARNING,
    // Deliberately the real opening date, so date handling is exercised
    // against the date the platform will actually face.
    dateIso: '2026-12-19',
    dateDisplay: 'Saturday, December 19, 2026',
    timeDisplay: '11:00 a.m. until midnight',
    venueName: 'NJS Royale Beach Resort',
    venueLines: RESORT_ADDRESS_LINES,
    categories: syntheticCategories(),
    salesStatus: 'on-sale',
    ...overrides,
  }
}

/**
 * The fixture as an EventSource, for ServiceDeps.catalogue.
 *
 * Capacities can be narrowed per test — the last-ticket contention case wants a
 * category with one unit left, which is cheaper to arrange by shrinking the
 * capacity than by placing 149 orders.
 */
export function syntheticCatalogue(options: {
  capacities?: Partial<Record<string, number>>
  salesStatus?: TicketedEvent['salesStatus']
  event?: Partial<TicketedEvent>
} = {}): EventSource {
  const base = syntheticEvent(options.event)
  const event: TicketedEvent = {
    ...base,
    salesStatus: options.salesStatus ?? base.salesStatus,
    categories: base.categories.map((category) => {
      const override = options.capacities?.[category.id]
      return override === undefined ? category : { ...category, capacity: override }
    }),
  }
  return {
    findEvent(idOrSlug: string): Result<TicketedEvent> {
      if (idOrSlug === event.id || idOrSlug === event.slug) return ok(event)
      return fail('EVENT_NOT_FOUND', 'That event could not be found.')
    },
  }
}

/** The signing key the UAT suite uses. Fixed, so payloads are reproducible. */
export const SYNTHETIC_SIGNING_KEY = 'uat-synthetic-signing-key-not-a-real-njs-secret'
