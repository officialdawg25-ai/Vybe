import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Clapperboard, Play, Plus, Radio, Ticket } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/hooks'
import { formatEventTime } from '../../lib/format'
import { acceptLegal, legalPending } from '../../lib/legal'
import { BROADCAST_OFF, STATUS_LABEL, cancelBroadcast, createBroadcast, listBroadcasts, type BroadcastItem } from '../../lib/broadcast'
import { Field, Sheet, Spinner, errMsg, toast } from '../../ui'
import { CostEstimate } from './CostEstimate'
import './broadcast.css'

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** The event page: its broadcasts and what this member can do with each (watch, replay, or which ticket they need). */
export function BroadcastCard({ eventId, reloadKey }: { eventId: string; reloadKey?: unknown }) {
  const list = useAsync(() => listBroadcasts(eventId).catch(e => { if ((e as Error).message === BROADCAST_OFF) return [] as BroadcastItem[]; throw e }), [eventId, reloadKey])
  if (!list.data?.length) return null
  return (
    <section className="card bc-event" aria-labelledby="bc-event-h" style={{ marginBottom: 16 }}>
      <h2 id="bc-event-h" className="t-section"><Radio size={18} aria-hidden /> Broadcast</h2>
      <ul>{list.data.map(b => <li key={b.id}><Row b={b} /></li>)}</ul>
    </section>
  )
}

function Row({ b }: { b: BroadcastItem }) {
  const live = b.status === 'live' || b.status === 'interrupted'
  const when = b.status === 'ended' ? (b.replay && b.replay_until ? `Replay until ${formatEventTime(b.replay_until, tz())}` : 'Ended')
    : live ? STATUS_LABEL[b.status] : b.scheduled_start ? formatEventTime(b.scheduled_start, tz()) : 'Time to be confirmed'
  const can = Boolean(b.entitlement)
  return (
    <div className="bc-row">
      <span className={`bc-dot${live ? ' on' : ''}`} aria-hidden />
      <span className="grow"><b>{b.title}</b><span className="t-meta">{when}{b.access === 'public' ? ' · free to watch' : ''}</span></span>
      {b.entitlement === 'manager' && <Link className="btn sm" to={`/app/broadcast/${b.id}/control`}>Control room</Link>}
      {can && b.status !== 'ended' && <Link className={`btn sm${live ? ' primary' : ''}`} to={`/app/broadcast/${b.id}`}><Play size={15} aria-hidden /> {live ? 'Watch' : 'Open'}</Link>}
      {can && b.status === 'ended' && b.replay && <Link className="btn sm primary" to={`/app/broadcast/${b.id}`}><Clapperboard size={15} aria-hidden /> Replay</Link>}
      {!can && b.status !== 'ended' && <a className="btn sm" href="#tickets-anchor"><Ticket size={15} aria-hidden /> Get a ticket to watch</a>}
      {!can && b.status === 'ended' && <span className="t-meta">Ticket holders only</span>}
    </div>
  )
}

/** Console → Broadcast: the organiser's broadcasts, and setting up a new one (after agreeing to the broadcast terms). */
export function BroadcastTab({ eventId }: { eventId: string }) {
  const list = useAsync(() => listBroadcasts(eventId), [eventId])
  const [creating, setCreating] = useState(false)
  if (list.loading) return <Spinner />
  if (list.error === BROADCAST_OFF) return <p className="t-support">Broadcasting isn’t available on this server yet.</p>
  if (list.error) return <p className="error" role="alert">{list.error}</p>
  const items = list.data ?? []
  return (
    <div className="bc-tab">
      <p className="t-support">Broadcast your event to people who can’t be there: stream from OBS, vMix, a phone or a production desk, and sell
        <b> Venue + broadcast</b> or <b>Watch online</b> tickets in the Tickets tab. VYBE delivers the video and checks every viewer’s ticket.</p>
      {!items.length ? <p className="t-meta">No broadcast yet.</p> : <ul className="bc-list">{items.map(b => (
        <li key={b.id} className="bc-row">
          <span className={`bc-dot${b.status === 'live' ? ' on' : ''}`} aria-hidden />
          <span className="grow"><b>{b.title}</b><span className="t-meta">{STATUS_LABEL[b.status]}{b.record ? ` · replay ${b.replay_days} days` : ' · not recorded'}</span></span>
          <Link className="btn sm primary" to={`/app/broadcast/${b.id}/control`}>Control room</Link>
          {['setup', 'ready'].includes(b.status) && <button type="button" className="btn sm ghost" onClick={async () => {
            if (!confirm(`Cancel “${b.title}”?`)) return
            try { await cancelBroadcast(b.id); list.reload(); toast('Broadcast cancelled') } catch (e) { toast(errMsg(e)) }
          }}>Cancel</button>}
        </li>))}</ul>}
      {items.length < 4 && <button type="button" className="btn" onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> {items.length ? 'Add another stage' : 'Set up a broadcast'}</button>}
      {creating && <NewBroadcast eventId={eventId} first={!items.length} onClose={made => { setCreating(false); if (made) list.reload() }} />}
    </div>
  )
}

function NewBroadcast({ eventId, first, onClose }: { eventId: string; first: boolean; onClose: (made?: boolean) => void }) {
  const { uid } = useAuth()
  const [title, setTitle] = useState(first ? 'Main stage' : '')
  const [access, setAccess] = useState<'tickets' | 'public'>('tickets')
  const [record, setRecord] = useState(true)
  const [days, setDays] = useState('7')
  const [agreed, setAgreed] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setErr('')
    if (title.trim().length < 2) return setErr('Name the broadcast (e.g. Main stage).')
    if (!agreed) return setErr('Agree to the Event Broadcast Terms first.')
    setBusy(true)
    try {
      const pending = await legalPending(uid!, ['broadcasts'])
      if (pending.length) await acceptLegal(uid!, pending, 'broadcast-setup')
      await createBroadcast(eventId, { title: title.trim(), access, record, replay_days: record ? Math.min(30, Number(days) || 0) : 0 })
      toast('Broadcast set up. Open the control room to connect your encoder.')
      onClose(true)
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet title="Set up a broadcast" onClose={() => onClose()}>
      <Field id="nb-title" label="Name"><input id="nb-title" className="input" value={title} maxLength={80} placeholder="Main stage" onChange={e => setTitle(e.target.value)} /></Field>
      <Field id="nb-access" label="Who can watch"><select id="nb-access" className="select" value={access} onChange={e => setAccess(e.target.value as 'tickets' | 'public')}>
        <option value="tickets">Ticket holders</option>
        <option value="public">Anyone on VYBE, free</option></select></Field>
      <label className="row" style={{ gap: 8, margin: '8px 0' }}><input type="checkbox" checked={record} onChange={e => setRecord(e.target.checked)} /><span>Record it for replay</span></label>
      {record && <Field id="nb-days" label="Replay for (days)" hint="0 to 30"><input id="nb-days" className="input" inputMode="numeric" value={days} onChange={e => setDays(e.target.value.replace(/\D/g, '').slice(0, 2))} /></Field>}
      <CostEstimate eventId={eventId} free={access === 'public'} />
      <ul className="bc-points">
        <li>You must have the rights to broadcast everything in it: performers, the venue, and music (for example through SAMRO and the labels).</li>
        <li>Online-only tickets carry a small delivery charge from your share. Everything else costs the usual commission only.</li>
        <li>If a broadcast you sold online-only tickets for doesn’t happen, those buyers are refunded.</li>
      </ul>
      <label className="row" style={{ gap: 8, margin: '8px 0', alignItems: 'flex-start' }}><input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} />
        <span>I agree to the <a href="/legal/broadcasts" target="_blank" rel="noopener">Event Broadcast Terms</a>.</span></label>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button type="button" className="btn" onClick={() => onClose()}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy} onClick={save}>Set up</button></div>
    </Sheet>
  )
}
