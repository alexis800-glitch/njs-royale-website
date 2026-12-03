// The event catalogue — the approved facts, and nothing else.
//
// =========================================================================
// WHY EVERY PRICE AND CAPACITY IS NULL
// =========================================================================
//
// Marketing has not approved prices, capacities or benefits for the opening
// event. So this file carries none. The three categories are real — Regular,
// VIP and Table for 6 were specified by NJS — and their names, their summaries
// and how many people each admits are structural facts the journey needs. The
// numbers are not here and must not be added by anyone who is not acting on a
// written approval from Mrs. Shuler or Marketing.
//
// `price: null` is a committed state, not a placeholder to fill in. The engine
// treats it as a refusal: priceFor() returns PRICE_NOT_SET, the order service
// will not create an order against it, and the page says prices are to be
// announced instead of showing a number. A test asserts that the approved
// catalogue contains no amounts, so inventing one fails the build.
//
// `capacity: null` is treated the same way, and deliberately does NOT mean
// unlimited. An order against an unknown capacity is refused. Overselling an
// event is the one failure a guest cannot be apologised out of: they have paid,
// they have travelled, and there is no seat. Refusing to sell against an
// unknown number is the only safe reading of null.
//
// =========================================================================
// THE INDICATIVE OVERLAY
// =========================================================================
//
// A payment-to-ticket journey cannot be demonstrated without an amount, so
// INDICATIVE_AMOUNTS supplies synthetic ones. They are:
//
//   - applied only where SHOW_INDICATIVE_AMOUNTS is true, which is never on
//     production, because TICKETING_ENABLED is false there;
//   - deliberately round and implausible as real pricing;
//   - labelled at every point they are rendered (see components/ticketing),
//     as an indicative placeholder that is not an NJS price.
//
// They exist so the engine can be exercised and reviewed. They are not a way
// to publish a price early, and no guest ever sees one.

import { RESORT_ADDRESS_LINES } from '../location.ts'
import { PRICES_APPROVED, SHOW_INDICATIVE_AMOUNTS } from './config.ts'
import { fail, money, ok, type Money, type Result, type TicketCategory, type TicketedEvent } from './types.ts'

// ---------------------------------------------------------------------------
// The approved catalogue
// ---------------------------------------------------------------------------

/** Category identities. Stable strings — they appear in stored orders and tickets. */
export const CATEGORY_REGULAR = 'regular'
export const CATEGORY_VIP = 'vip'
export const CATEGORY_TABLE_6 = 'table-6'

/**
 * The three categories NJS specified.
 *
 * `summary` describes what the category IS, without claiming a benefit nobody
 * has approved. "Reserved seating for six" is structural — it follows from
 * admitting six people at one table. "Complimentary champagne" would not be,
 * and so is not here.
 */
const OPENING_CATEGORIES: TicketCategory[] = [
  {
    id: CATEGORY_REGULAR,
    name: 'Regular',
    summary: 'General admission to the opening, the resort lounges and the private beach.',
    admits: 1,
    price: null,
    capacity: null,
    benefits: [],
    rank: 1,
  },
  {
    id: CATEGORY_VIP,
    name: 'VIP',
    summary: 'Admission with access to the VIP areas of the opening.',
    admits: 1,
    price: null,
    capacity: null,
    benefits: [],
    rank: 2,
  },
  {
    id: CATEGORY_TABLE_6,
    name: 'Table for 6',
    summary: 'One reserved table admitting a party of six, who may arrive together or separately.',
    admits: 6,
    price: null,
    capacity: null,
    benefits: [],
    rank: 3,
  },
]

export const OPENING_EVENT_ID = 'njs-phase-one-opening-2026-12-19'
export const OPENING_EVENT_SLUG = 'phase-one-opening'

/**
 * The opening event.
 *
 * Dates come from lib/opening.ts rather than being written out again, because
 * the same facts already appear across the site and drifted when they were
 * duplicated. The venue is the resort itself, so the address comes from
 * lib/location.ts for the same reason.
 *
 * salesStatus is 'announced', not 'on-sale': the event is public but orders
 * cannot be placed until prices and capacities are approved and NJS opens
 * sales.
 */
const OPENING_EVENT: TicketedEvent = {
  id: OPENING_EVENT_ID,
  slug: OPENING_EVENT_SLUG,
  name: 'NJS Royale Phase One Opening',
  tagline: 'The resort opens. Be there for the first evening.',
  description:
    'NJS Royale opens on December 19, 2026. Yahweh Heights, Voyage and Royale Horizon, the resort lounges, live entertainment and the private beach, on the first day the resort receives guests.',
  dateIso: '2026-12-19',
  dateDisplay: 'Saturday, December 19, 2026',
  timeDisplay: '11:00 a.m. until midnight',
  venueName: 'NJS Royale Beach Resort',
  venueLines: RESORT_ADDRESS_LINES,
  categories: OPENING_CATEGORIES,
  salesStatus: 'announced',
}

/**
 * Every event the engine knows about.
 *
 * One entry today. A rooftop evening, a restaurant sitting, a swimming-academy
 * term or a cinema screening is a new entry here plus its categories — not a
 * new engine, a new page or a new payment integration.
 */
export const EVENTS: TicketedEvent[] = [OPENING_EVENT]

export function findEvent(idOrSlug: string): Result<TicketedEvent> {
  const found = EVENTS.find((e) => e.id === idOrSlug || e.slug === idOrSlug)
  if (!found) return fail('EVENT_NOT_FOUND', 'That event could not be found.')
  return ok(withIndicativeAmounts(found))
}

export function findCategory(event: TicketedEvent, categoryId: string): Result<TicketCategory> {
  const found = event.categories.find((c) => c.id === categoryId)
  if (!found) return fail('CATEGORY_NOT_FOUND', 'That ticket type could not be found.')
  return ok(found)
}

/**
 * The price of one unit, or a refusal.
 *
 * The single place the engine is allowed to learn what something costs. Nothing
 * reads `category.price` directly to decide an amount, so there is one function
 * to audit rather than a dozen call sites.
 */
export function priceFor(category: TicketCategory): Result<Money> {
  if (category.price === null) {
    return fail(
      'PRICE_NOT_SET',
      'Ticket prices for this event have not been announced yet.',
    )
  }
  return ok(category.price)
}

/** The capacity of a category, or a refusal. Null is unknown, never unlimited. */
export function capacityFor(category: TicketCategory): Result<number> {
  if (category.capacity === null) {
    return fail(
      'CAPACITY_NOT_SET',
      'Ticket availability for this event has not been confirmed yet.',
    )
  }
  return ok(category.capacity)
}

// ---------------------------------------------------------------------------
// The indicative overlay
// ---------------------------------------------------------------------------

/**
 * Synthetic amounts and capacities, for demonstration only.
 *
 * Round numbers, chosen to be obviously not a considered price. Applied only
 * off production, and labelled wherever they are rendered.
 */
const INDICATIVE_AMOUNTS: Record<string, { minor: number; capacity: number }> = {
  [CATEGORY_REGULAR]: { minor: 1_000_000, capacity: 400 },
  [CATEGORY_VIP]: { minor: 5_000_000, capacity: 100 },
  [CATEGORY_TABLE_6]: { minor: 30_000_000, capacity: 20 },
}

/**
 * Returns the event with indicative amounts applied, or unchanged.
 *
 * Unchanged is the production path: SHOW_INDICATIVE_AMOUNTS is false there
 * because TICKETING_ENABLED is false, so the nulls survive and the page says
 * prices are to be announced.
 */
function withIndicativeAmounts(event: TicketedEvent): TicketedEvent {
  if (!SHOW_INDICATIVE_AMOUNTS) return event
  return {
    ...event,
    // Sales open under the overlay so the journey is walkable on preview. On
    // production this stays 'announced' and no order can be placed.
    salesStatus: 'on-sale',
    categories: event.categories.map((category) => {
      const indicative = INDICATIVE_AMOUNTS[category.id]
      if (!indicative) return category
      return {
        ...category,
        price: money(indicative.minor),
        capacity: indicative.capacity,
      }
    }),
  }
}

/**
 * Whether an amount anywhere in the interface is indicative rather than approved.
 *
 * The interface reads this to decide whether to stamp a price with the
 * placeholder label. It is a function of the gates, not of the number itself,
 * so a real approved price cannot accidentally inherit the label.
 */
export const AMOUNTS_ARE_INDICATIVE = SHOW_INDICATIVE_AMOUNTS && !PRICES_APPROVED

/** The label every indicative amount carries. One string, so it cannot drift. */
export const INDICATIVE_LABEL = 'Indicative placeholder — not an NJS price'

/**
 * The approved catalogue, with no overlay, for tests and for audit.
 *
 * Exported so a test can assert that what NJS has actually approved contains no
 * amounts, independently of whatever the gates are doing in that environment.
 */
export const APPROVED_EVENTS: readonly TicketedEvent[] = [OPENING_EVENT]
