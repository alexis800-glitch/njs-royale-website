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
 * The resort's enquiry line. Two forms, because they are not interchangeable:
 * the display form is how a Nigerian guest reads it, the E.164 form is what a
 * tel: link and the Resort schema need.
 */
export const RESORT_PHONE_DISPLAY = '0707 533 4158'
export const RESORT_PHONE_E164 = '+2347075334158'
export const RESORT_PHONE_HREF = `tel:${RESORT_PHONE_E164}`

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
