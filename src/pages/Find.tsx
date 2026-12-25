import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Check, MapPin, Navigation, ShieldCheck, UserPlus, Users, X } from 'lucide-react'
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

  const empty = !members.length && !received.length && !sent.length && !withMe.data?.length
  const invite = uid && <AddFromFriends uid={uid} taken={new Set(entries.map(e => e.id))} onAdded={reload} />

  return (
    <>
      <Top />
      <div className="stack">
        <Intro first={empty} />

        {received.length > 0 && <section className="card lm-card" aria-labelledby="inv-h">
          <header><ShieldCheck size={20} aria-hidden /><h2 id="inv-h" className="t-section grow">Invitations for you</h2></header>
          <p className="t-meta">Accepting lets you share locations with each other whenever either of you chooses. Nothing is shared just by accepting.</p>
          <ul className="lm-people" aria-label="Invitations to you">{received.map(e => <EntryRow key={e.id} e={e} note="Wants you in their trusted circle"
            acts={<><button className="btn sm primary" onClick={() => void act(() => circleRespond(e.id, true), `${personName(e)} is in your trusted circle.`, reload)}><Check size={16} aria-hidden /> Accept</button>
              <button className="btn sm" onClick={() => void act(() => circleRespond(e.id, false), 'Declined.', reload)}>Decline</button></>} />)}</ul>
        </section>}

        {empty ? <section className="card lm-card" id="lm-invite" aria-labelledby="first-h">
          <header><UserPlus size={20} aria-hidden /><h2 id="first-h" className="t-section grow">Start with one friend</h2></header>
          <p className="t-meta">Pick someone you’d meet up with at an event. They get an invitation, and you’re connected once they accept.</p>
          {invite}
        </section> : <>
          <section className="card lm-card" aria-labelledby="sw-h">
            <header><Navigation size={20} aria-hidden /><h2 id="sw-h" className="t-section grow">Shared with you</h2></header>
            {withMe.data?.length ? <ul className="lm-people">{withMe.data.map(s => <SharedRow key={s.id} s={s} onHide={async () => { try { await hideShare(s.id); reload() } catch (e) { toast(errMsg(e)) } }} />)}</ul>
              : <p className="t-meta">When someone in your circle shares where they are, they appear here with a link to open it on a map.</p>}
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
              </li>))}</ul>
              : <p className="t-meta">{members.length ? 'Not shared with anyone. Share it when you’re heading out, so your people can find you.' : 'Once a friend accepts your invitation, you can share where you are with them.'}</p>}
            <div className="row" style={{ gap: 8 }}>
              <button className="btn sm primary" disabled={!members.length} onClick={() => setSharing(true)}><MapPin size={16} aria-hidden /> Share my location</button>
              {(mine.data?.length ?? 0) > 1 && <button className="btn sm" onClick={async () => { try { await stopShare(); reload(); toast('Stopped everything.') } catch (e) { toast(errMsg(e)) } }}>Stop all</button>}
            </div>
          </section>

          <section className="card lm-card" id="lm-invite" aria-labelledby="tc-h">
            <header><Users size={20} aria-hidden /><h2 id="tc-h" className="t-section grow">Your trusted circle</h2><span className="t-meta">{members.length}</span></header>
            {members.length ? <ul className="lm-people" aria-label="In your trusted circle">{members.map(e => <EntryRow key={e.id} e={e} note="Can see where you are only when you share it"
              acts={<button className="btn sm ghost" onClick={() => void act(() => circleLeave(e.id), `${personName(e)} is no longer in your trusted circle. Any location shares between you have stopped.`, reload)}>Remove</button>} />)}</ul>
              : <p className="t-meta">Nobody has accepted yet.</p>}
            {sent.length > 0 && <ul className="lm-people" aria-label="Invitations you sent">{sent.map(e => <EntryRow key={e.id} e={e} note="Invited · waiting for them to accept"
              acts={<button className="btn sm ghost" onClick={() => void act(() => circleLeave(e.id), 'Invitation cancelled.', reload)}>Cancel</button>} />)}</ul>}
            {invite}
          </section>
        </>}
      </div>
      {sharing && <ShareLocationSheet onClose={() => setSharing(false)} onStarted={reload} />}
    </>
  )
}

const act = async (fn: () => Promise<unknown>, ok: string, done: () => void) => { try { await fn(); toast(ok); done() } catch (e) { toast(errMsg(e)) } }

/** What the trusted circle is for, in plain words, before any list. */
function Intro({ first }: { first: boolean }) {
  return (
    <section className="card lm-intro" aria-labelledby="lm-intro-h">
      <h2 id="lm-intro-h" className="lm-intro-title">Find your people, even in a crowd.</h2>
      <p className="lm-intro-lead">Your trusted circle is the few friends you’d tell where you are. At a busy event, share your location with them for a few hours, see who’s on the way or already there, and meet up without a string of “where are you?” messages.</p>
      <ol className="lm-steps">
        <li><UserPlus size={18} aria-hidden /><span><b>Invite</b> friends you trust. They join only if they accept.</span></li>
        <li><MapPin size={18} aria-hidden /><span><b>Share</b> when you choose: once, or live while VYBE is open, for up to 8 hours.</span></li>
        <li><ShieldCheck size={18} aria-hidden /><span><b>Stay in control.</b> Stop any time, and it ends by itself when the time is up.</span></li>
      </ol>
      <p className="t-meta">Nobody sees where you are unless you share it with them. Being friends isn’t enough, and blocking or unfriending someone removes them straight away.</p>
      {first && <a className="btn primary lm-intro-cta" href="#lm-invite"><UserPlus size={18} aria-hidden /> Invite your first friend</a>}
    </section>
  )
}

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
