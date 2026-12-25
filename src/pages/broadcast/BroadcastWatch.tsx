import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Clapperboard, Play as PlayIcon, Radio, RotateCcw, Ticket } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { formatEventTime } from '../../lib/format'
import { BROADCAST_OFF, STATUS_LABEL, heartbeat, listBroadcasts, play, state, stopSession, type BroadcastItem, type Play } from '../../lib/broadcast'
import { BroadcastPlayer } from '../../components/broadcast/BroadcastPlayer'
import { Empty, ErrorState, Spinner } from '../../ui'
import '../../components/broadcast/broadcast.css'
import BuyOnline from './BuyOnline'

type Phase = 'loading' | 'no_access' | 'waiting' | 'watching' | 'replaced' | 'ended' | 'error'
interface Ev { id: string; title: string; starts_at: string; timezone: string; host: string }

/**
 * VYBE's broadcast screen: a full-width player for an event's broadcast. Separate from VYBE Live rooms (no camera, no
 * guests, no LiveKit): the picture comes from the organiser's encoder through Cloudflare Stream. The server decides who
 * may watch; this page waits for the encoder, plays, keeps the session alive and renews the signed URLs before they expire.
 */
export default function BroadcastWatch() {
  const { id = '' } = useParams()
  const info = useAsync(async () => {
    const { data, error } = await supabase.from('event_broadcasts').select('id,event_id').eq('id', id).maybeSingle()
    if (error && /does not exist|schema cache/i.test(error.message)) throw new Error(BROADCAST_OFF)
    if (!data) return null
    const [{ data: ev }, list] = await Promise.all([
      supabase.from('events').select('id,title,starts_at,timezone,host').eq('id', data.event_id).maybeSingle(),
      listBroadcasts(data.event_id),
    ])
    return { ev: ev as Ev | null, b: list.find(x => x.id === id) ?? null }
  }, [id])
  useEffect(() => { document.title = `${info.data?.b?.title ?? 'Broadcast'} · VYBE` }, [info.data?.b?.title])

  if (info.loading) return <div className="bc-page"><Spinner /></div>
  if (info.error === BROADCAST_OFF) return <div className="bc-page"><Empty title="Broadcasts aren’t available yet">This part of VYBE is still being switched on. Try again later.</Empty></div>
  if (info.error) return <div className="bc-page"><ErrorState message={info.error} onRetry={info.reload} /></div>
  if (!info.data?.b || !info.data.ev) return <div className="bc-page"><Empty title="Broadcast not found">It may have been cancelled, or the event is private.</Empty></div>
  return <Watch key={id} b={info.data.b} ev={info.data.ev} />
}

function Watch({ b, ev }: { b: BroadcastItem; ev: Ev }) {
  const replayMode = b.status === 'ended'
  const [phase, setPhase] = useState<Phase>(!b.entitlement ? 'no_access' : replayMode ? (b.replay ? 'loading' : 'ended') : 'loading')
  const [status, setStatus] = useState(b.status)
  const [p, setP] = useState<Play | null>(null)
  const [part, setPart] = useState(0)
  const [err, setErr] = useState('')
  const watched = useRef(0)

  const start = useCallback(async () => {
    setErr('')
    try {
      const r = await play(b.id, replayMode)
      setP(r); setStatus(r.status); setPhase('watching')
    } catch (e) {
      const m = (e as Error).message
      if (/hasn’t started|hasn't started/.test(m)) setPhase('waiting')
      else if (/over|no replay/.test(m)) setPhase('ended')
      else { setErr(m); setPhase(/ticket/.test(m) ? 'no_access' : 'error') }
    }
  }, [b.id, replayMode])
  useEffect(() => { if (phase === 'loading') void start() }, [phase, start])

  // Waiting for the encoder: ask every 20 s (the server asks Cloudflare at most every 15 s for everyone).
  useEffect(() => {
    if (phase !== 'waiting') return
    let alive = true
    const tick = async () => {
      const s = await state(b.id).catch(() => null)
      if (!alive || !s) return
      setStatus(s)
      if (s === 'live') setPhase('loading')
      else if (s === 'ended' || s === 'cancelled') setPhase('ended')
    }
    void tick()
    const t = window.setInterval(tick, 20_000)
    return () => { alive = false; window.clearInterval(t) }
  }, [phase, b.id])

  // While watching: a heartbeat every 30 s, and fresh signed URLs four minutes before they expire.
  useEffect(() => {
    if (phase !== 'watching' || !p) return
    let alive = true
    const beat = window.setInterval(async () => {
      const n = Math.round(watched.current); watched.current = 0
      const r = await heartbeat(p.session, n).catch(() => 'ok' as const)
      if (!alive) return
      if (r === 'replaced') setPhase('replaced')
      else if (r === 'revoked') { setErr('Your ticket no longer includes this broadcast.'); setPhase('no_access') }
      else if (r === 'ended') setPhase('ended')
    }, 30_000)
    const renewIn = Math.max(30_000, Date.parse(p.expires_at) - Date.now() - 4 * 60_000)
    const renew = window.setTimeout(() => { if (alive) void start() }, renewIn)
    const bye = () => { void stopSession(p.session) }
    window.addEventListener('pagehide', bye)
    return () => { alive = false; window.clearInterval(beat); window.clearTimeout(renew); window.removeEventListener('pagehide', bye) }
  }, [phase, p, start])
  useEffect(() => () => { if (p) void stopSession(p.session) }, [p])

  const src = p?.sources[Math.min(part, (p?.sources.length ?? 1) - 1)]
  const live = status === 'live' && !replayMode
  return (
    <div className="bc-page">
      <header className="bc-head">
        <Link to={`/app/plans/${ev.id}`} className="icon-btn" aria-label={`Back to ${ev.title}`}><ArrowLeft size={20} aria-hidden /></Link>
        <div className="bc-head-text">
          <h1 className="clamp-1">{b.title}</h1>
          <span className="t-meta clamp-1">{ev.title}</span>
        </div>
        {replayMode ? <span className="bc-pill replay"><RotateCcw size={13} aria-hidden /> Replay</span>
          : <span className={`bc-pill${live ? ' on' : ''}`} role="status">{live ? <><i aria-hidden /> LIVE</> : STATUS_LABEL[status]}</span>}
      </header>

      <div className="bc-stage">
        {phase === 'watching' && src ? (
          <BroadcastPlayer src={src.hls} poster={src.poster} live={src.kind === 'live'} label={`${b.title}, ${src.kind === 'live' ? 'live' : 'replay'}`}
            onPlayed={s => { watched.current += s }}
            onFatal={why => { setErr(why === 'unsupported' ? 'This browser can’t play the broadcast. Try Chrome, Safari or the VYBE app.' : 'The picture stopped. Trying again…'); if (why === 'network') window.setTimeout(() => setPhase('loading'), 4000); else setPhase('error') }} />
        ) : (
          <div className="bc-screen" role="status">
            {phase === 'loading' && <Spinner />}
            {phase === 'waiting' && <><Radio size={34} aria-hidden /><b>{status === 'interrupted' ? 'The signal dropped. It comes back by itself.' : 'The broadcast hasn’t started yet'}</b>
              <span>{b.scheduled_start ? `Planned for ${formatEventTime(b.scheduled_start, ev.timezone)}. ` : ''}This page starts playing as soon as it does.</span></>}
            {phase === 'no_access' && <><Ticket size={34} aria-hidden /><b>{err || 'You need a ticket that includes the broadcast'}</b>
              <span>Online tickets include it. Venue tickets are for the door.</span>
              <BuyOnline eventId={ev.id} broadcast={b.id} onBought={() => { setErr(''); setPhase(replayMode && !b.replay ? 'ended' : 'loading') }} /></>}
            {phase === 'replaced' && <><PlayIcon size={34} aria-hidden /><b>Playing on another device</b>
              <span>Each ticket plays on one screen at a time.</span>
              <button type="button" className="btn primary" onClick={() => setPhase('loading')}>Watch here instead</button></>}
            {phase === 'ended' && <><Clapperboard size={34} aria-hidden /><b>This broadcast has ended</b>
              <span>{b.replay ? 'The replay is ready.' : b.record && b.replay_days > 0 ? 'A replay appears here once it’s ready.' : 'There’s no replay for this one.'}</span>
              {b.replay && !replayMode && <Link className="btn primary" to={`/app/broadcast/${b.id}`} reloadDocument>Watch the replay</Link>}</>}
            {phase === 'error' && <><b>{err || 'Something went wrong'}</b><button type="button" className="btn" onClick={() => setPhase('loading')}>Try again</button></>}
          </div>
        )}
      </div>

      {phase === 'watching' && err && <p className="notice" role="status">{err}</p>}
      {phase === 'watching' && p && p.sources.length > 1 && (
        <div className="bc-parts" role="group" aria-label="Replay parts">
          {p.sources.map((s, i) => <button key={s.hls} type="button" className="chip" aria-pressed={i === part} onClick={() => setPart(i)}>Part {i + 1}{s.duration_s ? ` · ${Math.round(s.duration_s / 60)} min` : ''}</button>)}
        </div>
      )}
      <section className="bc-about">
        {replayMode && p?.replay_until && <p className="t-meta">Replay available until {formatEventTime(p.replay_until, ev.timezone)}.</p>}
        <p className="t-meta">{p?.entitlement === 'manager' ? 'You’re watching as an organiser.' : 'Your ticket plays on one device at a time. If the picture freezes, it reconnects by itself.'}</p>
        <Link to={`/app/plans/${ev.id}`} className="linklike">Event details</Link>
      </section>
    </div>
  )
}
