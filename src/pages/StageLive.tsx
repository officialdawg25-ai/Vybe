import { useCallback, useEffect, useRef, useState, type TouchEvent, type WheelEvent } from 'react'
import { onSurface } from '../lib/liveSurface'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronDown, ChevronUp, Radio, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useChromeless } from '../lib/chrome'
import { Empty, ErrorState, Spinner, errMsg } from '../ui'
import { GoLiveSheet } from '../components/LiveNow'
import { LiveStage, type LiveRow } from './LiveRoom'
import { debounce } from '../lib/debounce'

const COLS = 'id,host,title,status,access,event_id,started_at,profiles:host(username,display_name,avatar_path)'

/**
 * VYBE STAGE: only what is live right now, one broadcast per screen. Swipe up or down (or scroll, or use the arrow keys) to
 * move to the next or previous person or page that is live. Row Level Security decides which broadcasts are listed (public
 * ones, and friends-only ones from friends); a broadcast that ends drops out of the list by itself. Your own broadcast is not
 * listed here (you watch it from the host screen), so joining never signs you in twice.
 */
/** The broadcast last watched here, so switching feeds and coming back returns to it while it is still live. */
let lastWatched: string | null = null

export default function StageLive({ embedded = false }: { embedded?: boolean }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  useChromeless()
  useEffect(() => { document.title = 'VYBE STAGE · Live now' }, [])
  const [rows, setRows] = useState<LiveRow[] | null>(null)
  const [err, setErr] = useState('')
  const [at, setAt] = useState(0)
  const [going, setGoing] = useState(false)
  const current = useRef<string | null>(lastWatched)

  const load = useCallback(async () => {
    const { data, error } = await onSurface('stage', () => supabase.from('live_streams').select(COLS).eq('status', 'live').is('space_id', null).order('started_at', { ascending: false }).limit(50))
    if (error) { setErr(errMsg(error)); return }
    const list = ((data ?? []) as unknown as LiveRow[]).filter(r => r.host !== uid)
    setErr('')
    setRows(list)
    // Keep watching the same broadcast when the list changes around it; if it ended, stay at the same place in the list.
    setAt(i => {
      const keep = current.current ? list.findIndex(r => r.id === current.current) : -1
      return keep >= 0 ? keep : Math.min(i, Math.max(0, list.length - 1))
    })
  }, [uid])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    // Every viewer-count change fires this; a burst of them becomes one reload (no refetch storm on every open screen).
    const reload = debounce(() => void load(), 1500)
    const ch = supabase.channel('stage-live').on('postgres_changes', { event: '*', schema: 'public', table: 'live_streams' }, () => reload()).subscribe()
    return () => { reload.cancel(); void supabase.removeChannel(ch) }
  }, [load])
  useEffect(() => { if (rows) { current.current = rows[at]?.id ?? null; lastWatched = current.current } }, [rows, at])

  const total = rows?.length ?? 0
  const go = useCallback((d: number) => setAt(i => Math.min(Math.max(i + d, 0), Math.max(total - 1, 0))), [total])

  // Swipes: a mostly vertical drag of 60px or more, not started in a text field or a sheet.
  const start = useRef<{ x: number; y: number; t: number } | null>(null)
  const ignore = (el: EventTarget | null) => el instanceof Element && Boolean(el.closest('input, textarea, select, [role="dialog"], .lv-chat, .lv-poll'))
  const onTouchStart = (e: TouchEvent) => { if (e.touches.length !== 1 || ignore(e.target)) { start.current = null; return } start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } }
  const onTouchEnd = (e: TouchEvent) => {
    const s = start.current; start.current = null
    if (!s) return
    const dx = e.changedTouches[0].clientX - s.x, dy = e.changedTouches[0].clientY - s.y
    if (Math.abs(dy) >= 60 && Math.abs(dy) > Math.abs(dx) * 1.5 && Date.now() - s.t < 800) go(dy < 0 ? 1 : -1)
  }
  const wheelAt = useRef(0)
  const onWheel = (e: WheelEvent) => {
    if (ignore(e.target) || Math.abs(e.deltaY) < 30 || Date.now() - wheelAt.current < 700) return
    wheelAt.current = Date.now(); go(e.deltaY > 0 ? 1 : -1)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (ignore(e.target)) return
      if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); go(1) } else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); go(-1) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [go])

  const close = () => (history.length > 1 ? nav(-1) : nav('/app'))

  if (rows === null) {
    return <div className={`stg stg-msg${embedded ? ' stg-embed' : ''}`}>{err ? <ErrorState message={err} onRetry={() => void load()} /> : <Spinner />}</div>
  }
  const s = rows[at]
  if (!s) {
    return (
      <div className={`stg stg-msg${embedded ? ' stg-embed' : ''}`}>
        {!embedded && <button className="stg-x" aria-label="Close VYBE STAGE" onClick={close}><X size={22} /></button>}
        <Empty title="Nobody is live right now" action={<div className="row" style={{ justifyContent: 'center', flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={() => setGoing(true)}><Radio size={18} aria-hidden /> Go live</button>
          <Link className="btn" to="/app/live">Coming up</Link>
        </div>}>
          When people and pages you can see go live, they show up here: swipe to move from one to the next.
        </Empty>
        {going && <GoLiveSheet surface="stage" onClose={() => setGoing(false)} />}
      </div>
    )
  }
  return (
    <div className={`stg${embedded ? ' stg-embed' : ''}`} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onWheel={onWheel}>
      {!embedded && <h1 className="sr-only">VYBE STAGE: live now</h1>}
      {/* One broadcast at a time: changing screens leaves the previous room before joining the next. */}
      <LiveStage key={s.id} s={s} host={false} onClose={close} />
      {total > 1 && (
        <div className="stg-nav" aria-label={`Live ${at + 1} of ${total}`}>
          <button aria-label="Previous live" disabled={at === 0} onClick={() => go(-1)}><ChevronUp size={22} /></button>
          <span aria-hidden>{at + 1}/{total}</span>
          <button aria-label="Next live" disabled={at >= total - 1} onClick={() => go(1)}><ChevronDown size={22} /></button>
        </div>
      )}
    </div>
  )
}
