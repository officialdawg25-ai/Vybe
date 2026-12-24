import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { onSurface } from '../lib/liveSurface'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { CalendarDays, CalendarPlus, Clapperboard, Compass, Home, Radio, SquarePlay, Users, UsersRound, X } from 'lucide-react'
import { VMark } from '../brand/Logo'
import { supabase } from '../lib/supabase'
import { friendIds } from '../lib/posts'
import { useBackClose } from '../lib/backClose'
import { t } from '../lib/i18n'

/**
 * The phone's bottom bar: the four places used most, with the V between them.
 * Tap the V, or hold it, slide and let go, and everything else fans out under the thumb. The V also knows what is happening
 * in real life (a friend who is live, or a plan you are going to today): it shows a point of light, says it above the bar
 * on Home, and says it again at the top of the fan. Scrolling down leaves only the V.
 * Desktop keeps its header and sidebar.
 */
const GoLive = lazy(() => import('./LiveSheets').then(m => ({ default: m.GoLiveSheet })))

const FAN = [
  { id: 'watch', to: '/app/reels', icon: SquarePlay, label: () => t('nav.reels'), x: -1, y: 112 },
  { id: 'recaps', to: '/app/recaps', icon: Clapperboard, label: () => t('nav.recaps'), x: -0.54, y: 190 },
  { id: 'communities', to: '/app/communities', icon: UsersRound, label: () => t('nav.communities'), x: 0, y: 224 },
  { id: 'plan', to: '/app/plans?new=1', icon: CalendarPlus, label: () => 'New plan', x: 0.54, y: 190 },
  { id: 'live', to: null, icon: Radio, label: () => 'Live', x: 1, y: 112 },
] as const
type Item = typeof FAN[number]

export interface Happening { key: string; to: string; title: string; detail: string }

const REFRESH = 120_000, HOLD_MS = 220

/** A friend who is live right now comes first; otherwise the next plan you are going to today. Nothing is guessed. */
export async function loadHappening(uid: string, now = new Date()): Promise<Happening | null> {
  const friends = (await friendIds(uid).catch(() => [] as string[])).slice(0, 200)
  if (friends.length) {
    const { data } = await onSurface('home', () => supabase.from('live_streams').select('id,title,profiles:host(username,display_name)').eq('status', 'live').is('space_id', null).in('host', friends).order('started_at', { ascending: false }).limit(1))
    const s = (data as unknown as { id: string; title: string; profiles: { username: string; display_name: string | null } | null }[] | null)?.[0]
    if (s) return { key: `live:${s.id}`, to: `/app/live/${s.id}`, title: `${s.profiles?.display_name || s.profiles?.username || 'A friend'} is live`, detail: s.title }
  }
  const { data: mine } = await supabase.rpc('my_plans', { p_tab: 'upcoming' }).select('id,title,starts_at').order('starts_at').limit(20)
  const plan = (mine as unknown as { id: string; title: string; starts_at: string }[] | null)?.find(p => {
    const at = new Date(p.starts_at)
    return at.toDateString() === now.toDateString() && at.getTime() > now.getTime() - 2 * 3600_000
  })
  if (!plan) return null
  const at = new Date(plan.starts_at)
  let going: string[] = []
  if (friends.length) {
    const { data } = await supabase.from('event_rsvps').select('profiles:user_id(username,display_name)').eq('event_id', plan.id).eq('status', 'going').in('user_id', friends).limit(10)
    going = ((data ?? []) as unknown as { profiles: { username: string; display_name: string | null } | null }[])
      .map(r => (r.profiles?.display_name || r.profiles?.username || '').split(' ')[0]).filter(Boolean)
  }
  const who = going.length === 0 ? '' : going.length === 1 ? `${going[0]} is going` : going.length === 2 ? `${going[0]} and ${going[1]} are going` : `${going[0]} and ${going.length - 1} others are going`
  return {
    key: `plan:${plan.id}`, to: `/app/plans/${plan.id}`,
    title: `${at.getHours() >= 17 ? 'Tonight' : 'Today'} · ${plan.title}, ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    detail: who || 'You’re going',
  }
}

function useHappening(uid: string | null, path: string) {
  const [now, setNow] = useState<Happening | null>(null)
  const at = useRef(0)
  useEffect(() => {
    if (!uid) return
    const load = () => {
      if (document.visibilityState === 'hidden' || Date.now() - at.current < REFRESH) return
      at.current = Date.now()
      void loadHappening(uid).then(setNow).catch(() => {})          // nothing to say is better than an error on every screen
    }
    // After the screen itself has had the connection to load.
    const soon = window.setTimeout(load, 1500)
    window.addEventListener('focus', load)
    return () => { window.clearTimeout(soon); window.removeEventListener('focus', load) }
  }, [uid, path])
  return now
}

export function Dock({ uid, collapsed, reveal }: { uid: string | null; collapsed: boolean; reveal: () => void }) {
  const { pathname, search } = useLocation()
  const [open, setOpen] = useState(false)
  const [hover, setHover] = useState<string | null>(null)
  const [goLive, setGoLive] = useState(false)
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem('vybe:now-seen') ?? '' } catch { return '' } })
  const happening = useHappening(uid, pathname)
  const press = useRef<{ x: number; y: number; timer: number; held: boolean } | null>(null)
  const swallow = useRef(false)

  useEffect(() => { setOpen(false); setHover(null) }, [pathname, search])
  useEffect(() => () => window.clearTimeout(press.current?.timer), [])

  const hold = () => { if (press.current) { press.current.held = true; setOpen(true); navigator.vibrate?.(8) } }
  const under = (x: number, y: number) => document.elementFromPoint?.(x, y)?.closest<HTMLElement>('[data-dock]')?.dataset.dock ?? null

  const tab = (to: string, Icon: typeof Home, label: string, end = false) => (
    <NavLink to={to} end={end} className={({ isActive }) => `dock-tab${isActive ? ' active' : ''}`} onClick={to === '/app' ? () => { if (pathname === '/app') window.scrollTo({ top: 0, behavior: 'smooth' }) } : undefined}>
      <Icon size={22} strokeWidth={1.6} aria-hidden /><span>{label}</span>
    </NavLink>
  )
  const within = FAN.some(f => f.to && !f.to.includes('?') && pathname.startsWith(f.to))

  return (
    <>
      <nav id="bottomnav" className="bottomnav" aria-label="Primary" onFocus={reveal}>
        {tab('/app', Home, t('nav.home'), true)}
        {tab('/app/discover', Compass, t('nav.discover'))}
        <button type="button" className={`dock-v${open ? ' open' : ''}${within ? ' within' : ''}`} aria-haspopup="true" aria-expanded={open}
          aria-label={happening ? `More from VYBE. ${happening.title}` : 'More from VYBE'}
          onContextMenu={e => e.preventDefault()}
          onPointerDown={e => {
            if (e.button !== 0 || open) return
            e.currentTarget.setPointerCapture?.(e.pointerId)
            press.current = { x: e.clientX, y: e.clientY, held: false, timer: window.setTimeout(hold, HOLD_MS) }
          }}
          onPointerMove={e => {
            const p = press.current; if (!p) return
            if (!p.held && p.y - e.clientY > 14) { window.clearTimeout(p.timer); hold() }
            if (p.held) setHover(under(e.clientX, e.clientY))
          }}
          onPointerUp={e => {
            const p = press.current; if (!p) return
            window.clearTimeout(p.timer); press.current = null
            if (!p.held) return                                        // a tap: the click below opens or closes
            swallow.current = true; setHover(null)
            const id = under(e.clientX, e.clientY)
            if (id) document.querySelector<HTMLElement>(`[data-dock="${id}"]`)?.click()
            else if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 30) setOpen(false)   // slid away and let go: never mind
          }}
          onPointerCancel={() => { window.clearTimeout(press.current?.timer); press.current = null; setHover(null) }}
          onClick={() => { if (swallow.current) { swallow.current = false; return } setOpen(o => !o) }}>
          <VMark size={24} />
          {happening && <i className="dock-v-dot" aria-hidden />}
        </button>
        {tab('/app/friends', Users, 'Circle')}
        {tab('/app/plans', CalendarDays, t('nav.plans'))}
      </nav>

      {!open && happening && pathname === '/app' && hidden !== happening.key && (
        <div className="dock-now">
          <Link to={happening.to}><b className="clamp-1">{happening.title}</b><span className="clamp-1">{happening.detail}</span></Link>
          <button type="button" aria-label="Hide" onClick={() => { setHidden(happening.key); try { sessionStorage.setItem('vybe:now-seen', happening.key) } catch { /* private mode */ } }}><X size={14} aria-hidden /></button>
        </div>
      )}

      {open && <Fan hover={hover} happening={happening} onClose={() => { setOpen(false); setHover(null) }} onGoLive={() => setGoLive(true)} collapsed={collapsed} />}
      {goLive && <Suspense fallback={null}><GoLive onClose={() => setGoLive(false)} /></Suspense>}
    </>
  )
}

function Fan({ hover, happening, onClose, onGoLive, collapsed }: { hover: string | null; happening: Happening | null; onClose: () => void; onGoLive: () => void; collapsed: boolean }) {
  const nav = useNavigate()
  const close = useBackClose(onClose)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [close])
  // Going somewhere replaces the history step this layer added, so Back returns to where the person was.
  const go = (e: React.MouseEvent, to: string) => { e.preventDefault(); nav(to, { replace: true }); onClose() }
  const at = (i: Item) => ({ left: `calc(50% + ${i.x} * min(140px, 50vw - 44px))`, bottom: `calc(${i.y}px + var(--sab))` })
  return (
    <div ref={root} className={`dock-fan${collapsed ? ' low' : ''}`} role="group" aria-label="More from VYBE">
      <div className="dock-dim" onClick={close} />
      {happening && <a className="dock-fan-now" href={happening.to} onClick={e => go(e, happening.to)}><b className="clamp-1">{happening.title}</b><span className="clamp-1">{happening.detail}</span></a>}
      {FAN.map(i => {
        const inner = <><em><i.icon size={22} strokeWidth={1.6} aria-hidden /></em><span>{i.label()}</span></>
        const cls = `dock-item${hover === i.id ? ' on' : ''}`
        return i.to
          ? <a key={i.id} data-dock={i.id} className={cls} style={at(i)} href={i.to} onClick={e => go(e, i.to)}>{inner}</a>
          : <button key={i.id} type="button" data-dock={i.id} className={cls} style={at(i)} onClick={() => { close(); onGoLive() }}>{inner}</button>
      })}
    </div>
  )
}
