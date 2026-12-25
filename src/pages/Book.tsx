import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CalendarCheck, Images, MessageCircle, ShieldCheck } from 'lucide-react'
import { useAsync, useSubmit } from '../lib/hooks'
import { useAuth } from '../auth/AuthProvider'
import { getCreator } from '../lib/creator'
import { findCreator, fmtLength, listServices, requestBooking } from '../lib/bookings'
import { money } from '../lib/tickets'
import { openSlots } from '../lib/network'
import { chatWith } from '../lib/collab'
import { PlaceInput } from '../components/PlaceInput'
import { Avatar, Empty, ErrorState, Field, Spinner, errMsg, toast } from '../ui'
import './book.css'

const BRIEFS = [
  ['Occasion', 'The occasion: '], ['Audience', 'Who it’s for and how many: '], ['Style', 'The style or mood I’m after: '], ['Budget', 'My budget is: '],
] as const

/** Book a creator in four steps: what, when, where, the brief. The request goes only when every step is filled in.
 *  Nothing is charged here: the creator accepts first, then you pay inside the booking. */
export default function Book() {
  const { username } = useParams()
  const nav = useNavigate()
  const { uid } = useAuth()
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
  const first = p.display_name.split(' ')[0]

  const start = date && time ? new Date(`${date}T${time}`) : null
  const soon = Boolean(start && !Number.isNaN(start.getTime()) && start.getTime() < Date.now() + 2 * 3600_000)
  const mins = chosen ? null : Math.round(Number(hours) * 60)
  const missing = [
    !service && 'a service',
    (!start || Number.isNaN(start.getTime()) || soon) && 'a date and time',
    !chosen && !(Number.isFinite(mins) && mins! >= 15 && mins! <= 1440) && 'how long',
    location.trim().length < 2 && 'where',
    message.trim().length < 10 && 'what you need',
  ].filter(Boolean) as string[]

  const send = () => submit(async () => {
    if (missing.length || !start) return
    try { const id = await requestBooking(p.id, chosen?.id ?? null, start.toISOString(), mins, location.trim(), message); toast('Request sent'); nav(`/app/bookings/${id}`, { replace: true }) } catch (e) { toast(errMsg(e)) }
  })
  const ask = async () => {
    try { nav(await chatWith(uid!, p.id, `Hi ${first}, I’m thinking of booking ${chosen ? `“${chosen.title}”` : 'you'} and have a question first: `)) } catch (e) { toast(errMsg(e)) }
  }
  const price = chosen ? (chosen.price_cents == null ? 'Price on request' : money(chosen.price_cents)) : 'Custom quote'

  return (
    <div className="bk">
      <header className="bk-hero">
        <Avatar size="lg" path={p.avatar_path} uid={p.id} name={p.display_name} />
        <div className="grow" style={{ minWidth: 0 }}>
          <h1 className="t-title">Book {p.display_name}</h1>
          <Link to={`/app/u/${p.username}`} className="t-meta">@{p.username} · view profile</Link>
        </div>
      </header>
      <div className="bk-quick">
        <Link className="btn sm" to={`/app/u/${p.username}?tab=work`}><Images size={16} aria-hidden /> See their work</Link>
        <button type="button" className="btn sm" onClick={() => void ask()}><MessageCircle size={16} aria-hidden /> Ask a question first</button>
      </div>

      <fieldset className="bk-step">
        <legend><i aria-hidden>1</i> What would you like to book?</legend>
        <div className="bk-services" role="radiogroup" aria-label="Service">
          {services.map(s => (
            <label key={s.id} className={`bk-svc${service === s.id ? ' on' : ''}`}>
              <input type="radio" name="svc" checked={service === s.id} onChange={() => setService(s.id)} />
              <b className="clamp-2">{s.title}</b>
              {s.description && <span className="clamp-2">{s.description}</span>}
              <span className="bk-svc-foot"><strong>{s.price_cents == null ? 'On request' : money(s.price_cents)}</strong><small>{fmtLength(s.duration_minutes)}</small></span>
            </label>))}
          <label className={`bk-svc${service === 'custom' ? ' on' : ''}`}>
            <input type="radio" name="svc" checked={service === 'custom'} onChange={() => setService('custom')} />
            <b>Something else</b><span>Describe it and {first} sets a price</span><span className="bk-svc-foot"><strong>Custom quote</strong></span>
          </label>
        </div>
      </fieldset>

      <fieldset className="bk-step">
        <legend><i aria-hidden>2</i> When?</legend>
        {slots.data && slots.data.length > 0 && (
          <div className="bk-slots book-slots" aria-label={`Open times from ${p.display_name}’s booking hours`} role="group">
            {slots.data.slice(0, 18).map(t => {
              const x = new Date(t), dd = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`, tt = `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`
              const on = date === dd && time === tt
              return <button key={t} type="button" className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => { setDate(dd); setTime(tt) }}>
                {x.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · {tt}</button>
            })}
          </div>)}
        <div className="bk-when">
          <Field id="bk-d" label="Date"><input id="bk-d" type="date" className="input" required value={date} min={new Date().toISOString().slice(0, 10)} onChange={e => setDate(e.target.value)} /></Field>
          <Field id="bk-t" label="Start time"><input id="bk-t" type="time" className="input" required value={time} onChange={e => setTime(e.target.value)} /></Field>
          {!chosen && <Field id="bk-h" label="Hours"><input id="bk-h" className="input" inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} /></Field>}
        </div>
        {soon && <p className="error" role="alert">Pick a time at least 2 hours from now.</p>}
      </fieldset>

      <fieldset className="bk-step">
        <legend><i aria-hidden>3</i> Where?</legend>
        <div className="bk-chips"><button type="button" className="chip" aria-pressed={location === 'Online'} onClick={() => setLocation('Online')}>Online</button>
          <button type="button" className="chip" aria-pressed={location === `${first}’s studio`} onClick={() => setLocation(`${first}’s studio`)}>{first}’s studio</button></div>
        <label className="sr-only" htmlFor="bk-l">Where</label>
        <PlaceInput id="bk-l" value={location} onChange={setLocation} placeholder="Start typing a venue, address or city" />
      </fieldset>

      <fieldset className="bk-step">
        <legend><i aria-hidden>4</i> The brief</legend>
        <div className="bk-chips">{BRIEFS.map(([label, line]) => <button key={label} type="button" className="chip" disabled={message.includes(line)} onClick={() => setMessage(m => `${m}${m && !m.endsWith('\n') ? '\n' : ''}${line}`)}>+ {label}</button>)}</div>
        <Field id="bk-m" label="What do you need?" hint={`${message.length}/2000`}><textarea id="bk-m" className="input" rows={4} required maxLength={2000} value={message} onChange={e => setMessage(e.target.value)} /></Field>
      </fieldset>

      <ol className="bk-how" aria-label="How it works">
        <li><CalendarCheck size={16} aria-hidden /><b>Request</b><span>Nothing is charged now.</span></li>
        <li><MessageCircle size={16} aria-hidden /><b>{first} accepts</b><span>and confirms the price.</span></li>
        <li><ShieldCheck size={16} aria-hidden /><b>Pay securely</b><span>PayFast or Ozow. VYBE holds it until the work is done.</span></li>
      </ol>

      <div className="bk-bar">
        <div><b>{price}</b><small role="status">{missing.length ? `Still needed: ${missing.join(', ')}` : 'Ready to send'}</small></div>
        <button type="button" className="btn primary" disabled={busy || missing.length > 0} onClick={() => void send()}>Send booking request</button>
      </div>
    </div>
  )
}
