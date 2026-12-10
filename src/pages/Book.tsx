import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CalendarCheck } from 'lucide-react'
import { useAsync, useSubmit } from '../lib/hooks'
import { getCreator } from '../lib/creator'
import { findCreator, fmtLength, listServices, requestBooking } from '../lib/bookings'
import { money } from '../lib/tickets'
import { openSlots } from '../lib/network'
import { Avatar, Empty, ErrorState, Field, Spinner, errMsg, toast } from '../ui'

/** Book a creator: pick a service (or ask for something custom), a time and say what you need. Nothing is charged here:
 *  the creator accepts first, then you pay inside the booking. */
export default function Book() {
  const { username } = useParams()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const d = useAsync(async () => {
    const p = await findCreator(username!)
    if (!p) return null
    const [c, services] = await Promise.all([getCreator(p.id), listServices(p.id)])
    return { p, c, services: services.filter(s => s.active) }
  }, [username])
  const [service, setService] = useState<string | 'custom' | null>(null)
  const [date, setDate] = useState(''), [time, setTime] = useState('')
  const [hours, setHours] = useState('2')
  const [location, setLocation] = useState('')
  const [message, setMessage] = useState('')
  const [busy, submit] = useSubmit()
  const chosenMins = d.data?.services.find(s => s.id === service)?.duration_minutes ?? Math.round(Number(hours) * 60)
  const slots = useAsync(async () => (d.data?.p && service != null && chosenMins >= 15 && chosenMins <= 1440 ? openSlots(d.data.p.id, chosenMins, 21) : null), [d.data?.p?.id, service, chosenMins])
  useEffect(() => { if (d.data?.p) document.title = `Book ${d.data.p.display_name} · VYBE` }, [d.data])
  useEffect(() => { if (d.data && service == null) { const pick = params.get('service'); setService(d.data.services.find(x => x.id === pick)?.id ?? d.data.services[0]?.id ?? 'custom') } }, [d.data, service, params])

  if (d.loading) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data || !d.data.c || !d.data.c.open_to.includes('bookings')) return <Empty title="Not taking bookings">This creator isn’t taking bookings on VYBE right now.</Empty>
  const { p, services } = d.data
  const chosen = services.find(s => s.id === service)

  const send = () => submit(async () => {
    if (!date || !time) return toast('Pick a date and time')
    const start = new Date(`${date}T${time}`)
    if (Number.isNaN(start.getTime()) || start.getTime() < Date.now() + 2 * 3600_000) return toast('Pick a time at least 2 hours from now')
    const mins = chosen ? null : Math.round(Number(hours) * 60)
    if (!chosen && (!Number.isFinite(mins) || mins! < 15 || mins! > 1440)) return toast('How long do you need? (15 minutes to 24 hours)')
    if (message.trim().length < 10) return toast('Tell the creator what you need')
    try { const id = await requestBooking(p.id, chosen?.id ?? null, start.toISOString(), mins, location, message); toast('Request sent'); nav(`/app/bookings/${id}`, { replace: true }) } catch (e) { toast(errMsg(e)) }
  })

  return (
    <div className="stack book" style={{ gap: 16 }}>
      <header className="row" style={{ gap: 12 }}>
        <Avatar size="lg" path={p.avatar_path} name={p.display_name} />
        <div className="grow" style={{ minWidth: 0 }}>
          <h1 className="t-title">Book {p.display_name}</h1>
          <Link to={`/app/u/${p.username}?tab=work`} className="t-meta">@{p.username} · view creator page</Link>
        </div>
      </header>

      <fieldset className="hq-fieldset stack" style={{ gap: 8 }}>
        <legend className="t-section">What would you like to book?</legend>
        <div className="book-services" role="radiogroup" aria-label="Service">
          {services.map(s => (
            <label key={s.id} className={`card book-svc${service === s.id ? ' on' : ''}`}>
              <input type="radio" name="svc" checked={service === s.id} onChange={() => setService(s.id)} />
              <span className="t-name">{s.title}</span>
              <span className="t-meta">{fmtLength(s.duration_minutes)} · {s.price_cents == null ? 'Price on request' : money(s.price_cents)}</span>
              {s.description && <span className="t-support clamp-2">{s.description}</span>}
            </label>))}
          <label className={`card book-svc${service === 'custom' ? ' on' : ''}`}>
            <input type="radio" name="svc" checked={service === 'custom'} onChange={() => setService('custom')} />
            <span className="t-name">Something else</span><span className="t-meta">Describe it; the creator sets a price</span>
          </label>
        </div>
      </fieldset>

      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <Field id="bk-d" label="Date"><input id="bk-d" type="date" className="input" value={date} min={new Date().toISOString().slice(0, 10)} onChange={e => setDate(e.target.value)} /></Field>
        <Field id="bk-t" label="Start time"><input id="bk-t" type="time" className="input" value={time} onChange={e => setTime(e.target.value)} /></Field>
        {!chosen && <Field id="bk-h" label="Hours"><input id="bk-h" className="input" inputMode="decimal" style={{ maxWidth: 90 }} value={hours} onChange={e => setHours(e.target.value)} /></Field>}
      </div>
      {slots.data && slots.data.length > 0 && (
        <div className="stack book-slots" style={{ gap: 6 }}>
          <span className="t-meta">Open times from {p.display_name}’s booking hours</span>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {slots.data.slice(0, 18).map(t => {
              const x = new Date(t), dd = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`, tt = `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`
              const on = date === dd && time === tt
              return <button key={t} type="button" className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => { setDate(dd); setTime(tt) }}>
                {x.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · {tt}</button>
            })}
          </div>
        </div>)}
      <Field id="bk-l" label="Where (optional)"><input id="bk-l" className="input" maxLength={200} value={location} onChange={e => setLocation(e.target.value)} placeholder="Venue, city or “online”" /></Field>
      <Field id="bk-m" label="What do you need?" hint={`${message.length}/2000`}><textarea id="bk-m" className="input" rows={4} maxLength={2000} value={message} onChange={e => setMessage(e.target.value)} /></Field>

      <div className="card stack book-how" style={{ gap: 4 }}>
        <span className="t-name"><CalendarCheck size={16} aria-hidden /> How it works</span>
        <span className="t-support">You’re not charged now. {p.display_name} accepts and confirms the price, then you pay securely in the app with PayFast or Ozow. The payment is held by VYBE and released to the creator after the booking. If they cancel, you get a full refund.</span>
      </div>
      <button className="btn primary book-send" disabled={busy} onClick={send}>Send booking request</button>
    </div>
  )
}
