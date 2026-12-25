import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { MapPin, Navigation, UsersRound } from 'lucide-react'
import { useAsync } from '../../lib/hooks'
import {
  LIVEMAP_OFF, MY_STATUS_LABEL, STATUS_LABEL, eventCircle, freshness, kindLabel, mapsLink, pointLabel, meetingPoints, personName, setPresence, untilText,
  type CirclePerson, type MeetingPoint, type PresenceStatus,
} from '../../lib/livemap'
import { Avatar, Spinner, errMsg, toast } from '../../ui'
import ShareLocationSheet from './ShareLocationSheet'
import './livemap.css'

const POLL_MS = 20_000

/**
 * Find my circle, on an event page. What a person says (going, on my way, here, meeting point) is shown as what they
 * said; a location appears only if they chose to share it with this viewer, with how old it is. Going is never shown
 * as being there, and a ticket is never implied.
 */
export default function CircleCard({ eventId, reloadKey }: { eventId: string; reloadKey?: unknown }) {
  const [tick, setTick] = useState(0)
  const c = useAsync(() => eventCircle(eventId), [eventId, reloadKey, tick])
  const pts = useAsync(() => meetingPoints(eventId), [eventId])
  const [sharing, setSharing] = useState(false)
  const [busy, setBusy] = useState(false)
  const attending = Boolean(c.data?.attending)
  useEffect(() => {
    if (!attending) return
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') setTick(n => n + 1) }, POLL_MS)
    return () => window.clearInterval(t)
  }, [attending])

  if (c.error === LIVEMAP_OFF) return null
  const points = pts.data ?? []
  const me = c.data?.me ?? null
  const say = async (status: PresenceStatus | null, point: string | null) => {
    setBusy(true)
    try { await setPresence(eventId, status, point, me?.note ?? null); setTick(n => n + 1) } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }

  return (
    <section className="card lm-card" aria-labelledby="lm-h">
      <header><UsersRound size={20} aria-hidden /><h2 id="lm-h" className="t-section grow">Find my circle</h2></header>
      {c.loading && !c.data ? <Spinner /> : c.error ? <p className="notice err" role="alert">{c.error}</p> : !attending ? (
        <p className="t-meta">Say you’re going to see which of your trusted circle are going too, and to share where you are with them.
          {c.data && c.data.circle === 0 && <> <Link to="/app/find" style={{ color: 'var(--brand)', fontWeight: 600 }}>Build your trusted circle</Link></>}</p>
      ) : <>
        <div>
          <span className="t-meta" id="lm-me">Tell your circle</span>
          <div className="lm-seg" role="group" aria-labelledby="lm-me" style={{ marginTop: 6 }}>
            {(Object.keys(MY_STATUS_LABEL) as PresenceStatus[]).map(s => (
              <button key={s} className="chip" aria-pressed={me?.status === s} disabled={busy} onClick={() => void say(me?.status === s ? null : s, me?.meeting_point_id ?? null)}>{MY_STATUS_LABEL[s]}</button>
            ))}
          </div>
          {points.length > 0 && <label className="t-meta" style={{ display: 'grid', gap: 4, marginTop: 8 }}>Meet me at
            <select className="input" value={me?.meeting_point_id ?? ''} disabled={busy} onChange={e => void say(me?.status ?? null, e.target.value || null)}>
              <option value="">No meeting point</option>
              {points.map(p => <option key={p.id} value={p.id}>{pointLabel(p)}</option>)}
            </select></label>}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn sm primary" onClick={() => setSharing(true)}><MapPin size={16} aria-hidden /> Share my location</button>
          <Link className="btn sm" to="/app/find">Trusted circle</Link>
        </div>
        {c.data!.people.length ? <ul className="lm-people" aria-label="Your trusted circle at this event">{c.data!.people.map(p => <PersonRow key={p.id} p={p} />)}</ul>
          : <p className="t-meta">{c.data!.circle ? 'Nobody in your trusted circle has said they’re going yet.' : <>Your trusted circle is empty. <Link to="/app/find" style={{ color: 'var(--brand)', fontWeight: 600 }}>Invite friends</Link></>}</p>}
      </>}
      {points.length > 0 && <Points points={points} />}
      <p className="lm-note">Only friends who accepted your trusted circle see any of this, and only if they’re going too. Organisers don’t see locations. Indoors, phone locations can be off by a lot, so agree on a meeting point.</p>
      {sharing && <ShareLocationSheet eventId={eventId} points={points} onClose={() => setSharing(false)} onStarted={() => setTick(n => n + 1)} />}
    </section>
  )
}

function PersonRow({ p }: { p: CirclePerson }) {
  const f = p.share ? freshness(p.share) : null
  return (
    <li className="lm-person">
      <Avatar size="sm" path={p.avatar_path} name={personName(p)} />
      <div className="lm-lines">
        <b>{personName(p)}</b>
        <span className="t-meta">{p.status ? STATUS_LABEL[p.status] : p.rsvp === 'maybe' ? 'Interested' : 'Said they’re going'}{p.updated_at && p.status ? ` · ${new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(p.updated_at))}` : ''}{p.note ? ` · “${p.note}”` : ''}</span>
        {p.meeting_point && <span className="lm-tag"><MapPin size={12} aria-hidden /> Meet at {p.meeting_point.name}</span>}
        {f && <span className={`lm-tag ${f.live ? 'live' : f.stale ? 'stale' : ''}`}>{f.text}{p.share!.accuracy_m != null ? ` · ±${p.share!.accuracy_m} m` : ''}</span>}
      </div>
      {(p.share || p.meeting_point?.lat != null) && <div className="lm-acts">
        {p.share && <a className="linklike" href={mapsLink(p.share.lat, p.share.lng)} target="_blank" rel="noopener noreferrer"><Navigation size={14} aria-hidden /> Open their location</a>}
        {p.share && <span className="t-meta">until {untilText(p.share.expires_at)}</span>}
        {!p.share && p.meeting_point?.lat != null && <a className="linklike" href={mapsLink(p.meeting_point.lat, p.meeting_point.lng!)} target="_blank" rel="noopener noreferrer"><Navigation size={14} aria-hidden /> Meeting point on a map</a>}
      </div>}
    </li>
  )
}

function Points({ points }: { points: MeetingPoint[] }) {
  return (
    <div>
      <h3 className="t-meta" style={{ margin: '0 0 6px' }}>Meeting points</h3>
      <ul className="lm-points">{points.map(p => (
        <li key={p.id}><MapPin size={16} aria-hidden style={{ marginTop: 2, flex: 'none' }} />
          <span className="grow"><b>{p.name}</b> <span className="t-meta">· {kindLabel(p.kind)}</span>{p.details && <span className="t-meta" style={{ display: 'block' }}>{p.details}</span>}</span>
          {p.lat != null && p.lng != null && <a className="linklike" href={mapsLink(p.lat, p.lng)} target="_blank" rel="noopener noreferrer" aria-label={`${p.name} on a map`}><Navigation size={16} aria-hidden /></a>}
        </li>))}</ul>
    </div>
  )
}
