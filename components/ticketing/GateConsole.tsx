'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, LogOut, ScanLine, Search, XCircle } from 'lucide-react'
import { inputBase, labelBase } from '@/components/registration/fields'
import { staffHeaders, useStaffKey } from './useStaffKey'
import StaffSignIn from './StaffSignIn'
import { Eyebrow, GhostButton, GoldButton, Panel, PrototypeBanner, Rule } from './ui'

// The entrance console.
//
// =========================================================================
// WHY CHECK AND ADMIT ARE TWO BUTTONS
// =========================================================================
//
// Because of the Table for 6. An operator meeting four of a party of six needs
// to see "6 admissions, 0 used" and then admit four, leaving two. If looking up
// a ticket consumed an admission, an accidental double-tap would turn guests
// away at the door — which is the one failure mode that cannot be fixed later
// with an apology.
//
// So Check is read-only and repeatable, and Admit is the deliberate act. For a
// single-admission ticket the console offers Admit directly, because there is
// no quantity to choose.
//
// Camera scanning uses the browser's own BarcodeDetector where it exists, and
// falls back to typing the code. No scanning library is shipped: a gate device
// on a resort's guest wifi should download as little as possible, and the
// manual path has to work regardless because cameras fail in the dark.

interface CheckResult {
  ok: true
  action: 'check' | 'admit'
  serial: string
  category: string
  admits: number
  admitted: number
  remaining: number
  status?: string
  headline?: string
}

interface Failure {
  ok: false
  code?: string
  message: string
}

type Outcome = CheckResult | Failure | null

export default function GateConsole() {
  const { key, ready, store, clear } = useStaffKey()
  const [payload, setPayload] = useState('')
  const [gateId, setGateId] = useState('gate-1')
  const [outcome, setOutcome] = useState<Outcome>(null)
  const [busy, setBusy] = useState(false)
  const [admitCount, setAdmitCount] = useState(1)
  const [signInError, setSignInError] = useState<string | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [checking, setChecking] = useState(true)
  const inputRef = useRef<HTMLInputElement>(null)

  const send = useCallback(
    async (action: 'check' | 'admit', count = 1) => {
      if (!key || !payload.trim() || busy) return
      setBusy(true)
      try {
        const response = await fetch('/api/ticketing/gate', {
          method: 'POST',
          headers: staffHeaders(key, { 'content-type': 'application/json' }),
          body: JSON.stringify({ action, payload: payload.trim(), gateId, count }),
        })
        const body = await response.json()
        if (response.status === 401) {
          setSignInError('That key was not accepted.')
          clear()
          return
        }
        if (!response.ok || !body.ok) {
          setOutcome({ ok: false, code: body.code, message: body.message ?? 'That scan failed.' })
        } else {
          setOutcome(body as CheckResult)
          if (action === 'check') setAdmitCount(Math.min(body.remaining, 1) || 1)
          if (action === 'admit') setPayload('')
        }
      } catch {
        setOutcome({ ok: false, message: 'No connection. The ticket could not be checked.' })
      } finally {
        setBusy(false)
      }
    },
    [busy, clear, gateId, key, payload],
  )

  // Confirm the key BEFORE showing the console.
  //
  // Without this, a mistyped key showed a working-looking console and failed
  // only on the first scan — with a guest standing at the gate. Staff need to
  // learn they are not signed in while they still have time to do something
  // about it.
  useEffect(() => {
    if (!key) {
      setChecking(false)
      return
    }
    let cancelled = false
    setChecking(true)
    fetch('/api/ticketing/session', { headers: staffHeaders(key), cache: 'no-store' })
      .then(async (response) => {
        if (cancelled) return
        if (!response.ok) {
          setSignInError('That key was not accepted.')
          setRole(null)
          clear()
          return
        }
        const body = await response.json()
        setRole(body.role ?? null)
        setSignInError(null)
      })
      .catch(() => {
        if (!cancelled) setSignInError('We could not reach the server to check that key.')
      })
      .finally(() => {
        if (!cancelled) setChecking(false)
      })
    return () => {
      cancelled = true
    }
  }, [key, clear])

  // Camera scanning, where the browser provides a detector. Progressive
  // enhancement: absent support, the typed field is the whole interface.
  const videoRef = useRef<HTMLVideoElement>(null)
  const [scanning, setScanning] = useState(false)
  const [cameraSupported, setCameraSupported] = useState(false)

  useEffect(() => {
    setCameraSupported(
      typeof window !== 'undefined' &&
        'BarcodeDetector' in window &&
        !!navigator.mediaDevices?.getUserMedia,
    )
  }, [])

  useEffect(() => {
    if (!scanning || !cameraSupported) return
    let stream: MediaStream | null = null
    let timer: number | null = null
    let stopped = false

    async function run() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        })
        if (stopped) return
        const video = videoRef.current
        if (!video) return
        video.srcObject = stream
        await video.play()

        const Detector = (window as unknown as { BarcodeDetector: new (o: unknown) => { detect(s: unknown): Promise<{ rawValue: string }[]> } }).BarcodeDetector
        const detector = new Detector({ formats: ['qr_code'] })

        const tick = async () => {
          if (stopped || !videoRef.current) return
          try {
            const codes = await detector.detect(videoRef.current)
            if (codes.length > 0 && codes[0]!.rawValue) {
              setPayload(codes[0]!.rawValue)
              setScanning(false)
              return
            }
          } catch {
            /* A frame that could not be read is not an error worth showing. */
          }
          timer = window.setTimeout(tick, 250)
        }
        void tick()
      } catch {
        setScanning(false)
        setOutcome({ ok: false, message: 'The camera could not be opened. Type the code instead.' })
      }
    }
    void run()

    return () => {
      stopped = true
      if (timer) window.clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [scanning, cameraSupported])

  if (!ready || checking) return null
  if (!key || !role) {
    return <StaffSignIn title="Entrance Console" onSubmit={store} error={signInError} />
  }

  const checked = outcome && outcome.ok ? outcome : null
  const isTable = checked ? checked.admits > 1 : false

  // A ticket with no admissions left is a REFUSAL, even though looking it up
  // succeeded. Rendering it as a neutral "6 of 6 admitted" panel with no Admit
  // button technically told the operator the truth, but at a gate, at night,
  // with a queue behind the guest, it reads as "fine". A used ticket has to
  // look like a stop.
  const spent = checked !== null && checked.action === 'check' && checked.remaining <= 0

  return (
    <>
      <PrototypeBanner provider="mock" note="No real guest is admitted." />
      <main className="min-h-screen bg-navy px-5 py-10">
        <div className="mx-auto max-w-xl">
          <header className="flex items-end justify-between gap-4">
            <div>
              <Eyebrow>Entrance</Eyebrow>
              <h1 className="mt-3 font-[family-name:var(--font-cormorant)] text-[34px] leading-none text-white">
                Ticket Check
              </h1>
            </div>
            <GhostButton onClick={clear} className="!min-h-[40px] !px-4">
              <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
              Sign out
            </GhostButton>
          </header>

          <div className="mt-7">
            <Rule />
          </div>

          <Panel className="mt-8 p-6">
            <label htmlFor="gate-id" className={labelBase}>
              This gate
            </label>
            <input
              id="gate-id"
              value={gateId}
              onChange={(e) => setGateId(e.target.value)}
              className={`${inputBase} border-white/20`}
            />

            <label htmlFor="payload" className={`${labelBase} mt-6 block`}>
              Ticket code
            </label>
            <input
              id="payload"
              ref={inputRef}
              value={payload}
              onChange={(e) => {
                setPayload(e.target.value)
                setOutcome(null)
              }}
              placeholder="NJS1:T-XXXXXXXX:..."
              autoComplete="off"
              spellCheck={false}
              className={`${inputBase} border-white/20 font-mono !text-[14px]`}
            />

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <GhostButton onClick={() => void send('check')} className="w-full">
                <Search aria-hidden="true" className="h-4 w-4" />
                Check only
              </GhostButton>
              {cameraSupported ? (
                <GhostButton onClick={() => setScanning((s) => !s)} className="w-full">
                  <ScanLine aria-hidden="true" className="h-4 w-4" />
                  {scanning ? 'Stop camera' : 'Scan with camera'}
                </GhostButton>
              ) : (
                <p className="flex items-center text-white/35 text-[11px] leading-snug font-[family-name:var(--font-inter)]">
                  This browser has no QR scanner. Type or paste the code.
                </p>
              )}
            </div>

            {scanning ? (
              <div className="mt-5 overflow-hidden border border-gold/30">
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video ref={videoRef} muted playsInline className="block w-full" />
              </div>
            ) : null}
          </Panel>

          {/* ── Outcome ──────────────────────────────────────────────────── */}
          {outcome ? (
            outcome.ok && !spent ? (
              <Panel
                className={`mt-6 p-7 ${
                  outcome.action === 'admit' ? 'border-[#6FBF8B]/60 bg-[#06160E]' : 'border-gold/50'
                }`}
              >
                <div className="flex items-start gap-3">
                  <CheckCircle2
                    aria-hidden="true"
                    className={`mt-0.5 h-6 w-6 flex-shrink-0 ${
                      outcome.action === 'admit' ? 'text-[#9FD9B4]' : 'text-gold'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-[family-name:var(--font-cormorant)] text-[28px] leading-none text-white">
                      {outcome.category}
                    </p>
                    <p className="mt-2 font-mono text-[12px] text-white/50">{outcome.serial}</p>
                    <p
                      role="status"
                      aria-label="Ticket outcome"
                      className="mt-4 text-white text-[15px] leading-snug font-[family-name:var(--font-inter)]"
                    >
                      {outcome.action === 'admit'
                        ? outcome.headline
                        : outcome.admits === 1
                          ? 'Valid — admit one guest'
                          : `${outcome.admitted} of ${outcome.admits} admitted, ${outcome.remaining} still to come`}
                    </p>
                  </div>
                </div>

                {outcome.remaining > 0 ? (
                  <div className="mt-6 border-t border-white/10 pt-6">
                    {isTable ? (
                      <>
                        <label htmlFor="admit-count" className={labelBase}>
                          How many are arriving now?
                        </label>
                        <input
                          id="admit-count"
                          type="number"
                          min={1}
                          max={outcome.remaining}
                          value={admitCount}
                          onChange={(e) => setAdmitCount(Number(e.target.value))}
                          className={`${inputBase} border-white/20 max-w-[140px]`}
                        />
                      </>
                    ) : null}
                    <GoldButton
                      onClick={() => void send('admit', isTable ? admitCount : 1)}
                      disabled={busy}
                      className="mt-5 w-full"
                    >
                      {isTable ? `Admit ${admitCount}` : 'Admit guest'}
                    </GoldButton>
                  </div>
                ) : null}
              </Panel>
            ) : (
              <Panel className="mt-6 border-[#ffb4a8]/60 bg-[#1A0A08] p-7">
                <div className="flex items-start gap-3">
                  <XCircle aria-hidden="true" className="mt-0.5 h-6 w-6 flex-shrink-0 text-[#ffb4a8]" />
                  <div className="min-w-0 flex-1">
                    <p
                      role="alert"
                      aria-label="Ticket refused"
                      className="font-[family-name:var(--font-cormorant)] text-[26px] leading-tight text-[#ffb4a8]"
                    >
                      Do not admit
                    </p>
                    <p className="mt-3 text-white/80 text-[15px] leading-snug font-[family-name:var(--font-inter)]">
                      {outcome.ok
                        ? outcome.admits === 1
                          ? 'That ticket has already been used.'
                          : `Every admission on that ticket has been used — all ${outcome.admits} guests are already in.`
                        : outcome.message}
                    </p>
                    {outcome.ok ? (
                      <p className="mt-4 border-t border-white/10 pt-4 font-mono text-[12px] text-white/45">
                        {outcome.serial} &middot; {outcome.category}
                      </p>
                    ) : null}
                  </div>
                </div>
              </Panel>
            )
          ) : null}

          <p className="mt-8 text-white/30 text-[11px] leading-relaxed font-[family-name:var(--font-inter)]">
            Single use is enforced by the server, so a copied code is refused at a second gate. With
            no connection a code's authenticity can still be verified, but single use cannot —
            every offline admission is flagged for reconciliation afterwards.
          </p>
        </div>
      </main>
    </>
  )
}
