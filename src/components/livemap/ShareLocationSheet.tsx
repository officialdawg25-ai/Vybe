import { useState } from 'react'
import { Link } from 'react-router-dom'
import { MapPin } from 'lucide-react'
import { useAsync } from '../../lib/hooks'
import { currentFix, myCircle, pointLabel, personName, startShare, type MeetingPoint } from '../../lib/livemap'
import { Avatar, Empty, Field, Sheet, Spinner, errMsg, toast } from '../../ui'
import './livemap.css'

const ONCE = [{ m: 15, l: '15 min' }, { m: 60, l: '1 hour' }, { m: 240, l: '4 hours' }]
const LIVE = [{ m: 15, l: '15 min' }, { m: 60, l: '1 hour' }, { m: 120, l: '2 hours' }, { m: 240, l: '4 hours' }, { m: 480, l: '8 hours' }]

/**
 * Share my location: explicit people (trusted circle only), once or live, always for a set time. Nothing is read from
 * the device until "Share" is tapped, and the person can stop at any time from the bar at the top of the screen.
 */
export default function ShareLocationSheet({ eventId, points = [], onClose, onStarted }: { eventId?: string | null; points?: MeetingPoint[]; onClose: () => void; onStarted?: () => void }) {
  const circle = useAsync(myCircle, [])
  const members = (circle.data ?? []).filter(c => c.state === 'member')
  const [to, setTo] = useState<Set<string>>(new Set())
  const [mode, setMode] = useState<'once' | 'live'>('once')
  const [minutes, setMinutes] = useState(60)
  const [point, setPoint] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const durations = mode === 'once' ? ONCE : LIVE
  const toggle = (id: string) => setTo(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })

  const go = async () => {
    setErr(null); setBusy(true)
    try {
      const fix = await currentFix()
      await startShare({ mode, to: [...to], minutes, fix, eventId: eventId ?? null, meetingPoint: point || null, note: note.trim() || null })
      const who = to.size === 1 ? personName(members.find(m => to.has(m.id))!) : `${to.size} people`
      toast(fix.accuracy != null && fix.accuracy > 100
        ? `Shared with ${who}. Your phone is only accurate to about ${fix.accuracy} m here, so a meeting point helps.`
        : `Shared with ${who}${mode === 'live' ? '. It updates while VYBE is open.' : '.'}`)
      onStarted?.(); onClose()
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet title="Share my location" onClose={onClose}>
      {circle.loading && !circle.data ? <Spinner /> : circle.error ? <p className="notice err" role="alert">{circle.error}</p> : !members.length ? (
        <Empty title="Your trusted circle is empty" action={<Link className="btn primary" to="/app/find" onClick={onClose}>Build your trusted circle</Link>}>
          Only friends who have accepted your invitation to your trusted circle can ever see your location.
        </Empty>
      ) : (
        <div className="lm-form">
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="lm-legend">Who can see it</legend>
            <ul className="lm-pick">{members.map(m => (
              <li key={m.id}><label><input type="checkbox" checked={to.has(m.id)} onChange={() => toggle(m.id)} /><Avatar size="sm" path={m.avatar_path} name={personName(m)} /><span className="grow lm-pname">{personName(m)}</span></label></li>
            ))}</ul>
          </fieldset>
          <div>
            <span className="t-meta" id="lm-mode">How</span>
            <div className="lm-seg" role="radiogroup" aria-labelledby="lm-mode" style={{ marginTop: 6 }}>
              <button type="button" role="radio" aria-checked={mode === 'once'} className={`chip${mode === 'once' ? ' on' : ''}`} onClick={() => { setMode('once'); setMinutes(60) }}>Once, where I am now</button>
              <button type="button" role="radio" aria-checked={mode === 'live'} className={`chip${mode === 'live' ? ' on' : ''}`} onClick={() => { setMode('live'); setMinutes(60) }}>Live while VYBE is open</button>
            </div>
          </div>
          <div>
            <span className="t-meta" id="lm-for">{mode === 'once' ? 'They can see it for' : 'Stop sharing after'}</span>
            <div className="lm-seg" role="radiogroup" aria-labelledby="lm-for" style={{ marginTop: 6 }}>
              {durations.map(d => <button key={d.m} type="button" role="radio" aria-checked={minutes === d.m} className={`chip${minutes === d.m ? ' on' : ''}`} onClick={() => setMinutes(d.m)}>{d.l}</button>)}
            </div>
          </div>
          {points.length > 0 && <Field id="lm-point" label="Meet me at (optional)">
            <select id="lm-point" className="input" value={point} onChange={e => setPoint(e.target.value)}>
              <option value="">No meeting point</option>
              {points.map(p => <option key={p.id} value={p.id}>{pointLabel(p)}</option>)}
            </select>
          </Field>}
          <Field id="lm-note" label="A short note (optional)"><input id="lm-note" className="input" maxLength={80} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. By the blue flag" /></Field>
          <p className="lm-note">{mode === 'live'
            ? 'Your location updates only while VYBE is open on your screen. It stops when the time is up or when you tap Stop. Organisers never see it.'
            : 'One reading of where you are now. It disappears when the time is up or when you stop it. Organisers never see it.'}</p>
          {err && <p className="notice err" role="alert">{err}</p>}
          <button className="btn primary" disabled={busy || !to.size} onClick={() => void go()}><MapPin size={18} aria-hidden /> {busy ? 'Finding you…' : to.size ? `Share with ${to.size}` : 'Choose who can see it'}</button>
        </div>
      )}
    </Sheet>
  )
}
