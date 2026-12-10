import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Trash2 } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { getCreator, saveCreator } from '../lib/creator'
import { STATUS_LABEL, addService, fmtLength, fmtWhen, listServices, myBookings, removeService, updateService, type Service } from '../lib/bookings'
import { centsFromRand, myCommercialTerms, pct } from '../lib/commercial'
import { money } from '../lib/tickets'
import { ErrorState, Field, Spinner, errMsg, toast } from '../ui'
import { WEEKDAYS, addHours, minToTime, myHours, removeHours, timeToMin } from '../lib/network'

/** Creator HQ → Bookings: switch bookings on, list what you offer, and see requests waiting for you. */
export function CreatorBookings() {
  const { uid } = useAuth()
  const d = useAsync(async () => {
    const [c, services, bookings, terms] = await Promise.all([getCreator(uid!), listServices(uid!), myBookings(), myCommercialTerms()])
    return { c: c!, services, bookings: bookings.filter(b => b.creator === uid), terms }
  }, [uid])
  const [busy, submit] = useSubmit()
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { c, services, bookings, terms } = d.data!
  const on = c.open_to.includes('bookings')
  const toggle = () => submit(async () => {
    try { await saveCreator(uid!, { ...c, open_to: on ? c.open_to.filter(x => x !== 'bookings') : [...c.open_to, 'bookings'] }); toast(on ? 'Bookings turned off' : 'Bookings turned on'); d.reload() } catch (e) { toast(errMsg(e)) }
  })
  const waiting = bookings.filter(b => b.status === 'requested')
  const upcoming = bookings.filter(b => b.status === 'confirmed' || b.status === 'awaiting_payment')
  const rate = terms.rates.booking
  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="card stack" style={{ gap: 8 }} aria-labelledby="cb-on">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <h2 id="cb-on" className="t-section grow">Bookings are {on ? 'on' : 'off'}</h2>
          <button className={`btn${on ? '' : ' primary'}`} disabled={busy} onClick={toggle}>{on ? 'Turn off' : 'Turn on bookings'}</button>
        </div>
        <p className="t-support">{on ? 'A Book button shows on your profile. ' : 'Turn on to show a Book button on your profile. '}
          Clients pay inside VYBE; you keep {rate == null ? 'your share' : pct(10000 - rate)} after VYBE’s {pct(rate)} commission on your plan, paid out from Earnings after the booking.</p>
      </section>

      {waiting.length > 0 && <BookingList title={`Waiting for your answer (${waiting.length})`} rows={waiting} />}
      {upcoming.length > 0 && <BookingList title="Upcoming" rows={upcoming} />}
      <Link className="btn" to="/app/bookings">All bookings</Link>

      <Services services={services} reload={d.reload} />
      <BookingHours />
    </div>
  )
}

function BookingList({ title, rows }: { title: string; rows: Awaited<ReturnType<typeof myBookings>> }) {
  return (
    <section className="stack" style={{ gap: 8 }} aria-label={title}>
      <h2 className="t-section">{title}</h2>
      <ul className="list">{rows.map(b => (
        <li key={b.id} className="item"><Link to={`/app/bookings/${b.id}`} className="stack" style={{ gap: 2 }}>
          <span className="t-name">{b.title} · {b.clientP?.display_name ?? 'Member'}</span>
          <span className="t-meta">{fmtWhen(b.starts_at, b.duration_minutes)} · {STATUS_LABEL[b.status]}{b.price_cents != null ? ` · ${money(b.price_cents)}` : ''}</span>
        </Link></li>))}</ul>
    </section>
  )
}

const EMPTY = { title: '', description: '', hours: '1', price: '' }
function Services({ services, reload }: { services: Service[]; reload: () => void }) {
  const [f, setF] = useState(EMPTY)
  const [busy, submit] = useSubmit()
  const add = () => submit(async () => {
    const mins = Math.round(Number(f.hours.replace(',', '.')) * 60)
    if (f.title.trim().length < 3) return toast('Name the service')
    if (!Number.isFinite(mins) || mins < 15 || mins > 1440) return toast('Length: 15 minutes to 24 hours')
    const price = f.price.trim() ? centsFromRand(f.price) : null
    if (f.price.trim() && (price == null || price < 5000)) return toast('Price: at least R50, or leave empty for “price on request”')
    try { await addService({ title: f.title, description: f.description, duration_minutes: mins, price_cents: price }, services.length); setF(EMPTY); reload() } catch (e) { toast(errMsg(e)) }
  })
  const act = (fn: () => Promise<unknown>) => submit(async () => { try { await fn(); reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <section className="stack" style={{ gap: 10 }} aria-labelledby="cb-svc">
      <h2 id="cb-svc" className="t-section">What you offer</h2>
      {services.length === 0 ? <p className="t-support">No services yet. People can still request something custom.</p> : (
        <ul className="list">{services.map(s => (
          <li key={s.id} className="item row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="grow" style={{ minWidth: 0 }}><span className="t-name">{s.title}</span>{!s.active && <span className="t-meta"> · hidden</span>}
              <span className="t-meta" style={{ display: 'block' }}>{fmtLength(s.duration_minutes)} · {s.price_cents == null ? 'Price on request' : money(s.price_cents)}</span></span>
            <button className="btn sm ghost" disabled={busy} onClick={() => act(() => updateService(s.id, { active: !s.active }))}>{s.active ? 'Hide' : 'Show'}</button>
            <button className="icon-btn" disabled={busy} aria-label={`Delete ${s.title}`} onClick={() => { if (window.confirm(`Delete “${s.title}”? Existing bookings keep their details.`)) act(() => removeService(s.id)) }}><Trash2 size={16} /></button>
          </li>))}</ul>
      )}
      <fieldset className="hq-fieldset stack" style={{ gap: 8 }}>
        <legend className="t-name">Add a service</legend>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field id="sv-t" label="Name"><input id="sv-t" className="input" maxLength={80} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} placeholder="e.g. DJ set" /></Field>
          <Field id="sv-h" label="Hours"><input id="sv-h" className="input" inputMode="decimal" style={{ maxWidth: 90 }} value={f.hours} onChange={e => setF({ ...f, hours: e.target.value })} /></Field>
          <Field id="sv-p" label="Price (rand)" hint="Empty = price on request"><input id="sv-p" className="input" inputMode="decimal" style={{ maxWidth: 140 }} value={f.price} onChange={e => setF({ ...f, price: e.target.value })} /></Field>
        </div>
        <Field id="sv-d" label="Description (optional)"><textarea id="sv-d" className="input" rows={2} maxLength={1000} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
        <div><button className="btn primary" disabled={busy} onClick={add}>Add service</button></div>
      </fieldset>
    </section>
  )
}

/** Weekly booking hours. Optional: with none set, clients may ask for any time (as before). With hours set, requests must
 *  fall inside them, and clients see only free start times, never what is booked. */
function BookingHours() {
  const h = useAsync(myHours, [])
  const [day, setDay] = useState(1), [from, setFrom] = useState('09:00'), [to, setTo] = useState('17:00')
  const [busy, submit] = useSubmit()
  if (h.data === null) return null // server without update 99
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Johannesburg'
  const add = () => submit(async () => {
    const a = timeToMin(from), b = to === '00:00' ? 1440 : timeToMin(to)
    if (!(b > a)) return toast('The end time must be after the start time')
    try { await addHours(day, a, b, tz); toast('Hours added'); h.reload() } catch (e) { toast(errMsg(e)) }
  })
  const del = (id: string) => submit(async () => { try { await removeHours(id); h.reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <section className="card stack" style={{ gap: 8 }} aria-labelledby="cb-hours">
      <h2 id="cb-hours" className="t-section">Booking hours</h2>
      <p className="t-support">Optional. With no hours set, clients can ask for any time. Once you add hours, requests must fit inside them and clients pick from your free times. Nobody sees what is already booked.</p>
      {h.error && <ErrorState message={h.error} onRetry={h.reload} />}
      {h.data && h.data.length > 0 && <ul className="list">{h.data.map(w => (
        <li key={w.id} className="item row" style={{ gap: 8 }}>
          <span className="grow">{WEEKDAYS[w.weekday]} {minToTime(w.start_min)}–{w.end_min === 1440 ? '24:00' : minToTime(w.end_min)} <span className="t-meta">{w.timezone}</span></span>
          <button className="btn icon" aria-label={`Remove ${WEEKDAYS[w.weekday]} ${minToTime(w.start_min)}`} disabled={busy} onClick={() => del(w.id)}><Trash2 size={16} aria-hidden /></button>
        </li>))}</ul>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Field id="cb-hd" label="Day"><select id="cb-hd" className="input" value={day} onChange={e => setDay(Number(e.target.value))}>{WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}</select></Field>
        <Field id="cb-hf" label="From"><input id="cb-hf" type="time" className="input" step={900} value={from} onChange={e => setFrom(e.target.value)} /></Field>
        <Field id="cb-ht" label="To"><input id="cb-ht" type="time" className="input" step={900} value={to} onChange={e => setTo(e.target.value)} /></Field>
        <button className="btn" disabled={busy} onClick={add}>Add hours</button>
      </div>
    </section>
  )
}
