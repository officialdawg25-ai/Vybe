import { useEffect } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { Empty, ErrorState, Spinner } from '../ui'
import { PortalShell } from './PortalShell'
import type { NavGroup } from '../components/GroupNav'

/** Admin pages by category. Moderators see Moderation only; every page is still re-checked on the server. */
const ADMIN_GROUPS: { label: string; items: [string, string][] }[] = [
  { label: 'Safety', items: [['/admin/control', 'Control centre'], ['/admin/resolution', 'Resolution Centre'], ['/admin/bookings', 'Artist bookings'], ['/admin/trust', 'Tickets & Trust'], ['/admin/verification', 'Verified'], ['/admin/privacy', 'Privacy & retention']] },
  { label: 'Money', items: [['/admin/finance', 'Finance'], ['/admin/sponsorship', 'Sponsored posts'], ['/admin/promos', 'Promotions'], ['/admin/community-plans', 'Community plans']] },
  { label: 'Content', items: [['/admin/brand', 'Brand & Experience'], ['/admin/discover', 'Discover'], ['/admin/music', 'Music'], ['/admin/sounds', 'Sounds'], ['/admin/recaps', 'Recaps']] },
  { label: 'Platform', items: [['/admin/performance', 'Performance'], ['/admin/intelligence', 'Intelligence']] },
]

/** Role flags for the signed-in user. UX only: every admin action is re-checked by RLS / RPCs. */
function useRoles() {
  return useAsync(async () => {
    const [s, a] = await Promise.all([supabase.rpc('is_staff'), supabase.rpc('is_admin')])
    if (s.error) throw s.error
    return { staff: Boolean(s.data), admin: Boolean(a.data) }
  }, [])
}

/** /admin — platform staff only (moderators and administrators). Not reachable from the user portal's navigation unless staff. */
export function AdminPortal() {
  const roles = useRoles()
  const loc = useLocation()
  useEffect(() => { document.title = 'Admin · VYBE' }, [])
  if (roles.loading) return <Spinner />
  if (roles.error) return <ErrorState message={roles.error} onRetry={roles.reload} />
  if (!roles.data?.staff) return <main className="portal-main"><Empty title="Not available">The admin portal is for VYBE staff.</Empty></main>
  const nav = [{ to: '/admin', label: 'Moderation', end: true }]
  const here = loc.pathname.replace(/\/$/, '')
  const groups: NavGroup[] = [
    { label: 'Moderation', items: [{ key: '/admin', label: 'Moderation', to: '/admin', active: here === '/admin' }] },
    ...(roles.data.admin ? ADMIN_GROUPS.map(g => ({ label: g.label, items: g.items.map(([to, label]) => ({ key: to, label, to, active: here === to || here.startsWith(to + '/') })) })) : []),
  ]
  return <PortalShell kind="admin" label="Admin" nav={nav} groups={groups} />
}

/** Administrator-only pages inside the portal. */
export function AdminOnly({ children }: { children: React.ReactNode }) {
  const roles = useRoles()
  if (roles.loading) return <Spinner />
  if (!roles.data?.admin) return <Navigate to="/admin" replace />
  return <>{children}</>
}
