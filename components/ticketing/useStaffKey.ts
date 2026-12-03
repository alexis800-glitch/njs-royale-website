'use client'

import { useCallback, useEffect, useState } from 'react'

// The staff key the admin and gate consoles send with every request.
//
// Held in sessionStorage, not localStorage: it should not survive the browser
// being closed, and a gate device left on a table overnight should not still be
// signed in the next morning.
//
// This is a shared secret and it is not good enough for a real event — it
// cannot name the person who scanned a ticket, cannot be revoked for one member
// of staff, and cannot be rotated without telling everybody at once. See the
// note at the top of lib/ticketing/roles.ts. It is adequate for a protected
// preview being shown to NJS, which is what it is for.

const STORAGE_KEY = 'njs-ticketing-staff-key'

export function useStaffKey() {
  const [key, setKey] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    try {
      setKey(window.sessionStorage.getItem(STORAGE_KEY))
    } catch {
      // Private browsing, or storage blocked. The console still works; the key
      // simply has to be entered again on each page.
    }
    setReady(true)
  }, [])

  const store = useCallback((value: string) => {
    const trimmed = value.trim()
    setKey(trimmed)
    try {
      window.sessionStorage.setItem(STORAGE_KEY, trimmed)
    } catch {
      /* Nothing to do; see above. */
    }
  }, [])

  const clear = useCallback(() => {
    setKey(null)
    try {
      window.sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      /* Nothing to do. */
    }
  }, [])

  return { key, ready, store, clear }
}

/** Headers for a staff request. Never puts the key in a URL, where it would be logged. */
export function staffHeaders(key: string, extra?: Record<string, string>): HeadersInit {
  return { 'x-njs-staff-key': key, ...(extra ?? {}) }
}
