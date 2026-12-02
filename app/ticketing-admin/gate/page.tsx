import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import GateConsole from '@/components/ticketing/GateConsole'
import { TICKETING_ENABLED } from '@/lib/ticketing/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Entrance Console',
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
}

export default function GatePage() {
  if (!TICKETING_ENABLED) notFound()
  return <GateConsole />
}
