'use client'

import { useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react'
import { Eyebrow, GhostButton, GoldButton, Ornament, Panel, Rule } from './ui'

// The mock checkout's three outcomes.
//
// Having all three in front of a reviewer is the point. A demonstration that
// only shows the happy path tells NJS nothing about what a guest sees when a
// card is declined, and "what happens when it fails" is the question worth
// asking of a payment flow.
//
// After an outcome is chosen, this page posts the mock's signed notification to
// the REAL webhook route, so the webhook's signature check, idempotency and
// settlement all run exactly as they would in production. It does not shortcut
// to the order page with a success flag.

type Outcome = 'succeeded' | 'failed' | 'abandoned'

export default function MockCheckout({
  providerRef,
  returnTo,
}: {
  providerRef: string
  returnTo: string
}) {
  const [busy, setBusy] = useState<Outcome | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function choose(outcome: Outcome) {
    if (busy) return
    setBusy(outcome)
    setError(null)
    try {
      const decided = await fetch('/api/ticketing/mock-decide', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerRef, outcome }),
      })
      const body = await decided.json()
      if (!decided.ok || !body.ok) {
        setError(body.message ?? 'That outcome could not be recorded.')
        setBusy(null)
        return
      }

      // Deliver the notification through the real webhook route, signature and
      // all. This is what makes the mock worth having.
      await fetch('/api/ticketing/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mock-signature': body.webhookSignature,
        },
        body: body.webhookBody,
      })

      // Then return the way a provider would: to the callback, which asks the
      // provider what happened rather than believing this page.
      const destination = returnTo
        ? `${returnTo}${returnTo.includes('?') ? '&' : '?'}reference=${encodeURIComponent(providerRef)}`
        : '/'
      window.location.href = destination
    } catch {
      setError('We could not reach the server. Please try again.')
      setBusy(null)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-navyDark px-6 py-16">
      <div className="w-full max-w-lg">
        <Panel className="p-9">
          <div className="text-center">
            <Eyebrow>Mock Payment Provider</Eyebrow>
            <h1 className="mt-4 font-[family-name:var(--font-cormorant)] text-[32px] leading-tight text-white">
              This is not a real checkout
            </h1>
            <Ornament />
            <p className="mt-2 text-white/55 text-[14px] leading-relaxed font-[family-name:var(--font-inter)]">
              No card is collected and no money moves. Choose the outcome you want to rehearse, and
              the rest of the system will behave exactly as it would for a real one.
            </p>
          </div>

          <div className="mt-8">
            <Rule />
            <p className="mt-6 text-center font-mono text-[12px] tracking-wide text-white/40">
              {providerRef}
            </p>
          </div>

          <div className="mt-8 grid gap-3">
            <GoldButton onClick={() => choose('succeeded')} disabled={busy !== null} className="w-full">
              {busy === 'succeeded' ? (
                <>
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  Settling
                </>
              ) : (
                <>
                  <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                  Payment succeeds
                </>
              )}
            </GoldButton>

            <GhostButton onClick={() => choose('failed')} className="w-full">
              {busy === 'failed' ? (
                <>
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  Working
                </>
              ) : (
                <>
                  <XCircle aria-hidden="true" className="h-4 w-4" />
                  Card is declined
                </>
              )}
            </GhostButton>

            <GhostButton onClick={() => choose('abandoned')} className="w-full">
              {busy === 'abandoned' ? (
                <>
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  Working
                </>
              ) : (
                'Guest abandons the payment'
              )}
            </GhostButton>
          </div>

          {error ? (
            <p
              role="alert"
              className="mt-6 flex items-start gap-2 text-[#ffb4a8] text-[13px] leading-snug font-[family-name:var(--font-inter)]"
            >
              <AlertCircle aria-hidden="true" className="mt-px h-4 w-4 flex-shrink-0" />
              {error}
            </p>
          ) : null}

          <p className="mt-8 border-t border-gold/15 pt-6 text-white/35 text-[11px] leading-relaxed font-[family-name:var(--font-inter)]">
            Whichever you choose, the outcome is delivered to the webhook as a signed notification
            and then confirmed by asking the provider — the same path a real payment takes. This
            page cannot make an order paid on its own.
          </p>
        </Panel>
      </div>
    </main>
  )
}
