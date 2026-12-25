import { useState } from 'react'
import { LocateFixed, MapPin, Trash2 } from 'lucide-react'
import { useAsync } from '../../lib/hooks'
import { LIVEMAP_OFF, MEETING_KINDS, currentFix, deleteMeetingPoint, kindLabel, meetingPoints, saveMeetingPoint, type MeetingKind } from '../../lib/livemap'
import { Field, Spinner, errMsg, toast } from '../../ui'
import './livemap.css'

/** Organisers name the places guests can meet: Main stage, VIP area, Food court, Entrance, Parking... A pin is optional
 *  (stand at the spot and tap "Use where I'm standing"); a clear name and a line of directions work even without GPS. */
export default function MeetingPointsEditor({ eventId }: { eventId: string }) {
  const list = useAsync(() => meetingPoints(eventId), [eventId])
  const [name, setName] = useState('')
  const [kind, setKind] = useState<MeetingKind>('main_stage')
  const [details, setDetails] = useState('')
  const [pin, setPin] = useState<{ lat: number; lng: number; accuracy: number | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const add = async () => {
    setErr(null); setBusy(true)
    try {
      await saveMeetingPoint(eventId, { name: name || kindLabel(kind), kind, details, lat: pin?.lat ?? null, lng: pin?.lng ?? null, sort: list.data?.length ?? 0 })
      setName(''); setDetails(''); setPin(null); list.reload(); toast('Meeting point added. Guests see it on the event page.')
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  const locate = async () => {
    setErr(null)
    try { const f = await currentFix(); setPin({ lat: +f.lat.toFixed(5), lng: +f.lng.toFixed(5), accuracy: f.accuracy }) } catch (e) { setErr(errMsg(e)) }
  }
  const remove = async (id: string) => { try { await deleteMeetingPoint(id); list.reload() } catch (e) { toast(errMsg(e)) } }

  return (
    <div className="lm-form" aria-labelledby="mp-h">
      <h3 id="mp-h" className="ec-sub">Meeting points</h3>
      <p className="t-meta">Help guests find each other. They show on the event page, and people can tell their trusted circle “meet me at…”. Up to 30.</p>
      {list.loading && !list.data ? <Spinner /> : <ul className="lm-points">{(list.data ?? []).map(p => (
        <li key={p.id}><MapPin size={16} aria-hidden style={{ marginTop: 2, flex: 'none' }} />
          <span className="grow"><b>{p.name}</b> <span className="t-meta">· {kindLabel(p.kind)}{p.lat != null ? ' · pinned' : ''}</span>{p.details && <span className="t-meta" style={{ display: 'block' }}>{p.details}</span>}</span>
          <button className="icon-btn" aria-label={`Remove ${p.name}`} onClick={() => void remove(p.id)}><Trash2 size={16} /></button>
        </li>))}</ul>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Field id="mp-kind" label="Kind"><select id="mp-kind" className="input" value={kind} onChange={e => setKind(e.target.value as MeetingKind)}>{MEETING_KINDS.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}</select></Field>
        <Field id="mp-name" label="Name"><input id="mp-name" className="input" maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder={kindLabel(kind)} /></Field>
      </div>
      <Field id="mp-details" label="How to find it (optional)"><input id="mp-details" className="input" maxLength={200} value={details} onChange={e => setDetails(e.target.value)} placeholder="e.g. Left of the sound desk, under the red flags" /></Field>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn sm" onClick={() => void locate()}><LocateFixed size={16} aria-hidden /> {pin ? `Pinned (±${pin.accuracy ?? '?'} m)` : 'Use where I’m standing'}</button>
        {pin && <button type="button" className="btn sm ghost" onClick={() => setPin(null)}>Remove pin</button>}
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void add()}>Add meeting point</button>
      </div>
      {err && <p className="notice err" role="alert">{err === LIVEMAP_OFF ? 'Meeting points arrive with database update 126.' : err}</p>}
    </div>
  )
}
