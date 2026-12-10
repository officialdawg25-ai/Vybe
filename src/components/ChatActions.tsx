import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Briefcase, CalendarCheck, CalendarDays, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { chatRequestBooking, link, linkedItems, linkPath, stateLabel, unlink, type LinkedItem } from '../lib/network'
import { listServices, type Service } from '../lib/bookings'
import { money } from '../lib/tickets'
import { ui } from '../lib/engagement'
import { Field, Sheet, Spinner, errMsg, toast } from '../ui'

const KIND: Record<string, string> = { plan: 'Plan', booking: 'Booking', opportunity: 'Opportunity', service: 'Service', community: 'Community', post: 'Post', profile: 'Person' }

/**
 * What has been shared or requested in this chat (migration 90): each item is the original record with its live state.
 * A member sees an item only if they can already see that record; whoever shared it can take it off the chat.
 */
export function ChatLinked({ conversation, uid, version }: { conversation: string; uid: string; version: number }) {
  const items = useAsync(() => linkedItems('conversation', conversation).catch(() => null), [conversation, version])
  const list = items.data ?? []
  if (!list.length) return null
  const remove = async (i: LinkedItem) => { try { await unlink(i.link_id); items.reload() } catch (e) { toast(errMsg(e)) } }
  return (
    <section className="dm-linked" aria-label="Shared in this chat">
      <ul className="hscroll">
        {list.map(i => { const to = linkPath(i); const body = (<>
          <span className="t-meta">{KIND[i.kind] ?? i.kind}{i.relation === 'requested' ? ' request' : ''}{stateLabel(i.state) ? ` · ${stateLabel(i.state)}` : ''}</span>
          <b className="clamp-1">{i.title ?? 'Untitled'}</b>
          {i.starts_at && <span className="t-meta clamp-1">{new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(i.starts_at))}{i.subtitle ? ` · ${i.subtitle}` : ''}</span>}
        </>); return (
          <li key={i.link_id} className="dm-link">
            {to ? <Link to={to} className="dm-link-body" onClick={() => ui('messages', `open_${i.kind}`)}>{body}</Link> : <div className="dm-link-body">{body}</div>}
            {i.created_by === uid && <button type="button" className="icon-btn dm-link-x" aria-label={`Remove ${i.title ?? 'item'} from this chat`} onClick={() => void remove(i)}><X size={16} /></button>}
          </li>) })}
      </ul>
    </section>
  )
}

/** The extra rows of the chat's attach sheet. */
export function ChatActionButtons({ canBook, onPick }: { canBook: boolean; onPick: (k: 'plan' | 'booking' | 'opportunity') => void }) {
  return (<>
    <button type="button" onClick={() => onPick('plan')}><span className="dm-attach-ico a4"><CalendarDays size={22} /></span><span><b>Share a plan</b><small>One you host or are going to. Only people who can see it will see it here.</small></span></button>
    {canBook && <button type="button" onClick={() => onPick('booking')}><span className="dm-attach-ico a5"><CalendarCheck size={22} /></span><span><b>Request a booking</b><small>Pick a service and a time. Nothing is charged until they accept and you pay.</small></span></button>}
    <button type="button" onClick={() => onPick('opportunity')}><span className="dm-attach-ico a6"><Briefcase size={22} /></span><span><b>Share an opportunity</b><small>One you posted, or an open one you saved</small></span></button>
  </>)
}

interface Pick { id: string; title: string; meta: string }

export function ChatActionSheet({ kind, conversation, uid, peer, onClose, onDone }: {
  kind: 'plan' | 'booking' | 'opportunity'; conversation: string; uid: string; peer?: { id: string; display_name: string; username: string }; onClose: () => void; onDone: () => void
}) {
  const choices = useAsync(async (): Promise<Pick[]> => {
    if (kind === 'plan') {
      const going = await supabase.from('event_rsvps').select('event_id').eq('user_id', uid).in('status', ['going', 'maybe'])
      const ids = (going.data ?? []).map((r: { event_id: string }) => r.event_id)
      const { data, error } = await supabase.from('events').select('id,title,starts_at,city,venue').eq('status', 'active').gt('starts_at', new Date().toISOString())
        .or(`host.eq.${uid}${ids.length ? `,id.in.(${ids.slice(0, 100).join(',')})` : ''}`).order('starts_at').limit(30)
      if (error) throw error
      return (data ?? []).map((e: { id: string; title: string; starts_at: string; city: string | null; venue: string | null }) => ({ id: e.id, title: e.title, meta: [new Date(e.starts_at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), e.venue, e.city].filter(Boolean).join(' · ') }))
    }
    if (kind === 'opportunity') {
      const saved = await supabase.from('opportunity_saves').select('opportunity_id').eq('user_id', uid)
      const ids = (saved.data ?? []).map((r: { opportunity_id: string }) => r.opportunity_id)
      const { data, error } = await supabase.from('opportunities').select('id,title,city,status').eq('status', 'open')
        .or(`created_by.eq.${uid}${ids.length ? `,id.in.(${ids.slice(0, 100).join(',')})` : ''}`).order('created_at', { ascending: false }).limit(30)
      if (error) throw error
      return (data ?? []).map((o: { id: string; title: string; city: string }) => ({ id: o.id, title: o.title, meta: o.city || 'Open' }))
    }
    return []
  }, [kind, uid])
  const services = useAsync(() => (kind === 'booking' && peer ? listServices(peer.id).then(s => s.filter(x => x.active)) : Promise.resolve([] as Service[])), [kind, peer?.id])
  const [busy, setBusy] = useState(false)
  const share = async (id: string) => {
    setBusy(true)
    try { await link('conversation', conversation, kind as 'plan' | 'opportunity', id, 'shared'); ui('messages', `share_${kind}`); toast(kind === 'plan' ? 'Plan shared in this chat' : 'Opportunity shared in this chat'); onDone() }
    catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const title = kind === 'plan' ? 'Share a plan' : kind === 'opportunity' ? 'Share an opportunity' : `Request a booking with ${peer?.display_name || peer?.username || ''}`
  return (
    <Sheet title={title} onClose={onClose}>
      {kind === 'booking' ? <BookingForm conversation={conversation} services={services.data ?? null} loading={services.loading} onDone={onDone} />
        : choices.loading ? <Spinner />
        : !choices.data?.length ? <p className="t-support">{kind === 'plan' ? 'You have no upcoming plans to share. Plans you host or are going to show here.' : 'Nothing to share yet. Opportunities you post or save show here.'}</p>
        : <ul className="list dm-pick">{choices.data.map(c => (
            <li key={c.id}><button type="button" className="item row link" disabled={busy} onClick={() => void share(c.id)}>
              <span className="grow"><span className="t-name clamp-1">{c.title}</span><span className="t-meta clamp-1">{c.meta}</span></span><span className="btn">Share</span></button></li>))}</ul>}
    </Sheet>
  )
}

function BookingForm({ conversation, services, loading, onDone }: { conversation: string; services: Service[] | null; loading: boolean; onDone: () => void }) {
  const nav = useNavigate()
  const [service, setService] = useState<string>('')
  const [date, setDate] = useState(''), [time, setTime] = useState('')
  const [hours, setHours] = useState('1')
  const [location, setLocation] = useState(''), [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  if (loading) return <Spinner />
  const list = services ?? []
  const chosen = list.find(s => s.id === (service || list[0]?.id))
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!date || !time) { toast('Pick a date and time'); return }
    setBusy(true)
    try {
      const id = await chatRequestBooking(conversation, chosen?.id ?? null, new Date(`${date}T${time}`).toISOString(), chosen ? null : Math.round(Number(hours) * 60), location, message)
      ui('messages', 'request_booking'); toast('Booking requested. They’ll accept or decline before anything is charged.'); onDone(); nav(`/app/bookings/${id}`)
    } catch (err) { toast(errMsg(err)) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={e => void submit(e)} className="stack" style={{ gap: 12 }}>
      {list.length > 0 ? (
        <Field label="Service" id="cb-service">
          <select id="cb-service" className="input" value={chosen?.id ?? ''} onChange={e => setService(e.target.value)}>
            {list.map(s => <option key={s.id} value={s.id}>{s.title} · {s.duration_minutes} min · {s.price_cents == null ? 'price on request' : money(s.price_cents)}</option>)}
          </select>
        </Field>
      ) : (
        <Field label="How long (hours)" id="cb-hours"><input id="cb-hours" className="input" type="number" min="0.25" max="24" step="0.25" value={hours} onChange={e => setHours(e.target.value)} /></Field>
      )}
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <Field label="Date" id="cb-date"><input id="cb-date" className="input" type="date" value={date} onChange={e => setDate(e.target.value)} required /></Field>
        <Field label="Time" id="cb-time"><input id="cb-time" className="input" type="time" value={time} onChange={e => setTime(e.target.value)} required /></Field>
      </div>
      <Field label="Where" id="cb-where"><input id="cb-where" className="input" value={location} maxLength={200} onChange={e => setLocation(e.target.value)} placeholder="Venue, area or online" /></Field>
      <Field label="What you need" id="cb-msg"><textarea id="cb-msg" className="input" rows={3} maxLength={2000} value={message} onChange={e => setMessage(e.target.value)} required minLength={10} /></Field>
      <p className="t-meta">They accept or decline first. If they accept, you pay inside the booking. Nothing is charged now.</p>
      <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send booking request'}</button>
    </form>
  )
}
