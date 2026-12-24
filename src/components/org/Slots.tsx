import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'
import { optional } from '../../lib/org'
import { dayKey, monthCells } from '../../lib/calendar'
import { NeedsUpdate } from './shared'

export interface Slot { id: string; starts_at: string; ends_at: string; capacity: number; left: number }

export const useSlots = (listingId: string | null) => useAsync(async () => (listingId ? (await optional<Slot[]>(supabase.rpc('listing_slots', { p_listing: listingId })).catch(() => null)) ?? [] : []), [listingId])

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })

/** A month of availability: days with a free place can be opened, then a time chosen. */
export function SlotPicker({ slots, value, onChange }: { slots: Slot[]; value: string | null; onChange: (id: string) => void }) {
  const first = slots.find(s => s.left > 0) ?? slots[0]
  const [month, setMonth] = useState(() => new Date(first.starts_at))
  const [day, setDay] = useState(() => dayKey(new Date(first.starts_at)))
  const free = new Set(slots.filter(s => s.left > 0).map(s => dayKey(new Date(s.starts_at))))
  const step = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))
  const times = slots.filter(s => dayKey(new Date(s.starts_at)) === day)
  return (
    <div className="os-cal">
      <div className="os-head">
        <button type="button" className="btn sm ghost" aria-label="Previous month" onClick={() => step(-1)}>‹</button>
        <b aria-live="polite">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b>
        <button type="button" className="btn sm ghost" aria-label="Next month" onClick={() => step(1)}>›</button>
      </div>
      <div className="os-month">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={i} className="t-meta" aria-hidden>{d}</span>)}
        {monthCells(month).map((d, i) => d
          ? <button key={i} type="button" disabled={!free.has(dayKey(d))} aria-pressed={day === dayKey(d)} aria-label={dayLabel(d.toISOString())} onClick={() => setDay(dayKey(d))}>{d.getDate()}</button>
          : <span key={i} aria-hidden />)}
      </div>
      <div className="os-chips" role="group" aria-label="Times">
        {times.map(s => <button key={s.id} type="button" className="chip" aria-pressed={value === s.id} disabled={s.left < 1} onClick={() => onChange(s.id)}>
          {clock(s.starts_at)}–{clock(s.ends_at)}{s.left < 1 ? ' · Full' : s.capacity > 1 ? ` · ${s.left} left` : ''}
        </button>)}
      </div>
    </div>
  )
}

/** The seller's side of one listing: add times (repeating weekly if wanted) and take out free ones. */
export function SlotEditor({ listingId }: { listingId: string }) {
  const [date, setDate] = useState('')
  const [time, setTime] = useState('18:00')
  const [minutes, setMinutes] = useState(60)
  const [places, setPlaces] = useState('1')
  const [weeks, setWeeks] = useState('1')
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const slots = useSlots(listingId)
  const add = () => submit(async () => {
    setErr('')
    if (!date || !time) return setErr('Choose a date and a start time.')
    const { data, error } = await supabase.rpc('add_org_slots', { p_listing: listingId, p_starts: new Date(`${date}T${time}`).toISOString(), p_minutes: minutes, p_capacity: Number(places), p_weeks: Number(weeks) })
    if (error) return setErr(errMsg(error))
    toast(Number(data) === 1 ? 'Time added' : `${data} times added`); slots.reload()
  })
  const remove = (id: string) => submit(async () => { const { error } = await supabase.rpc('remove_org_slot', { p_slot: id }); if (error) toast(errMsg(error)); else slots.reload() })
  return (
    <fieldset className="os-slots"><legend>Available times</legend>
      <div className="os-two">
        <Field id="sl-d" label="Date"><input id="sl-d" className="input" type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
        <Field id="sl-t" label="Starts"><input id="sl-t" className="input" type="time" value={time} onChange={e => setTime(e.target.value)} /></Field>
        <Field id="sl-m" label="Lasts"><select id="sl-m" className="select" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
          {[[30, '30 minutes'], [60, '1 hour'], [90, '1½ hours'], [120, '2 hours'], [240, '4 hours'], [480, '8 hours']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field id="sl-p" label="Places"><input id="sl-p" className="input" type="number" min={1} max={500} value={places} onChange={e => setPlaces(e.target.value)} /></Field>
      </div>
      <Field id="sl-w" label="Repeat weekly for" hint="Weeks, counting this one."><input id="sl-w" className="input" type="number" min={1} max={26} value={weeks} onChange={e => setWeeks(e.target.value)} /></Field>
      {err && <p className="error" role="alert">{err}</p>}
      <button type="button" className="btn sm" disabled={busy} onClick={add}>Add time</button>
      <ul className="os-list">{slots.data?.map(s => <li key={s.id} className="os-row"><span className="grow"><b>{dayLabel(s.starts_at)}</b><span className="t-meta">{clock(s.starts_at)}–{clock(s.ends_at)} · {s.left} of {s.capacity} free</span></span>
        {s.left === s.capacity && <button type="button" className="btn sm ghost" disabled={busy} aria-label={`Remove ${dayLabel(s.starts_at)} ${clock(s.starts_at)}`} onClick={() => remove(s.id)}>Remove</button>}</li>)}</ul>
      <p className="t-meta">With no times listed, people can still send a request with the time they would like.</p>
    </fieldset>
  )
}

interface Day extends Omit<Slot, 'left'> { title: string; people: { who: string; kind: 'order' | 'confirmed' | 'request' }[] }
const WHO = { order: 'booked', confirmed: 'confirmed', request: 'asking' }

/** The Calendar area: what is coming up and who is on it. */
export function Calendar({ orgId }: { orgId: string }) {
  const d = useAsync(async () => await optional<Day[]>(supabase.rpc('org_calendar', { p_org: orgId })), [orgId])
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data) return <NeedsUpdate />
  const days = new Map<string, Day[]>()
  for (const s of d.data) days.set(dayLabel(s.starts_at), [...(days.get(dayLabel(s.starts_at)) ?? []), s])
  return (
    <section aria-labelledby="os-ca">
      <div className="os-head"><h2 id="os-ca" className="t-section">Calendar</h2></div>
      {!days.size && <Empty title="No times listed">Add available times to a service or reservation in Listings.</Empty>}
      {[...days].map(([label, rows]) => <div key={label}><h3 className="t-section os-sub">{label}</h3>
        <ul className="os-list">{rows.map(s => <li key={s.id} className="os-enq">
          <p><b>{clock(s.starts_at)}–{clock(s.ends_at)}</b> {s.title}</p>
          <p className="t-meta">{s.people.length ? s.people.map(p => `@${p.who} (${WHO[p.kind]})`).join(', ') : 'Free'} · {s.capacity} {s.capacity === 1 ? 'place' : 'places'}</p>
        </li>)}</ul></div>)}
    </section>
  )
}
