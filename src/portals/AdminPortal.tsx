import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Activity, ArrowLeft, BarChart3, Bot, Building2, CalendarDays, ClipboardList, FileText, Flag, LayoutGrid, LifeBuoy, LogOut, Menu, Megaphone, Search, Server, Settings2, ShieldCheck, ShoppingBag, Users, UsersRound, Wallet, X, type LucideIcon } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { signOutThisTab } from '../lib/session'
import { Lockup } from '../brand/Logo'
import { PortalBoundary } from '../components/PortalBoundary'
import { Empty, ErrorState, Spinner, ThemeButton } from '../ui'
import { MeContext, rpc, useMe, type Json, type Me } from '../pages/command/kit'
import { SessionGate } from '../pages/command/SessionGate'
import '../pages/command/command.css'

type Item = [to: string, label: string, perm: string]
interface Dept { to: string; label: string; Icon: LucideIcon; perm: string; tools?: Item[]; also?: string[] }

/** The 18 departments. `tools` are the detailed screens inside one; the ones marked super, dispute and moderate still answer to those roles only. Every page and action is checked again on the server. */
export const DEPARTMENTS: Dept[] = [
  { to: '/admin', label: 'Executive overview', Icon: LayoutGrid, perm: 'overview.view' },
  { to: '/admin/people', label: 'Users & identity', Icon: Users, perm: 'users.view', tools: [['/admin/verification', 'Verification', 'partners.manage']] },
  { to: '/admin/analytics', label: 'Analytics', Icon: BarChart3, perm: 'analytics.view' },
  { to: '/admin/money', label: 'Financial operations', Icon: Wallet, perm: 'finance.view', also: ['costs.view'], tools: [['/admin/finance', 'Payouts & refunds', 'finance.view'], ['/admin/community-plans', 'Community plans', 'partners.manage']] },
  { to: '/admin/providers', label: 'Infrastructure & providers', Icon: Server, perm: 'infra.view', also: ['costs.view'] },
  { to: '/admin/ai', label: 'AI & automation', Icon: Bot, perm: 'ai.view', tools: [['/admin/intelligence', 'Limits & switches', 'ai.view']] },
  { to: '/admin/events', label: 'Events & ticketing', Icon: CalendarDays, perm: 'events.view', tools: [['/admin/trust', 'Tickets & trust', 'events.view']] },
  { to: '/admin/content', label: 'Content & community', Icon: Flag, perm: 'content.view', tools: [['/admin/moderation', 'Moderation', 'moderate'], ['/admin/discover', 'Discover', 'super'], ['/admin/music', 'Music', 'super'], ['/admin/sounds', 'Sounds', 'super'], ['/admin/recaps', 'Recaps', 'super']] },
  { to: '/admin/partners', label: 'Artists & organisations', Icon: Building2, perm: 'partners.view', tools: [['/admin/bookings', 'Artist bookings', 'super'], ['/admin/resolution', 'Resolution Centre', 'dispute']] },
  { to: '/admin/market', label: 'Marketplace & commerce', Icon: ShoppingBag, perm: 'partners.view', tools: [['/admin/sponsorship', 'Sponsored posts', 'partners.manage'], ['/admin/promos', 'Promotions', 'super']] },
  { to: '/admin/comms', label: 'Communication', Icon: Megaphone, perm: 'comms.view', tools: [['/admin/brand', 'Brand & Experience', 'super']] },
  { to: '/admin/support', label: 'Support & trust', Icon: LifeBuoy, perm: 'support.view' },
  { to: '/admin/security', label: 'Security & access', Icon: ShieldCheck, perm: 'security.view', also: ['approvals.decide'] },
  { to: '/admin/config', label: 'Configuration & features', Icon: Settings2, perm: 'config.view', tools: [['/admin/control', 'Control centre', 'super']] },
  { to: '/admin/engineering', label: 'Engineering & health', Icon: Activity, perm: 'engineering.view', tools: [['/admin/performance', 'Performance', 'engineering.view']] },
  { to: '/admin/workforce', label: 'Workforce', Icon: UsersRound, perm: 'workforce.view' },
  { to: '/admin/reports', label: 'Reports', Icon: FileText, perm: 'reports.view' },
  { to: '/admin/audit', label: 'Audit & compliance', Icon: ClipboardList, perm: 'audit.view', tools: [['/admin/privacy', 'Privacy & retention', 'compliance.manage']] },
]
/** Before update 131 there are only two kinds of staff, and only the screens that existed then. */
const LEGACY: Item[] = [['/admin', 'Moderation', ''], ['/admin/control', 'Control centre', 'admin'], ['/admin/resolution', 'Resolution Centre', 'admin'], ['/admin/bookings', 'Artist bookings', 'admin'], ['/admin/trust', 'Tickets & trust', 'admin'], ['/admin/verification', 'Verified', 'admin'], ['/admin/privacy', 'Privacy & retention', 'admin'],
  ['/admin/finance', 'Finance', 'admin'], ['/admin/sponsorship', 'Sponsored posts', 'admin'], ['/admin/promos', 'Promotions', 'admin'], ['/admin/community-plans', 'Community plans', 'admin'], ['/admin/brand', 'Brand & Experience', 'admin'], ['/admin/discover', 'Discover', 'admin'], ['/admin/music', 'Music', 'admin'], ['/admin/sounds', 'Sounds', 'admin'], ['/admin/recaps', 'Recaps', 'admin'], ['/admin/performance', 'Performance', 'admin'], ['/admin/intelligence', 'Intelligence', 'admin']]

async function loadMe(): Promise<Me> {
  const { data, error } = await supabase.rpc('admin_me')
  if (!error && data && Array.isArray((data as Me).roles)) return data as Me
  if (error && !/admin_me|schema cache|does not exist|PGRST202/i.test(`${error.code} ${error.message}`)) throw new Error(error.message)
  const [s, a] = await Promise.all([supabase.rpc('is_staff'), supabase.rpc('is_admin')])
  if (s.error) throw s.error
  return { legacy: true, roles: s.data ? [{ key: a.data ? 'super_admin' : 'trust_safety', name: a.data ? 'Administrator' : 'Moderator' }] : [], permissions: a.data ? ['admin'] : [], session_ok: true, mfa_required: false, reauth_hours: 0, aal: 'aal1', emergency_until: null }
}

/** /admin — VYBE Administration. Only for people who hold an administrator role. */
export function AdminPortal() {
  const q = useAsync(loadMe, [])
  useEffect(() => { document.title = 'VYBE Administration' }, [])
  if (!q.data) return q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <Spinner />
  if (!q.data.roles.length) return <main className="portal-main"><Empty title="Not available">The admin portal is for VYBE staff.</Empty></main>
  return <MeContext.Provider value={{ me: q.data, reload: q.reload }}>{q.data.session_ok ? <Shell /> : <SessionGate />}</MeContext.Provider>
}

const inside = (path: string, to: string) => path === to || path.startsWith(`${to}/`)
function Shell() {
  const { me, can, reload } = useMe()
  const loc = useLocation(), go = useNavigate()
  const [open, setOpen] = useState(false), [find, setFind] = useState(false)
  const menu = useRef<HTMLButtonElement>(null)
  const path = loc.pathname.replace(/\/$/, '')
  const depts: Dept[] = me.legacy ? LEGACY.filter(i => !i[2] || can(i[2])).map(([to, label]) => ({ to, label, Icon: ClipboardList, perm: '' }))
    : DEPARTMENTS.filter(d => can(d.perm) || d.also?.some(can) || d.tools?.some(t => can(t[2])))
  const here = depts.find(d => (d.to === '/admin' ? path === '/admin' : inside(path, d.to)) || d.tools?.some(t => inside(path, t[0])))
  const tools = here?.tools?.filter(t => can(t[2])) ?? []
  useEffect(() => { setOpen(false); window.scrollTo(0, 0) }, [loc.pathname])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !me.legacy) { e.preventDefault(); setFind(true) }
      if (e.key === 'Escape' && open) { setOpen(false); menu.current?.focus() }
    }
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key)
  }, [open, me.legacy])
  const first = here || path !== '/admin' ? null : depts[0]
  if (first && !me.legacy) return <Navigate to={can(first.perm) || first.also?.some(can) ? first.to : first.tools!.find(t => can(t[2]))![0]} replace />
  return (
    <div className="portal portal-admin cc">
      <a href="#main" className="skip">Skip to content</a>
      <header className="cc-top">
        <button ref={menu} type="button" className="cc-menu" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="cc-side" onClick={() => setOpen(o => !o)}>{open ? <X size={20} /> : <Menu size={20} />}</button>
        <Link to="/admin" className="cc-brand" aria-label="VYBE Administration"><Lockup height={14} tone="light" tagline={false} /><span>Administration</span></Link>
        {!me.legacy && <button type="button" className="cc-find" aria-label="Search everything" onClick={() => setFind(true)}><Search size={16} aria-hidden /> <span>Search people, events, orders, settings</span><kbd>Ctrl K</kbd></button>}
        <div className="cc-top-r">
          <span className="cc-role" title={me.roles.map(r => r.name).join(', ')}>{me.roles[0].name}{me.roles.length > 1 && ` +${me.roles.length - 1}`}</span>
          <ThemeButton className="cc-ib" />
          <Link to="/app" className="cc-ib" aria-label="Back to VYBE" title="Back to VYBE"><ArrowLeft size={18} /></Link>
          <button type="button" className="cc-ib" aria-label="Sign out" title="Sign out" onClick={() => void signOutThisTab().then(ok => ok && go('/', { replace: true }))}><LogOut size={18} /></button>
        </div>
      </header>
      <nav id="cc-side" className={`cc-side${open ? ' open' : ''}`} aria-label="Departments">
        <ul>{depts.map(d => <li key={d.to}><NavLink end={d.to === '/admin'} to={can(d.perm) || d.also?.some(can) || me.legacy ? d.to : d.tools!.find(t => can(t[2]))![0]} className={d === here ? 'on' : ''} aria-current={d === here ? 'page' : undefined}><d.Icon size={17} aria-hidden />{d.label}</NavLink></li>)}</ul>
      </nav>
      {open && <div className="cc-shade" onClick={() => setOpen(false)} />}
      <main id="main" className="cc-main" tabIndex={-1}>
        {me.legacy && can('admin') && <p className="notice cc-legacy">The full administration needs database updates 131 to 134. Until they are applied you see the earlier screens.</p>}
        {me.emergency_until && <p className="notice err">Emergency access is on until {new Date(me.emergency_until).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}. Everything you do is recorded. <button type="button" className="cc-link" onClick={() => void rpc('admin_emergency_end').then(reload)}>End it now</button></p>}
        {here && tools.length > 0 && <nav className="cc-sub" aria-label={here.label}>{(can(here.perm) || here.also?.some(can)) && <NavLink end={path !== here.to && !inside(path, here.to)} to={here.to}>Overview</NavLink>}{tools.map(([to, label]) => <NavLink key={to} to={to}>{label}</NavLink>)}</nav>}
        <PortalBoundary key={loc.pathname} area="This page" compact><Outlet /></PortalBoundary>
      </main>
      {find && <Finder close={() => setFind(false)} />}
    </div>
  )
}

/** Search across every kind of record the person may see. */
function Finder({ close }: { close: () => void }) {
  const [q, setQ] = useState(''), [rows, setRows] = useState<Json[] | null>(null), [at, setAt] = useState(0), [err, setErr] = useState('')
  const go = useNavigate(), seq = useRef(0), box = useRef<HTMLInputElement>(null)
  const { can } = useMe()
  useEffect(() => { const was = document.activeElement as HTMLElement | null; box.current?.focus(); return () => was?.focus() }, [])
  useEffect(() => {
    const id = ++seq.current, t = q.trim()
    const pages = t.length < 2 ? [] : DEPARTMENTS.flatMap(d => [[d.to, d.label, d.perm] as Item, ...(d.tools ?? [])]).filter(i => can(i[2]) && i[1].toLowerCase().includes(t.toLowerCase())).map(i => ({ group: 'Pages', title: i[1], to: i[0] }))
    if (t.length < 2) { setRows(null); return }
    const h = setTimeout(() => rpc<Json[]>('admin_search', { p_q: t }).then(r => { if (id === seq.current) { setRows([...pages, ...r]); setAt(0); setErr('') } }, e => { if (id === seq.current) { setRows(pages); setErr((e as Error).message) } }), 250)
    return () => clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
  const open = useCallback((r?: Json) => { if (r) { close(); go(r.to) } }, [close, go])
  return <div className="cc-finder" onMouseDown={e => e.target === e.currentTarget && close()}><div role="dialog" aria-modal="true" aria-label="Search">
    <input ref={box} value={q} onChange={e => setQ(e.target.value)} placeholder="Name, @username, event, ticket or order reference, setting" aria-label="Search everything" role="combobox" aria-expanded={Boolean(rows?.length)} aria-controls="cc-found" aria-activedescendant={rows?.length ? `cc-f-${at}` : undefined}
      onKeyDown={e => { const n = rows?.length ?? 0; if (e.key === 'Escape') close(); else if (e.key === 'Enter') open(rows?.[at]); else if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setAt(a => (a + (e.key === 'ArrowDown' ? 1 : -1) + n) % n) } else if (e.key === 'Tab') e.preventDefault() }} />
    {err && <p className="error">{err}</p>}
    <ul id="cc-found" role="listbox" aria-label="Results">{rows?.map((r, i) => <li key={i} id={`cc-f-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => open(r)}><small>{r.group}</small><b>{r.title}</b>{r.sub && <span>{r.sub}</span>}</li>)}</ul>
    {rows && !rows.length && <p className="cc-none">Nothing found for “{q.trim()}”.</p>}
  </div></div>
}

/** A page for people with a permission (before update 131: administrators). */
export function AdminOnly({ children, need }: { children: React.ReactNode; need?: string | string[] }) {
  const { me, can } = useMe()
  const ok = me.legacy ? can('admin') && !need : need ? [need].flat().some(can) : me.permissions.length > 0
  if (!ok) return <Navigate to="/admin" replace />
  return <>{children}</>
}
export function AdminHome({ overview, moderation }: { overview: React.ReactNode; moderation: React.ReactNode }) { return <>{useMe().me.legacy ? moderation : overview}</> }
