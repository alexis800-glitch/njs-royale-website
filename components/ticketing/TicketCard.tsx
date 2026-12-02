import { encodeQr, qrToSvg } from '@/lib/ticketing/qr'
import type { Ticket } from '@/lib/ticketing/types'
import { StatusPill } from './ui'

// One ticket, with its QR code.
//
// The QR symbol is rendered on the SERVER, as inline SVG. Three reasons, and
// the first is the one that matters:
//
//   The payload is signed with a server-side key. Rendering in the browser
//   would mean either shipping the key (unthinkable) or shipping the payload
//   and trusting the client to draw it — and the payload is already here, so
//   there is nothing to gain.
//
//   It needs no JavaScript, so a ticket displays on a phone with a flaky
//   connection at a gate at night.
//
//   Inline SVG prints crisply at any size, which a raster image does not.
//
// Error correction is level Q, recovering about a quarter of the symbol: a
// ticket gets folded, put in a pocket and read off a cracked screen protector.

export default function TicketCard({
  ticket,
  eventName,
  dateDisplay,
  timeDisplay,
  guestName,
}: {
  ticket: Ticket
  eventName: string
  dateDisplay: string
  timeDisplay: string
  guestName: string
}) {
  const voided = ticket.status === 'void'
  const spent = ticket.admitted >= ticket.admits

  // The payload is held on the ticket, so the symbol is drawn from the stored
  // value rather than re-signed here. Re-signing on render would hide a signing
  // key rotation instead of surfacing it.
  const svg = qrToSvg(encodeQr(ticket.qrPayload, { level: 'Q' }), {
    quietZone: 4,
    dark: '#0A1628',
    light: '#FFFFFF',
    title: `Ticket ${ticket.serial}`,
  })

  return (
    <div
      className={`flex gap-5 border bg-white/[0.03] p-6 ${
        voided ? 'border-white/10 opacity-60' : 'border-gold/25'
      }`}
    >
      {/* The code sits on white, always. A QR symbol on a navy card with a
          navy quiet zone is a symbol that does not scan. */}
      <div className="flex-shrink-0">
        <div
          className="h-[132px] w-[132px] bg-white p-1.5"
          /* The SVG is produced by qrToSvg from a signed payload we generated;
             there is no user-supplied content in it. */
          dangerouslySetInnerHTML={{ __html: svg }}
        />
        <p className="mt-2.5 text-center font-mono text-[11px] tracking-wider text-white/55">
          {ticket.serial}
        </p>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <p className="font-[family-name:var(--font-cormorant)] text-[22px] leading-none text-white">
            {ticket.categoryName}
          </p>
          {voided ? (
            <StatusPill tone="grey">Void</StatusPill>
          ) : spent ? (
            <StatusPill tone="grey">Used</StatusPill>
          ) : (
            <StatusPill tone="gold">Valid</StatusPill>
          )}
        </div>

        <p className="mt-3 text-white/70 text-[13px] leading-snug font-[family-name:var(--font-inter)]">
          {eventName}
        </p>
        <p className="mt-1 text-white/45 text-[12px] leading-snug font-[family-name:var(--font-inter)]">
          {dateDisplay} &middot; {timeDisplay}
        </p>

        <div className="mt-4 border-t border-gold/15 pt-4">
          <p className="text-gold/70 text-[10px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
            Admits
          </p>
          <p className="mt-1 text-white text-[14px] font-[family-name:var(--font-inter)]">
            {ticket.admits === 1
              ? 'One guest'
              : `${ticket.admits} guests — ${ticket.admitted} admitted, ${ticket.admits - ticket.admitted} to come`}
          </p>
          <p className="mt-3 truncate text-white/40 text-[12px] font-[family-name:var(--font-inter)]">
            {guestName}
          </p>
        </div>
      </div>
    </div>
  )
}
