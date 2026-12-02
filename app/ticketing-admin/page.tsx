import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import AdminDashboard from '@/components/ticketing/AdminDashboard'
import { TICKETING_ENABLED } from '@/lib/ticketing/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Ticketing Dashboard',
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
}

export default function TicketingAdminPage() {
  if (!TICKETING_ENABLED) notFound()
  return <AdminDashboard />
}
