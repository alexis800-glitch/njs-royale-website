'use client'

import { useRef } from 'react'
import Image from 'next/image'
import { motion, useInView } from 'framer-motion'
import { PRIMARY_CONTACT_PHONE } from '@/lib/location'

// The location, telephone and email grid that used to close this section has
// moved to the footer, which now carries every contact detail in one place.
// Repeating them a few hundred pixels apart made the page look unfinished.

export default function BookCTA() {
  const ref = useRef(null)
  const isInView = useInView(ref, { once: true, margin: '0px 0px -60px 0px' })

  // pb is lighter than pt on purpose: with the contact grid gone this section
  // ends on a short italic line, and a full py-32 beneath it left a visible
  // gap before the footer's gold rule. The top rhythm is unchanged.
  return (
    <section id="enquire" className="bg-[#0A1628] px-8 pt-32 pb-24">
      <motion.div
        ref={ref}
        initial={{ opacity: 0, y: 36 }}
        animate={isInView ? { opacity: 1, y: 0 } : { opacity: 0, y: 36 }}
        transition={{ duration: 0.85, ease: 'easeOut' }}
        className="max-w-[760px] mx-auto text-center"
      >
        <p className="text-gold text-[10px] uppercase tracking-[4px] mb-5 font-[family-name:var(--font-inter)]">
          Plan Your Stay
        </p>

        <h2
          className="font-[family-name:var(--font-cormorant)] text-white leading-tight mb-6"
          style={{ fontSize: 'clamp(36px, 5vw, 60px)' }}
        >
          Begin Your
          <br />
          <em className="text-gold italic">NJS Royale Journey</em>
        </h2>

        <p
          className="text-white/40 leading-relaxed max-w-xl mx-auto font-[family-name:var(--font-inter)]"
          style={{ marginBottom: '3rem' }}
        >
          NJS Royale opens December 19, 2026. Come experience the resort before the rooms
          open, with Yahweh Heights, Voyage and Royale Horizon, the resort lounges, live
          entertainment and the private beach. Guest rooms and accommodation open with Phase
          Two on July 23, 2027. Our online enquiry service is coming soon; for now, we would
          be glad to help you plan your visit by phone or email.
        </p>

        {/* Beach Resort brand mark */}
        <div className="flex flex-col items-center gap-5 mb-12">
          <div className="bg-white p-3 shadow-md ring-1 ring-gold/10">
            <div className="relative w-[96px] h-[96px]">
              <Image
                src="/njs-logos/njs-royale-beach-resort-logo-gold.png"
                alt="NJS Royale Beach Resort"
                fill
                className="object-contain"
              />
            </div>
          </div>
          <p className="text-white/50 text-[10px] uppercase tracking-[2px] font-[family-name:var(--font-inter)]">
            Beach Resort
          </p>
          <div className="flex flex-col sm:flex-row gap-4 w-full max-w-md justify-center">
            <a
              href={PRIMARY_CONTACT_PHONE.href}
              className="w-full sm:w-auto sm:min-w-[210px] text-center bg-gold text-navy px-6 py-[14px] text-[12px] uppercase tracking-[0.08em] font-medium hover:bg-white transition-colors duration-300 font-[family-name:var(--font-inter)]"
            >
              Call to Enquire
            </a>
            <a
              href="#phase-one"
              className="w-full sm:w-auto sm:min-w-[190px] text-center border border-white/70 text-white px-6 py-[14px] text-[12px] uppercase tracking-[0.08em] font-medium hover:border-gold hover:text-gold transition-colors duration-300 font-[family-name:var(--font-inter)]"
            >
              About Phase One
            </a>
          </div>
        </div>

        <p className="text-white/30 text-[11px] text-center leading-relaxed font-[family-name:var(--font-inter)] italic">
          Online booking is not yet live. Accommodation opens with Phase Two on July 23, 2027;
          enquiries are warmly welcomed now.
        </p>
      </motion.div>
    </section>
  )
}
