// NJS Royale Beach Resort — confirmed site location.
//
// The coordinates are the surveyed resort pin, not the centre of Mosere-Kogo Village.
// Every map, directions link and the Resort JSON-LD read from here so they cannot drift.

export const RESORT_NAME = 'NJS Royale Beach Resort'

export const RESORT_ADDRESS_LINES = [
  'Mosere-Kogo Village, via Eko Akete',
  'Ibeju-Lekki, Lagos State, Nigeria',
] as const

/**
 * The resort's two published telephone numbers, authorised by Mrs. Shuler on
 * 30 November 2026. These are the ONLY numbers that may appear on the public
 * website; the number published before this date is withdrawn and must
 * not return. A test fails the build if it reappears anywhere.
 *
 * Each carries three forms because they are not interchangeable: the display
 * form is how a Nigerian guest reads it, the E.164 form is what the Resort
 * schema needs, and the href is what a dialler follows.
 *
 * They are kept apart rather than merged into one "resort number" because
 * they ring different places. Restaurant reservations are a dining matter;
 * general enquiries are everything else, including anything about guest
 * rooms, which do not open until 23 July 2027.
 */
export interface ResortPhone {
  label: string
  display: string
  e164: string
  href: string
}

function phone(label: string, display: string, e164: string): ResortPhone {
  return { label, display, e164, href: `tel:${e164}` }
}

export const PHONE_RESTAURANT = phone('Restaurant Reservations', '0704 732 4244', '+2347047324244')
export const PHONE_ENQUIRIES = phone('General Enquiries', '0814 308 5252', '+2348143085252')

/** Both, in the order they are shown. */
export const RESORT_PHONES: ResortPhone[] = [PHONE_RESTAURANT, PHONE_ENQUIRIES]

/**
 * The number a general contact point should use — policy pages, error
 * messages, the Resort schema, the "Call to Enquire" button. Named rather
 * than aliased to a bare RESORT_PHONE so that choosing it is a decision at
 * each call site rather than a default nobody revisits.
 */
export const PRIMARY_CONTACT_PHONE = PHONE_ENQUIRIES

/** The published enquiry mailbox. */
export const RESORT_EMAIL = 'info@njsbeachresort.com'
export const RESORT_EMAIL_HREF = `mailto:${RESORT_EMAIL}`

/**
 * The footer's enquiry action: a mailto with a subject already filled in.
 *
 * Subject only, deliberately. A pre-filled body asking for dates and guest
 * numbers would start to read like a reservation request, and no booking
 * functionality is approved — this opens a blank enquiry, nothing more. The
 * subject is encoded because an em dash and spaces are not valid raw in a URL.
 */
export const ENQUIRY_SUBJECT = 'Enquiry — NJS Royale Beach Resort'
export const RESORT_ENQUIRY_MAILTO = `mailto:${RESORT_EMAIL}?subject=${encodeURIComponent(
  ENQUIRY_SUBJECT,
)}`

export const RESORT_COORDINATES = { latitude: 6.427361, longitude: 3.685278 } as const

const COORDS = '6.427361,3.685278'

/** Google Maps directions to the pin. No API key. */
export const DIRECTIONS_URL = `https://www.google.com/maps/dir/?api=1&destination=${COORDS}`

/** A plain Google Maps link to the pin, used for schema.org `hasMap`. */
export const MAP_LINK_URL = `https://www.google.com/maps/search/?api=1&query=${COORDS}`

/** Keyless Google Maps embed with a marker on the pin. Loaded only after the visitor asks. */
export const MAP_EMBED_URL = `https://www.google.com/maps?q=${COORDS}&z=15&output=embed`
