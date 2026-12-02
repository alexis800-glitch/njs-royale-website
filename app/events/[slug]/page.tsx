import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { Calendar, Clock, MapPin } from 'lucide-react'
import Navbar from '@/components/Navbar'
import Footer from '@/components/Footer'
import EventJourney from '@/components/ticketing/EventJourney'
import { Eyebrow, Fact, PrototypeBanner, Rule, SectionHeading } from '@/components/ticketing/ui'
import {
  AMOUNTS_ARE_INDICATIVE,
  findEvent,
} from '@/lib/ticketing/catalogue'
import {
  LIMITS,
  ORDER_HOLD_MINUTES,
  TICKETING_ENABLED,
  TRANSFER_HOLD_HOURS,
} from '@/lib/ticketing/config'
import { BANK_ACCOUNT, TRANSFER_VERIFICATION_NOTE } from '@/lib/ticketing/payment'
import { paymentProvider, ticketingStore } from '@/lib/ticketing/server'
import type { EventView } from '@/lib/ticketing/client'

// The event ticketing page.
//
// Dynamic, not statically prerendered: it reads remaining availability from the
// store, and a statically built page would bake in both the availability and
// the environment gate at build time. The booking prototype learned that one
// the hard way — a gate read at build time is not a gate.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Not in the sitemap and not indexed: ticket sales are not approved for
// publication, and the page does not exist on production at all.
export const metadata: Metadata = {
  title: 'Opening Event Tickets',
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
}

export default async function EventPage({ params }: { params: Promise<{ slug: string }> }) {
  // On production the whole feature is absent. 404 rather than a disabled page:
  // NJS has not approved publishing prices, categories or a sales date, and a
  // visible "coming soon" page is a publication.
  if (!TICKETING_ENABLED) notFound()

  const { slug } = await params
  const found = findEvent(slug)
  if (!found.ok) notFound()
  const event = found.value

  // Remaining availability, per category, from the store's own allocation.
  const store = ticketingStore()
  const availability = new Map<string, number | null>()
  for (const category of event.categories) {
    if (category.capacity === null) {
      availability.set(category.id, null)
      continue
    }
    const allocated = await store.allocatedUnits({
      eventId: event.id,
      categoryId: category.id,
    })
    availability.set(category.id, Math.max(0, category.capacity - allocated))
  }

  const view: EventView = {
    slug: event.slug,
    name: event.name,
    tagline: event.tagline,
    description: event.description,
    dateDisplay: event.dateDisplay,
    timeDisplay: event.timeDisplay,
    venueName: event.venueName,
    venueLines: event.venueLines,
    salesStatus: event.salesStatus,
    amountsIndicative: AMOUNTS_ARE_INDICATIVE,
    canOrder: event.salesStatus === 'on-sale',
    paymentProviderLabel: paymentProvider().label,
    holdMinutes: ORDER_HOLD_MINUTES,
    transferHoldHours: TRANSFER_HOLD_HOURS,
    bankAccount: BANK_ACCOUNT,
    transferNote: TRANSFER_VERIFICATION_NOTE,
    categories: event.categories
      .slice()
      .sort((a, b) => a.rank - b.rank)
      .map((category) => ({
        id: category.id,
        name: category.name,
        summary: category.summary,
        admits: category.admits,
        priceMinor: category.price === null ? null : category.price.minor,
        currency: category.price?.currency ?? 'NGN',
        available: availability.get(category.id) ?? null,
        maxPerOrder: LIMITS.maxPerCategory,
        benefits: category.benefits,
      })),
  }

  return (
    <>
      <Navbar />
      <PrototypeBanner provider={paymentProvider().label} />

      <main className="bg-navy">
        {/* ── Event header ──────────────────────────────────────────────── */}
        <section className="px-6 pt-20 pb-14 sm:px-8">
          <div className="mx-auto max-w-5xl text-center">
            <Eyebrow>Phase One Opening</Eyebrow>
            <h1
              className="mt-5 font-[family-name:var(--font-cormorant)] leading-[1.05] text-white"
              style={{ fontSize: 'clamp(38px, 6vw, 68px)' }}
            >
              {event.name.replace('NJS Royale ', 'NJS Royale ')}
            </h1>
            <p className="mx-auto mt-6 max-w-2xl text-white/55 text-[16px] leading-relaxed font-[family-name:var(--font-inter)]">
              {event.description}
            </p>

            <div className="mt-12">
              <Rule />
              <div className="grid gap-8 py-9 sm:grid-cols-3">
                <div className="flex items-start justify-center gap-3 text-left">
                  <Calendar aria-hidden="true" className="mt-1 h-4 w-4 flex-shrink-0 text-gold" />
                  <Fact label="Date">{event.dateDisplay}</Fact>
                </div>
                <div className="flex items-start justify-center gap-3 text-left">
                  <Clock aria-hidden="true" className="mt-1 h-4 w-4 flex-shrink-0 text-gold" />
                  <Fact label="Hours">{event.timeDisplay}</Fact>
                </div>
                <div className="flex items-start justify-center gap-3 text-left">
                  <MapPin aria-hidden="true" className="mt-1 h-4 w-4 flex-shrink-0 text-gold" />
                  <Fact label="Venue">
                    {event.venueName}
                    <span className="mt-1 block text-white/50 text-[13px]">
                      {event.venueLines.join(', ')}
                    </span>
                  </Fact>
                </div>
              </div>
              <Rule />
            </div>
          </div>
        </section>

        {/* ── Selection and checkout ────────────────────────────────────── */}
        <section className="px-6 pb-24 sm:px-8">
          <div className="mx-auto max-w-5xl">
            <SectionHeading eyebrow="Reserve Your Place" title="Choose Your" accent="Tickets">
              <p className="mx-auto max-w-xl">
                Guest rooms and accommodation open with Phase Two on July 23, 2027. These tickets
                admit you to the opening itself.
              </p>
            </SectionHeading>

            <div className="mt-14">
              <EventJourney event={view} />
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </>
  )
}
