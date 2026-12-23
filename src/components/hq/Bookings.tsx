import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarDays, Clock, Pencil, Plus, Share2, Sparkles, Trash2 } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync, useSubmit } from '../../lib/hooks'
import { getCreator, saveCreator } from '../../lib/creator'
import { STATUS_LABEL, addService, fmtLength, fmtWhen, listServices, myBookings, removeService, updateService, type BookingView, type Service } from '../../lib/bookings'
import { centsFromRand, myCommercialTerms, pct } from '../../lib/commercial'
import { money } from '../../lib/tickets'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { WEEKDAYS, addHours, minToTime, myHours, removeHours, timeToMin, type HoursWindow } from '../../lib/network'
import { ErrorState, Field, Sheet, Spinner, errMsg, toast } from '../../ui'
import { Empty, Panel, Stats, shareLink } from './parts'

const TEMPLATES = [
  { title: 'DJ set', hours: '2', description: 'A set for your party, club night or private event.' },
  { title: 'Live performance', hours: '1', description: 'A live show, with the running order agreed beforehand.' },
  { title: 'Photo shoot', hours: '2', description: 'Portraits, events or product photos, edited and delivered.' },
  { title: 'Studio session', hours: '3', description: 'Recording, production or mixing time.' },
  { title: 'Workshop or lesson', hours: '1', description: 'One-to-one or small group teaching.' },
]

/** Creator HQ → Bookings: a front desk for requests, what you offer and when you're free. */
export function Bookings() {
  const { uid, profile } = useAuth()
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
  const upcoming = bookings.filter(b => b.status === 'confirmed' || b.status === 'awaiting_payment').sort((a, b) => a.starts_at.localeCompare(b.starts_at))
  const done = bookings.filter(b => b.status === 'completed')
  const rate = terms.rates.booking

  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className={`hq-status${on ? ' on' : ''}`} aria-labelledby="cb-on">
        <div className="grow">
          <h2 id="cb-on" className="t-section">Bookings are {on ? 'on' : 'off'}</h2>
          <p className="t-support">{on ? 'A Book button shows on your profile. ' : 'Turn on to show a Book button on your profile. '}
            Clients pay inside VYBE; you keep {rate == null ? 'your share' : pct(10000 - rate)} after VYBE’s {pct(rate)} commission on your plan, paid out from Earnings after the booking.</p>
        </div>
        <div className="hq-status-a">
          <button className={`btn${on ? '' : ' primary'}`} disabled={busy} onClick={toggle}>{on ? 'Turn off' : 'Turn on bookings'}</button>
          {on && <button className="btn" onClick={() => void shareLink(`Book ${profile?.display_name} on VYBE`, `${PUBLIC_ORIGIN}/app/book/${profile?.username}`)}><Share2 size={16} aria-hidden /> Share booking link</button>}
          <Link className="btn" to="/app/bookings"><CalendarDays size={16} aria-hidden /> All bookings</Link>
        </div>
      </section>

      <Stats items={[{ label: 'To answer', value: waiting.length }, { label: 'Upcoming', value: upcoming.length }, { label: 'Completed', value: done.length }, { label: 'Services', value: services.filter(s => s.active).length }]} />
      {waiting.length > 0 && <BookingList id="cb-wait" title={`Waiting for your answer (${waiting.length})`} rows={waiting} cta="Answer" />}
      {upcoming.length > 0 && <BookingList id="cb-next" title="Upcoming" rows={upcoming} cta="Open" />}

      <Services services={services} reload={d.reload} />
      <BookingHours />
    </div>
  )
}

function BookingList({ id, title, rows, cta }: { id: string; title: string; rows: BookingView[]; cta: string }) {
  return (
    <Panel id={id} title={title}>
      <ul className="hq-rows">{rows.map(b => {
        const at = new Date(b.starts_at)
        return (
          <li key={b.id} className="hq-row">
            <span className="hq-date" aria-hidden><b>{at.getDate()}</b>{at.toLocaleDateString(undefined, { month: 'short' })}</span>
            <Link to={`/app/bookings/${b.id}`} className="hq-row-main">
              <span className="t-name clamp-1">{b.title} · {b.clientP?.display_name ?? 'Member'}</span>
              <span className="t-meta">{fmtWhen(b.starts_at, b.duration_minutes)} · {STATUS_LABEL[b.status]}{b.price_cents != null ? ` · ${money(b.price_cents)}` : ''}</span>
            </Link>
            <Link className={`btn sm${cta === 'Answer' ? ' primary' : ''}`} to={`/app/bookings/${b.id}`}>{cta}</Link>
          </li>)
      })}</ul>
    </Panel>
  )
}

type Form = { id: string | null; title: string; description: string; hours: string; price: string }
const EMPTY: Form = { id: null, title: '', description: '', hours: '1', price: '' }

function Services({ services, reload }: { services: Service[]; reload: () => void }) {
  const [form, setForm] = useState<Form | null>(null)
  const [busy, submit] = useSubmit()
  const act = (fn: () => Promise<unknown>) => submit(async () => { try { await fn(); reload() } catch (e) { toast(errMsg(e)) } })
  const save = () => submit(async () => {
    const f = form!
    const mins = Math.round(Number(f.hours.replace(',', '.')) * 60)
    if (f.title.trim().length < 3) return toast('Name the service')
    if (!Number.isFinite(mins) || mins < 15 || mins > 1440) return toast('Length: 15 minutes to 24 hours')
    const price = f.price.trim() ? centsFromRand(f.price) : null
    if (f.price.trim() && (price == null || price < 5000)) return toast('Price: at least R50, or leave empty for “price on request”')
    const row = { title: f.title, description: f.description, duration_minutes: mins, price_cents: price }
    try { if (f.id) await updateService(f.id, row); else await addService(row, services.length); setForm(null); toast(f.id ? 'Service saved' : 'Service added'); reload() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <Panel id="cb-svc" title="What you offer" sub="Clients pick one of these when they request you" action={<button type="button" className="btn sm primary" onClick={() => setForm(EMPTY)}><Plus size={14} aria-hidden /> Add a service</button>}>
      {services.length === 0 ? (
        <>
          <Empty icon={Sparkles} title="No services yet">People can still request something custom. Start from one of these:</Empty>
          <div className="chips" role="group" aria-label="Service templates">{TEMPLATES.map(t => <button key={t.title} type="button" className="chip" onClick={() => setForm({ ...EMPTY, title: t.title, hours: t.hours, description: t.description })}>{t.title}</button>)}</div>
        </>
      ) : (
        <ul className="hq-services">{services.map(s => (
          <li key={s.id} className={`hq-service${s.active ? '' : ' off'}`}>
            <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}><b className="grow">{s.title}</b><span className="hq-price">{s.price_cents == null ? 'Price on request' : money(s.price_cents)}</span></div>
            <p className="t-meta"><Clock size={13} aria-hidden /> {fmtLength(s.duration_minutes)}{!s.active && ' · hidden'}</p>
            {s.description && <p className="t-support clamp-2">{s.description}</p>}
            <div className="row hq-service-a">
              <button type="button" className="btn sm" onClick={() => setForm({ id: s.id, title: s.title, description: s.description, hours: String(s.duration_minutes / 60), price: s.price_cents == null ? '' : String(s.price_cents / 100) })}><Pencil size={14} aria-hidden /> Edit</button>
              <button type="button" className="btn sm ghost" disabled={busy} onClick={() => act(() => updateService(s.id, { active: !s.active }))}>{s.active ? 'Hide' : 'Show'}</button>
              <button type="button" className="icon-btn" disabled={busy} aria-label={`Delete ${s.title}`} onClick={() => { if (window.confirm(`Delete “${s.title}”? Existing bookings keep their details.`)) act(() => removeService(s.id)) }}><Trash2 size={16} /></button>
            </div>
          </li>))}</ul>
      )}
      {form && (
        <Sheet title={form.id ? 'Edit service' : 'Add a service'} onClose={() => setForm(null)}>
          <div className="stack" style={{ gap: 12 }}>
            <Field id="sv-t" label="Name"><input id="sv-t" className="input" maxLength={80} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g. DJ set" /></Field>
            <div className="hq-two">
              <Field id="sv-h" label="Hours" hint="15 minutes to 24 hours"><input id="sv-h" className="input" inputMode="decimal" value={form.hours} onChange={e => setForm({ ...form, hours: e.target.value })} /></Field>
              <Field id="sv-p" label="Price (rand)" hint="Empty = price on request"><input id="sv-p" className="input" inputMode="decimal" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} /></Field>
            </div>
            <Field id="sv-d" label="What’s included (optional)"><textarea id="sv-d" className="input" rows={3} maxLength={1000} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></Field>
            <div className="row" style={{ gap: 8 }}><button type="button" className="btn primary" disabled={busy} onClick={save}>{form.id ? 'Save service' : 'Add service'}</button><button type="button" className="btn ghost" onClick={() => setForm(null)}>Cancel</button></div>
          </div>
        </Sheet>
      )}
    </Panel>
  )
}

const WEEK = [1, 2, 3, 4, 5, 6, 0]
const span = (w: HoursWindow) => `${minToTime(w.start_min)}–${w.end_min === 1440 ? '24:00' : minToTime(w.end_min)}`

/** Weekly booking hours. Optional: with none set, clients may ask for any time. With hours set, requests must fall inside
 *  them, and clients see only free start times, never what is booked. */
function BookingHours() {
  const h = useAsync(myHours, [])
  const [day, setDay] = useState(1), [from, setFrom] = useState('09:00'), [to, setTo] = useState('17:00')
  const [busy, submit] = useSubmit()
  if (h.data === null) return null // server without update 99
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Johannesburg'
  const hours = h.data ?? []
  const add = (days: number[]) => submit(async () => {
    const a = timeToMin(from), b = to === '00:00' ? 1440 : timeToMin(to)
    if (!(b > a)) return toast('The end time must be after the start time')
    try { for (const x of days) await addHours(x, a, b, tz); toast('Hours added'); h.reload() } catch (e) { toast(errMsg(e)); h.reload() }
  })
  const del = (id: string) => submit(async () => { try { await removeHours(id); h.reload() } catch (e) { toast(errMsg(e)) } })
  const free = (days: number[]) => days.filter(x => !hours.some(w => w.weekday === x))
  return (
    <Panel id="cb-hours" title="Booking hours" sub="Optional. With no hours set, clients can ask for any time. Once you add hours, requests must fit inside them and clients pick from your free times. Nobody sees what is already booked.">
      {h.error && <ErrorState message={h.error} onRetry={h.reload} />}
      <ul className="hq-week">{WEEK.map(x => {
        const rows = hours.filter(w => w.weekday === x)
        return (
          <li key={x} className={rows.length ? 'open' : ''}>
            <b>{WEEKDAYS[x]}</b>
            <span className="hq-week-slots">{rows.length ? rows.map(w => (
              <span key={w.id} className="hq-slot"><span><span className="sr-only">{WEEKDAYS[x]} </span>{span(w)}</span>
                <button type="button" aria-label={`Remove ${WEEKDAYS[x]} ${minToTime(w.start_min)}`} disabled={busy} onClick={() => del(w.id)}><Trash2 size={13} aria-hidden /></button></span>
            )) : <span className="t-meta">{hours.length ? 'Not available' : 'Any time'}</span>}</span>
          </li>)
      })}</ul>
      {hours[0] && <p className="t-meta">Times are in {hours[0].timezone}.</p>}
      <div className="hq-hours-add">
        <Field id="cb-hd" label="Day"><select id="cb-hd" className="input" value={day} onChange={e => setDay(Number(e.target.value))}>{WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}</select></Field>
        <Field id="cb-hf" label="From"><input id="cb-hf" type="time" className="input" step={900} value={from} onChange={e => setFrom(e.target.value)} /></Field>
        <Field id="cb-ht" label="To"><input id="cb-ht" type="time" className="input" step={900} value={to} onChange={e => setTo(e.target.value)} /></Field>
        <button type="button" className="btn primary" disabled={busy} onClick={() => add([day])}>Add hours</button>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn sm" disabled={busy || !free([1, 2, 3, 4, 5]).length} onClick={() => add(free([1, 2, 3, 4, 5]))}>Use these times for weekdays</button>
        <button type="button" className="btn sm" disabled={busy || !free([6, 0]).length} onClick={() => add(free([6, 0]))}>Use these times for weekends</button>
      </div>
    </Panel>
  )
}
