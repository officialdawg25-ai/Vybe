import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Check, MapPin, Navigation, ShieldCheck, UserPlus, X } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { friendsList } from '../lib/friends'
import {
  LIVEMAP_OFF, circleInvite, circleLeave, circleRespond, freshness, hideShare, mapsLink, pointLabel, myCircle, personName, sharedWithMe, sharesMine,
  stopShare, untilText, type CircleEntry, type SharedWithMe,
} from '../lib/livemap'
import { Avatar, Empty, ErrorState, Spinner, errMsg, toast } from '../ui'
import ShareLocationSheet from '../components/livemap/ShareLocationSheet'
import '../components/livemap/livemap.css'

const POLL_MS = 20_000

/**
 * Trusted circle and location sharing. Everything here is opt-in: friends join the trusted circle only by accepting,
 * locations are shared only by tapping Share, always to chosen people and for a set time, and can be stopped at once.
 */
export default function Find() {
  const { session } = useAuth()
  const uid = session?.user.id
  const [tick, setTick] = useState(0)
  const circle = useAsync(myCircle, [tick])
  const mine = useAsync(sharesMine, [tick])
  const withMe = useAsync(() => sharedWithMe(), [tick])
  const [sharing, setSharing] = useState(false)
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') setTick(n => n + 1) }, POLL_MS)
    return () => window.clearInterval(t)
  }, [])
  const reload = () => setTick(n => n + 1)

  if (circle.error === LIVEMAP_OFF) return <><Top /><Empty title="Coming soon">Trusted circles and location sharing are being switched on.</Empty></>
  if (circle.loading && !circle.data) return <><Top /><Spinner /></>
  if (circle.error) return <><Top /><ErrorState message={circle.error} onRetry={reload} /></>
  const entries = circle.data ?? []
  const members = entries.filter(e => e.state === 'member')
  const received = entries.filter(e => e.state === 'received')
  const sent = entries.filter(e => e.state === 'sent')

  return (
    <>
      <Top />
      <div className="stack">
        <section className="card lm-card" aria-labelledby="sw-h">
          <header><Navigation size={20} aria-hidden /><h2 id="sw-h" className="t-section grow">Shared with you</h2></header>
          {withMe.data?.length ? <ul className="lm-people">{withMe.data.map(s => <SharedRow key={s.id} s={s} onHide={async () => { try { await hideShare(s.id); reload() } catch (e) { toast(errMsg(e)) } }} />)}</ul>
            : <p className="t-meta">Nobody is sharing their location with you right now.</p>}
        </section>

        <section className="card lm-card" aria-labelledby="ms-h">
          <header><MapPin size={20} aria-hidden /><h2 id="ms-h" className="t-section grow">Your location</h2></header>
          {mine.data?.length ? <ul className="lm-people">{mine.data.map(s => (
            <li key={s.id} className="lm-person">
              <MapPin size={20} aria-hidden />
              <div className="lm-lines">
                <b>{s.mode === 'live' ? 'Live location' : 'One-time location'}{s.event_title ? ` · ${s.event_title}` : ''}</b>
                <span className="t-meta">With {s.recipients.map(personName).join(', ') || 'nobody'} · until {untilText(s.expires_at)}{s.meeting_point ? ` · meet at ${s.meeting_point}` : ''}</span>
              </div>
              <div className="lm-acts"><button className="btn sm" onClick={async () => { try { await stopShare(s.id); reload(); toast('Stopped.') } catch (e) { toast(errMsg(e)) } }}>Stop</button></div>
            </li>))}</ul> : <p className="t-meta">You’re not sharing your location.</p>}
          <div className="row" style={{ gap: 8 }}>
            <button className="btn sm primary" disabled={!members.length} onClick={() => setSharing(true)}><MapPin size={16} aria-hidden /> Share my location</button>
            {(mine.data?.length ?? 0) > 1 && <button className="btn sm" onClick={async () => { try { await stopShare(); reload(); toast('Stopped everything.') } catch (e) { toast(errMsg(e)) } }}>Stop all</button>}
          </div>
        </section>

        <section className="card lm-card" aria-labelledby="tc-h">
          <header><ShieldCheck size={20} aria-hidden /><h2 id="tc-h" className="t-section grow">Trusted circle</h2></header>
          <p className="t-meta">Friends you trust with where you are. Both of you have to agree, and being friends isn’t enough on its own. Blocking someone or unfriending them removes them straight away.</p>
          {received.length > 0 && <ul className="lm-people" aria-label="Invitations to you">{received.map(e => <EntryRow key={e.id} e={e} note="Wants you in their trusted circle"
            acts={<><button className="btn sm primary" onClick={() => void act(() => circleRespond(e.id, true), `${personName(e)} is in your trusted circle.`, reload)}><Check size={16} aria-hidden /> Accept</button>
              <button className="btn sm" onClick={() => void act(() => circleRespond(e.id, false), 'Declined.', reload)}>Decline</button></>} />)}</ul>}
          {members.length ? <ul className="lm-people" aria-label="In your trusted circle">{members.map(e => <EntryRow key={e.id} e={e} note="In your trusted circle"
            acts={<button className="btn sm ghost" onClick={() => void act(() => circleLeave(e.id), `${personName(e)} is no longer in your trusted circle. Any location shares between you have stopped.`, reload)}>Remove</button>} />)}</ul>
            : <p className="t-meta">Nobody yet.</p>}
          {sent.length > 0 && <ul className="lm-people" aria-label="Invitations you sent">{sent.map(e => <EntryRow key={e.id} e={e} note="Invited · waiting for them to accept"
            acts={<button className="btn sm ghost" onClick={() => void act(() => circleLeave(e.id), 'Invitation cancelled.', reload)}>Cancel</button>} />)}</ul>}
          {uid && <AddFromFriends uid={uid} taken={new Set(entries.map(e => e.id))} onAdded={reload} />}
        </section>
      </div>
      {sharing && <ShareLocationSheet onClose={() => setSharing(false)} onStarted={reload} />}
    </>
  )
}

const act = async (fn: () => Promise<unknown>, ok: string, done: () => void) => { try { await fn(); toast(ok); done() } catch (e) { toast(errMsg(e)) } }

function Top() {
  return (
    <div className="row" style={{ alignItems: 'center', gap: 8, marginBottom: 12 }}>
      <Link to="/app/friends" className="icon-btn" aria-label="Back to friends"><ArrowLeft size={22} /></Link>
      <h1 className="t-title grow" style={{ margin: 0 }}>Trusted circle</h1>
    </div>
  )
}

function EntryRow({ e, note, acts }: { e: CircleEntry; note: string; acts: React.ReactNode }) {
  return (
    <li className="lm-person">
      <Avatar size="sm" path={e.avatar_path} name={personName(e)} />
      <div className="lm-lines"><b>{personName(e)}</b><span className="t-meta">{note}</span></div>
      <div className="lm-acts">{acts}</div>
    </li>
  )
}

function SharedRow({ s, onHide }: { s: SharedWithMe; onHide: () => void }) {
  const f = freshness(s)
  return (
    <li className="lm-person">
      <Avatar size="sm" path={s.owner.avatar_path} name={personName(s.owner)} />
      <div className="lm-lines">
        <b>{personName(s.owner)}{s.event_title ? <span className="t-meta"> · {s.event_title}</span> : null}</b>
        <span className={`lm-tag ${f.live ? 'live' : f.stale ? 'stale' : ''}`}>{f.text}{s.accuracy_m != null ? ` · ±${s.accuracy_m} m` : ''}</span>
        {s.meeting_point && <span className="t-meta">Meet at {pointLabel(s.meeting_point)}{s.meeting_point.details ? `: ${s.meeting_point.details}` : ''}</span>}
        {s.note && <span className="t-meta">“{s.note}”</span>}
        <span className="t-meta">Shared until {untilText(s.expires_at)}</span>
      </div>
      <div className="lm-acts">
        <a className="btn sm primary" href={mapsLink(s.lat, s.lng)} target="_blank" rel="noopener noreferrer"><Navigation size={16} aria-hidden /> Open on a map</a>
        {s.event_id && <Link className="btn sm" to={`/app/plans/${s.event_id}`}>Event</Link>}
        <button className="btn sm ghost" onClick={onHide} aria-label={`Hide ${personName(s.owner)}’s location`}><X size={16} aria-hidden /> Hide</button>
      </div>
    </li>
  )
}

function AddFromFriends({ uid, taken, onAdded }: { uid: string; taken: Set<string>; onAdded: () => void }) {
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => { const t = window.setTimeout(() => setDq(q), 300); return () => window.clearTimeout(t) }, [q])
  const fr = useAsync(() => friendsList(uid, { q: dq, limit: 30 }), [uid, dq])
  const list = (fr.data ?? []).filter(f => !taken.has(f.id))
  return (
    <div>
      <h3 className="t-meta" style={{ margin: '8px 0 6px' }}>Invite a friend</h3>
      <input className="input" type="search" aria-label="Search your friends" placeholder="Search your friends" value={q} onChange={e => setQ(e.target.value)} />
      {fr.loading && !fr.data ? <Spinner /> : list.length ? <ul className="lm-people" style={{ marginTop: 8 }}>{list.slice(0, 12).map(f => (
        <li key={f.id} className="lm-person">
          <Avatar size="sm" path={f.avatar_path} name={f.display_name || f.username} />
          <div className="lm-lines"><b>{f.display_name || f.username}</b><span className="t-meta">@{f.username}</span></div>
          <div className="lm-acts"><button className="btn sm" onClick={() => void act(async () => { const r = await circleInvite(f.id); if (r === 'accepted') toast(`${f.display_name || f.username} had already invited you, so you’re both in.`) }, `Invitation sent to ${f.display_name || f.username}.`, onAdded)}><UserPlus size={16} aria-hidden /> Invite</button></div>
        </li>))}</ul> : <p className="t-meta" style={{ marginTop: 8 }}>{dq ? 'No friends match.' : 'Every friend is already in or invited. Add friends first to invite more.'}</p>}
    </div>
  )
}
