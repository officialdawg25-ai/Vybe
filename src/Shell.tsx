import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import ConsentGate from './components/ConsentGate'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Bell, Download, ChevronDown, ChevronUp, Clapperboard, SquarePlay, Wallet, Sparkles, Briefcase, Ticket, CalendarDays, CalendarCheck, Compass, Home, LogOut, MessageCircle, Radio, Search, Settings, Shield, Building2, Users, UsersRound } from 'lucide-react'
import { useAuth } from './auth/AuthProvider'
import { usePush } from './lib/push'
import { currentPolicy } from './lib/dataMode'
import { PushPrompt } from './components/PushPrompt'
import { configProblem, configured, supabase } from './lib/supabase'
import { signOutThisTab } from './lib/session'
import { t } from './lib/i18n'
import { Lockup } from './brand/Logo'
import { playSound } from './lib/sounds'
import { Avatar, Popover, ThemeButton, toast } from './ui'
import { CallProvider } from './components/CallProvider'
import { DeviceLinkApprover } from './components/DeviceLink'
import { NativeUpdateBanner } from './components/NativeUpdateBanner'
import { PortalBoundary } from './components/PortalBoundary'
import { PublishBar } from './components/PublishBar'
import { useAnnouncePresence } from './lib/presence'
import { isNative } from './lib/native'
import { noteVisit, prefetchScreens, whenIdle } from './lib/velocity/prefetch'

/** Primary destinations: the same set in the header (desktop), sidebar and bottom bar (mobile). The header and bottom bar show
 * icons only (each still has its name for screen readers and as a tooltip); the desktop sidebar keeps the words. */
const NAV = [
  { to: '/app', end: true, icon: Home, label: t('nav.home') },
  { to: '/app/discover', icon: Compass, label: t('nav.discover') },
  { to: '/app/reels', icon: SquarePlay, label: t('nav.reels') },
  { to: '/app/recaps', icon: Clapperboard, label: t('nav.recaps') },
  { to: '/app/friends', icon: Users, label: t('nav.friends') },
  { to: '/app/plans', icon: CalendarDays, label: t('nav.plans') },
  { to: '/app/communities', icon: UsersRound, label: t('nav.communities') },
] as const

/** Routes whose pages compose their own columns (feed + side column) and so need the wide content area. */
export const isWideRoute = (path: string) => /^\/app\/?$/.test(path) || /^\/app\/discover\/?$/.test(path)

/** Unread notification count, kept current via Realtime (RLS limits events to the user's own rows). */
function useUnread(uid: string | null) {
  const [n, setN] = useState(0)
  const last = useRef<number | null>(null)
  useEffect(() => {
    if (!uid) return
    const count = async () => {
      const { count } = await supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null).neq('type', 'message')
      const next = count ?? 0
      // Chime only when something new arrives after the first load.
      if (last.current !== null && next > last.current) playSound('notify')
      last.current = next
      setN(next)
    }
    count()
    const ch = supabase.channel(`notif:${uid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${uid}` }, () => {
        count()
        // The open Notifications screen refreshes its list from this same channel (no second connection, no polling).
        window.dispatchEvent(new Event('vybe:notifications-live'))
      })
      .subscribe()
    const onFocus = () => count()
    window.addEventListener('vybe:notifications', onFocus)
    return () => { window.removeEventListener('vybe:notifications', onFocus); supabase.removeChannel(ch) }
  }, [uid])
  return n
}

/**
 * Unread chat messages (capped at 100). One cheap RPC; refreshed when the tab is focused, after reading a chat, and every
 * 25 s while visible. (Realtime on every message would not scale to a large audience, so the badge polls with jitter.)
 */
function useUnreadMessages(uid: string | null) {
  const [n, setN] = useState(0)
  const last = useRef<number | null>(null)
  useEffect(() => {
    if (!uid) return
    let live = true
    const count = async () => {
      if (document.visibilityState === 'hidden') return
      const { data, error } = await supabase.rpc('unread_messages')
      if (!live || error) return                                             // before the migration, or offline: show nothing
      const next = Number(data) || 0
      if (last.current !== null && next > last.current) playSound('message')
      last.current = next; setN(next)
    }
    void count()
    const t = window.setInterval(count, 25_000 + Math.floor(Math.random() * 5_000))
    window.addEventListener('focus', count); window.addEventListener('vybe:messages', count); document.addEventListener('visibilitychange', count)
    return () => { live = false; window.clearInterval(t); window.removeEventListener('focus', count); window.removeEventListener('vybe:messages', count); document.removeEventListener('visibilitychange', count) }
  }, [uid])
  return n
}

const cls = ({ isActive }: { isActive: boolean }) => `nav-link${isActive ? ' active' : ''}`

function HeaderSearch() {
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const submit = (e: FormEvent) => { e.preventDefault(); const v = q.trim(); if (v.length >= 2) { nav(`/app/search?q=${encodeURIComponent(v)}`); setQ('') } }
  return (
    <form className="hdr-search" role="search" aria-label="Site search" onSubmit={submit}>
      <Search size={18} aria-hidden />
      <input type="search" aria-label="Search VYBE" placeholder="Search VYBE" value={q} onChange={e => setQ(e.target.value)} />
    </form>
  )
}

function AccountMenu({ mine }: { mine: string }) {
  const { profile, uid } = useAuth()
  const nav = useNavigate()
  const staff = useStaff()
  const name = profile?.display_name || profile?.username || 'Account'
  const signOut = async () => { if (await signOutThisTab()) nav('/', { replace: true }) }
  return (
    <Popover label="Account menu" trigger={<Avatar path={profile?.avatar_path} uid={uid} name={name} size="sm" />}>
      <Link to={mine} role="menuitem" className="pop-item pop-who">
        <Avatar path={profile?.avatar_path} uid={uid} name={name} />
        <span className="grow"><span className="t-name clamp-1" style={{ display: 'block' }}>{name}</span><span className="t-meta">View your profile</span></span>
      </Link>
      <div className="pop-sep" role="separator" />
      <Link to="/app/tickets" role="menuitem" className="pop-item"><Ticket size={20} aria-hidden /> My tickets</Link>
      <Link to="/app/hq" role="menuitem" className="pop-item"><Sparkles size={20} aria-hidden /> Creator HQ</Link>
      <Link to="/app/industry" role="menuitem" className="pop-item"><Briefcase size={20} aria-hidden /> Industry</Link>
      <Link to="/app/bookings" role="menuitem" className="pop-item"><CalendarCheck size={20} aria-hidden /> Bookings</Link>
      <Link to="/app/earnings" role="menuitem" className="pop-item"><Wallet size={20} aria-hidden /> Earnings</Link>
      <Link to="/app/live" role="menuitem" className="pop-item"><Radio size={20} aria-hidden /> Live</Link>
      <Link to="/org" role="menuitem" className="pop-item"><Building2 size={20} aria-hidden /> Organization portal</Link>
      <Link to="/app/settings" role="menuitem" className="pop-item"><Settings size={20} aria-hidden /> {t('nav.settings')}</Link>
      <Link to="/download" role="menuitem" className="pop-item"><Download size={20} aria-hidden /> {isNative ? 'App Centre' : 'Get the app'}</Link>
      {staff && <Link to="/admin" role="menuitem" className="pop-item"><Shield size={20} aria-hidden /> Admin portal</Link>}
      <ThemeButton menu />
      <div className="pop-sep" role="separator" />
      <button role="menuitem" className="pop-item" onClick={signOut}><LogOut size={20} aria-hidden /> Sign out</button>
    </Popover>
  )
}

function useStaff() {
  const { uid } = useAuth()
  const [staff, setStaff] = useState(false)
  useEffect(() => { if (uid) supabase.rpc('is_staff').then(({ data }) => setStaff(Boolean(data))) }, [uid])
  return staff
}

const NAV_PIN = 'vybe:nav-collapsed'

/**
 * Bottom tab bar collapse/expand on phones. Scrolling down tucks it away, scrolling up (or reaching the top or the end
 * of the page) brings it back. Collapsing it by hand with the handle keeps it tucked away, across visits, until the
 * handle is tapped again. Changing page always shows it unless it was collapsed by hand.
 */
function useNavCollapse(pathname: string) {
  const [pinned, setPinned] = useState(() => { try { return localStorage.getItem(NAV_PIN) === '1' } catch { return false } })
  const [auto, setAuto] = useState(false)
  useEffect(() => { setAuto(false) }, [pathname])
  useEffect(() => {
    let last = window.scrollY, frame = 0
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const y = window.scrollY, dy = y - last
        const atEnd = y + window.innerHeight >= document.documentElement.scrollHeight - 8
        if (y < 80 || atEnd) setAuto(false)
        else if (dy > 12) setAuto(true)
        else if (dy < -12) setAuto(false)
        if (Math.abs(dy) > 12 || y < 80) last = y
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { window.removeEventListener('scroll', onScroll); cancelAnimationFrame(frame) }
  }, [])
  const collapsed = pinned || auto
  useEffect(() => {
    document.documentElement.classList.toggle('nav-collapsed', collapsed)
    return () => document.documentElement.classList.remove('nav-collapsed')
  }, [collapsed])
  const toggle = () => {
    const next = !collapsed
    setPinned(next); setAuto(false)
    try { if (next) localStorage.setItem(NAV_PIN, '1'); else localStorage.removeItem(NAV_PIN) } catch { /* private mode */ }
  }
  // Keyboard users tabbing into a tucked-away bar get it back.
  const reveal = () => setAuto(false)
  return { collapsed, toggle, reveal }
}

/** The screens whose code may be fetched ahead of time (velocity/prefetch). Same modules as the routes, so the same files. */
const SCREENS: Record<string, () => Promise<unknown>> = {
  reels: () => import('./pages/Reels'),
  messages: () => import('./pages/Messages'),
  notifications: () => import('./pages/Notifications'),
  profile: () => import('./pages/ProfilePage'),
  discover: () => import('./pages/Discover'),
  friends: () => import('./pages/Friends'),
  plans: () => import('./pages/Plans'),
  communities: () => import('./pages/Communities'),
  search: () => import('./pages/Search'),
  settings: () => import('./pages/Settings'),
}

/** A push that arrives while VYBE is open: Android shows nothing then, so it is shown here (the bell count updates too). */
const showForegroundPush = (_title: string, body: string) => toast(body)

export function Shell() {
  const { uid, profile } = useAuth()
  const unread = useUnread(uid)
  const unreadChats = useUnreadMessages(uid)
  useAnnouncePresence(uid)
  usePush(uid, showForegroundPush)
  const { pathname } = useLocation()
  const mine = profile ? `/app/u/${profile.username}` : '/app/settings'
  const wide = isWideRoute(pathname)
  const nav = useNavCollapse(pathname)
  // Phase 2: remember which screens this member opens (on the device only) and, once idle, load their code ahead of time.
  useEffect(() => { noteVisit(pathname) }, [pathname])
  useEffect(() => { if (uid) prefetchScreens(SCREENS, pathname) }, [uid]) // eslint-disable-line react-hooks/exhaustive-deps
  // Discover's category covers (public brand pictures) are fetched and decoded ahead, so the rail opens with them, not colours.
  useEffect(() => { if (uid) whenIdle(() => Promise.all([import('./lib/tiles'), import('./lib/imgCache'), import('./lib/discover')]).then(([t, i, d]) => { void d.loadCategories(); return t.warmTileMedia(i.preload, currentPolicy().autoplayFeedVideo ? i.warmVideo : undefined) })) }, [uid])
  // Tapping the logo or Home while already on Home is a same-page link: re-check the feed and go back to the top instead.
  const homeTap = (e: MouseEvent) => {
    if (pathname !== '/app') return
    e.preventDefault()
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    window.dispatchEvent(new Event('vybe:home-refresh'))
  }
  const unreadLabel = unread ? `, ${unread} unread` : ''
  return (
    <CallProvider>
    <div className="shell">
      <a href="#main" className="skip">Skip to content</a>
      <header className="hdr">
        <div className="hdr-in">
          <div className="hdr-left">
            <Link to="/app" className="hdr-logo" aria-label="VYBE home" onClick={homeTap}><Lockup height={18} /></Link>
            <HeaderSearch />
          </div>
          <nav className="hdr-nav" aria-label="Primary">
            {NAV.map(n => (
              <NavLink key={n.to} to={n.to} end={'end' in n} className={cls} aria-label={n.label} title={n.label} onClick={n.to === '/app' ? homeTap : undefined}>
                <n.icon size={24} aria-hidden />
              </NavLink>
            ))}
          </nav>
          <div className="hdr-right">
            <Link to="/app/search" className="icon-btn hdr-search-btn" aria-label={t('nav.search')}><Search size={22} /></Link>
            <Link to="/app/messages" className="icon-btn" aria-label={`${t('nav.messages')}${unreadChats ? `, ${unreadChats} unread` : ''}`}>
              <MessageCircle size={22} />{unreadChats > 0 && <span className="badge" aria-hidden>{unreadChats > 99 ? '99+' : unreadChats}</span>}
            </Link>
            <Link to="/app/notifications" className="icon-btn" aria-label={`${t('nav.notifications')}${unreadLabel}`}>
              <Bell size={22} />{unread > 0 && <span className="badge" aria-hidden>{unread > 99 ? '99+' : unread}</span>}
            </Link>
            <AccountMenu mine={mine} />
          </div>
        </div>
      </header>

      <div className="shell-body">
        <nav className="side" aria-label="Shortcuts">
          <NavLink to={mine} className={cls}><Avatar path={profile?.avatar_path} uid={uid} name={profile?.display_name || profile?.username || '?'} size="sm" /> {profile?.display_name || t('nav.profile')}</NavLink>
          {NAV.map(n => <NavLink key={n.to} to={n.to} end={'end' in n} className={cls} onClick={n.to === '/app' ? homeTap : undefined}><n.icon size={22} aria-hidden /> {n.label}</NavLink>)}
          <div className="side-sep" role="separator" />
          <NavLink to="/app/tickets" className={cls}><Ticket size={22} aria-hidden /> My tickets</NavLink>
          <NavLink to="/app/hq" className={cls}><Sparkles size={22} aria-hidden /> Creator HQ</NavLink>
          <NavLink to="/app/bookings" className={cls}><CalendarCheck size={22} aria-hidden /> Bookings</NavLink>
          <NavLink to="/app/messages" className={cls}><MessageCircle size={22} aria-hidden /> {t('nav.messages')}{unreadChats > 0 && <span className="badge">{unreadChats > 99 ? '99+' : unreadChats}</span>}</NavLink>
          <NavLink to="/app/notifications" className={cls}><Bell size={22} aria-hidden /> {t('nav.notifications')}{unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}</NavLink>
          <NavLink to="/app/live" className={cls}><Radio size={22} aria-hidden /> Live</NavLink>
          <Link to="/org" className="nav-link"><Building2 size={22} aria-hidden /> Organization portal</Link>
          <NavLink to="/app/settings" className={cls}><Settings size={22} aria-hidden /> {t('nav.settings')}</NavLink>
        </nav>
        <main id="main" className={`main${wide ? ' wide' : ''}`} tabIndex={-1}>
          {!configured && <div className="notice err" role="alert">{configProblem()}</div>}
          <PublishBar />
          <PushPrompt />
          <ConsentGate source="app" title="Our terms" intro="VYBE has terms of service and a privacy policy. Please read and agree to them to keep using VYBE."><PortalBoundary key={pathname} area="This page" compact><Outlet /></PortalBoundary></ConsentGate>
        </main>
      </div>

      <button type="button" className="bottomnav-handle" onClick={nav.toggle} aria-expanded={!nav.collapsed} aria-controls="bottomnav"
        aria-label={nav.collapsed ? 'Show the menu' : 'Hide the menu'} title={nav.collapsed ? 'Show the menu' : 'Hide the menu'}>
        {nav.collapsed ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}
      </button>
      <nav id="bottomnav" className="bottomnav" aria-label="Primary" onFocus={nav.reveal}>
        {NAV.map(n => (
          <NavLink key={n.to} to={n.to} end={'end' in n} className={cls} aria-label={n.label} title={n.label} onClick={n.to === '/app' ? homeTap : undefined}><n.icon size={24} aria-hidden /></NavLink>
        ))}
      </nav>
      <DeviceLinkApprover />
      <NativeUpdateBanner />
    </div>
    </CallProvider>
  )
}

