import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, CalendarPlus, Compass, Play, Navigation, Send } from 'lucide-react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { friendIds } from '../lib/posts'
import { formatEventTime } from '../lib/format'
import { Avatar, Empty, ErrorState, Sheet, Spinner, errMsg, toast } from '../ui'
import type { PublicProfile } from '../lib/types'
import { money } from '../lib/finance'
import { downloadIcs } from '../lib/discover'
import { directionsUrl } from '../lib/cities'
import { WHEN_TITLE, countdown, eventOver, ticketWhen, type TicketWhen } from '../lib/ticketTime'
import { TicketPass } from '../components/tickets/TicketPass'
import MyShop from '../components/org/MyShop'
import type { TicketDesign, TierKey } from '../lib/tickets'

interface Ev { id: string; title: string; starts_at: string; ends_at?: string | null; entry_closes_at?: string | null; status?: string; timezone: string; venue: string | null; city: string | null }
interface T { id: string; status: string; transfers: number; event_id: string; events: Ev | null; ticket_types: { name: string; kind?: string; tier?: TierKey; accent?: string | null; design?: TicketDesign; access_mode?: 'hybrid' | 'venue' | 'stream'; perks?: string[] } | null }

export default function MyTickets() {
  const { uid } = useAuth()
  const [transfer, setTransfer] = useState<T | null>(null)
  useEffect(() => { document.title = 'My tickets · VYBE' }, [])
  const list = useAsync(async () => {
    const q = (cols: string, ev: string) => supabase.from('tickets').select(`id,status,transfers,event_id,events(${ev}),ticket_types(${cols})`).eq('owner', uid!).order('created_at', { ascending: false }).limit(200)
    const EV = 'id,title,starts_at,ends_at,entry_closes_at,status,timezone,venue,city', OLD_EV = 'id,title,starts_at,ends_at,status,timezone,venue,city'
    let { data, error } = await q('name,kind,tier,accent,design,perks,access_mode', EV)
    if (error && /access_mode/.test(error.message)) ({ data, error } = await q('name,kind,tier,accent,design,perks', EV))   // before migration 119
    if (error && /does not exist|schema cache/i.test(error.message)) ({ data, error } = await q('name', OLD_EV))     // before migrations 32 and 43
    if (error) { if (/does not exist|schema cache/i.test(error.message)) return [] as T[]; throw error }
    return (data ?? []) as unknown as T[]
  }, [uid])
  // Events with a broadcast that isn't cancelled: only there does a hybrid ticket's "Venue + online" mean anything.
  const eventIds = useMemo(() => [...new Set((list.data ?? []).map(t => t.event_id))].sort().join(','), [list.data])
  const casting = useAsync(async () => {
    if (!eventIds) return new Set<string>()
    const { data, error } = await supabase.from('event_broadcasts').select('event_id').in('event_id', eventIds.split(',')).neq('status', 'cancelled')
    return new Set(error ? [] : (data ?? []).map(r => r.event_id as string))       // before update 127: no broadcasts
  }, [eventIds])
  // A ticket leaves this screen when its event is over, used or not (orders and receipts below keep the history).
  // Refunded and void tickets admit nobody, so they are not shown either.
  const live = useMemo(() => (list.data ?? []).filter(t => t.events && !eventOver(t.events) && t.status !== 'refunded' && t.status !== 'void')
    .sort((a, b) => a.events!.starts_at.localeCompare(b.events!.starts_at)), [list.data])
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  const groups = (['now', 'week', 'later', 'postponed'] as TicketWhen[]).map(w => ({ w, rows: live.filter(t => ticketWhen(t.events!) === w) })).filter(g => g.rows.length)
  return (
    <div className="mt">
      <header className="mt-head">
        <div>
          <h1 className="t-title">My tickets</h1>
          {live.length > 0 && <p className="t-meta">{live.length} {live.length === 1 ? 'ticket' : 'tickets'} for events still to come</p>}
        </div>
        {live.length > 0 && <Link className="btn sm" to="/app/discover"><Compass size={16} aria-hidden /> Find events</Link>}
      </header>
      {!live.length ? <Empty title="No upcoming tickets" action={<Link className="btn primary" to="/app/discover">Find something to go to</Link>}>Tickets for events still to come appear here with a QR code for the door. Past events are kept in your orders and receipts.</Empty>
        : groups.map(g => (
          <section key={g.w} aria-labelledby={`mt-${g.w}`} className="mt-group">
            <div className="mt-group-h"><h2 id={`mt-${g.w}`} className="t-section">{WHEN_TITLE[g.w]}</h2>
              <span className="t-meta">{g.rows.length > 1 ? `${g.rows.length} tickets · swipe` : '1 ticket'}</span></div>
            <ul className={`mt-rail${g.rows.length === 1 ? ' one' : ''}`}>{g.rows.map(t => <TicketCard key={t.id} t={t} broadcast={casting.data?.has(t.event_id) ?? false} onSend={() => setTransfer(t)} />)}</ul>
          </section>))}
      <DoorDuties />
      <OrderHistory />
      <MyShop />
      {transfer && <TransferSheet t={transfer} onClose={done => { setTransfer(null); if (done) list.reload() }} />}
    </div>
  )
}

/** One ticket in the rail: the pass with its QR, then what the holder might need before the night. */
function TicketCard({ t, onSend, broadcast }: { t: T; onSend: () => void; broadcast: boolean }) {
  const e = t.events!
  const where = [e.venue, e.city].filter(Boolean).join(', ')
  const directions = directionsUrl({ venue: e.venue, city: e.city })
  const cancelled = e.status === 'cancelled'
  return (
    <li className="mt-card" aria-label={`Ticket for ${e.title}`}>
      <div className="mt-card-top"><span className={`mt-count${cancelled ? ' off' : ''}`}>{countdown(e)}</span></div>
      <TicketPass t={t} compact broadcast={broadcast} eventTitle={e.title} when={formatEventTime(e.starts_at, e.timezone)} where={where || undefined} />
      {cancelled && <p className="notice err">This event was cancelled. Open your order to see the refund.</p>}
      {!cancelled && t.ticket_types?.access_mode === 'stream' && <p className="notice">Watch online only: this ticket plays the event’s broadcast and isn’t valid at the door.</p>}
      <div className="mt-actions">
        {!cancelled && directions && <a href={directions} target="_blank" rel="noopener noreferrer"><Navigation size={18} aria-hidden /><span>Directions</span></a>}
        {!cancelled && <button type="button" onClick={() => downloadIcs({ id: e.id, title: e.title, starts_at: e.starts_at, ends_at: e.ends_at ?? null, venue: e.venue, city: e.city })}><CalendarPlus size={18} aria-hidden /><span>Calendar</span></button>}
        {!cancelled && t.ticket_types?.access_mode === 'stream' && <Link to={`/app/plans/${e.id}#bc-event-h`}><Play size={18} aria-hidden /><span>Watch</span></Link>}
        <Link to={`/app/plans/${e.id}`}><CalendarDays size={18} aria-hidden /><span>Event</span></Link>
        {!cancelled && t.transfers < 1 && t.status === 'valid' && <button type="button" onClick={onSend}><Send size={18} aria-hidden /><span>Send to a friend</span></button>}
      </div>
    </li>
  )
}

function TransferSheet({ t, onClose }: { t: T; onClose: (done?: boolean) => void }) {
  const { uid } = useAuth()
  const [busy, setBusy] = useState(false)
  const friends = useAsync(async () => {
    const ids = await friendIds(uid!)
    if (!ids.length) return [] as PublicProfile[]
    const { data } = await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', ids)
    return (data ?? []) as PublicProfile[]
  }, [uid])
  const send = async (to: PublicProfile) => {
    if (busy || !confirm(`Send this ticket to ${to.display_name || to.username}? A ticket can only be transferred once.`)) return
    setBusy(true)
    const { error } = await supabase.rpc('transfer_ticket', { p_ticket: t.id, p_to: to.id })
    setBusy(false)
    if (error) return toast(errMsg(error))
    toast('Ticket sent'); onClose(true)
  }
  return (
    <Sheet title="Send to a friend" onClose={() => onClose()}>
      <p className="t-meta" style={{ marginBottom: 8 }}>Friends only, one transfer per ticket. It leaves your account immediately.</p>
      {friends.loading ? <Spinner /> : !friends.data?.length ? <p className="t-support">Add friends first.</p> : (
        <div className="list" style={{ maxHeight: '50vh', overflow: 'auto' }}>{friends.data.map(f => (
          <button key={f.id} className="item row link" style={{ width: '100%', background: 'none', border: 0, textAlign: 'left', cursor: 'pointer' }} disabled={busy} onClick={() => send(f)}>
            <Avatar size="sm" path={f.avatar_path} name={f.display_name || f.username} /><span>{f.display_name || f.username}</span></button>))}</div>
      )}
    </Sheet>
  )
}

function OrderHistory() {
  const { uid } = useAuth()
  const orders = useAsync(async () => {
    const { data, error } = await supabase.from('orders').select('id,status,total_cents,created_at,events(title)').eq('buyer', uid!).in('status', ['paid', 'partially_refunded', 'refunded', 'disputed', 'pending']).order('created_at', { ascending: false }).limit(30)
    if (error) { if (/does not exist|schema cache/i.test(error.message)) return [] as { id: string; status: string; total_cents: number; created_at: string; events: { title: string } | null }[]; throw error }
    return (data ?? []) as unknown as { id: string; status: string; total_cents: number; created_at: string; events: { title: string } | null }[]
  }, [uid])
  if (!orders.data?.length) return null
  return (
    <section aria-labelledby="oh" style={{ marginTop: 24 }}>
      <h2 id="oh" className="t-section">Orders &amp; receipts</h2>
      <div className="list">{orders.data.map(o => (
        <Link key={o.id} to={`/app/orders/${o.id}`} className="item row link">
          <span className="grow"><span className="t-name clamp-1" style={{ display: 'block' }}>{o.events?.title ?? 'Event'}</span><span className="t-meta">{new Date(o.created_at).toLocaleDateString()} · {o.status.replace('_', ' ')}</span></span>
          <span>{money(o.total_cents)}</span></Link>))}</div>
    </section>
  )
}

/** Events where someone added me to the door team: a shortcut to the scanner. */
function DoorDuties() {
  const { uid } = useAuth()
  const list = useAsync(async () => {
    const { data, error } = await supabase.from('event_staff').select('event_id,events(id,title,starts_at,ends_at,timezone,status)').eq('user_id', uid!).limit(20)
    if (error) return [] as { event_id: string; events: { id: string; title: string; starts_at: string; timezone: string; status: string } | null }[]
    return ((data ?? []) as unknown as { event_id: string; events: { id: string; title: string; starts_at: string; timezone: string; status: string } | null }[])
      .filter(r => r.events && r.events.status !== 'cancelled' && !eventOver(r.events))
  }, [uid])
  if (!list.data?.length) return null
  return (
    <section aria-labelledby="dd" style={{ marginTop: 24 }}>
      <h2 id="dd" className="t-section">Door duty</h2>
      <div className="list">{list.data.map(r => (
        <Link key={r.event_id} to={`/app/scan/${r.event_id}`} className="item row link"><span className="grow"><span className="t-name">{r.events!.title}</span><span className="t-meta" style={{ display: 'block' }}>{formatEventTime(r.events!.starts_at, r.events!.timezone)}</span></span><span className="t-meta">Open scanner ›</span></Link>))}</div>
    </section>
  )
}
