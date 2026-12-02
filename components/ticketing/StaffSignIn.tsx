'use client'

import { useState } from 'react'
import { AlertCircle, KeyRound } from 'lucide-react'
import { inputBase, labelBase } from '@/components/registration/fields'
import { Eyebrow, GoldButton, Ornament, Panel } from './ui'

export default function StaffSignIn({
  title,
  onSubmit,
  error,
}: {
  title: string
  onSubmit: (key: string) => void
  error?: string | null
}) {
  const [value, setValue] = useState('')

  return (
    <main className="flex min-h-screen items-center justify-center bg-navyDark px-6 py-16">
      <div className="w-full max-w-sm">
        <Panel className="p-8">
          <div className="text-center">
            <Eyebrow>NJS Ticketing</Eyebrow>
            <h1 className="mt-4 font-[family-name:var(--font-cormorant)] text-[30px] leading-tight text-white">
              {title}
            </h1>
            <Ornament />
          </div>

          <form
            className="mt-6"
            onSubmit={(e) => {
              e.preventDefault()
              if (value.trim()) onSubmit(value)
            }}
          >
            <label htmlFor="staff-key" className={labelBase}>
              Staff key
            </label>
            <input
              id="staff-key"
              /* type=password so it is not shoulder-read at a gate and not
                 captured by a browser's form history. */
              type="password"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className={`${inputBase} border-white/20`}
            />
            {error ? (
              <p
                role="alert"
                aria-label="Sign-in problem"
                className="mt-3 flex items-start gap-2 text-[#ffb4a8] text-[13px] leading-snug font-[family-name:var(--font-inter)]"
              >
                <AlertCircle aria-hidden="true" className="mt-px h-4 w-4 flex-shrink-0" />
                {error}
              </p>
            ) : null}

            <GoldButton type="submit" className="mt-6 w-full" disabled={!value.trim()}>
              <KeyRound aria-hidden="true" className="h-4 w-4" />
              Sign in
            </GoldButton>
          </form>

          <p className="mt-7 border-t border-gold/15 pt-5 text-white/35 text-[11px] leading-relaxed font-[family-name:var(--font-inter)]">
            Your role is determined by the key you use. A shared key cannot identify who you are,
            so it is adequate for this preview and not for a live event.
          </p>
        </Panel>
      </div>
    </main>
  )
}
