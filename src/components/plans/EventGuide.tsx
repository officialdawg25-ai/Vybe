import { useState } from 'react'
import { CalendarPlus, ChevronDown, ExternalLink, MapPin, Radio, Ticket } from 'lucide-react'
import { useAsync } from '../../lib/hooks'
import { loadTicketTypes, money, saleState } from '../../lib/tickets'
import { downloadIcs, startTime } from '../../lib/discover'
import { formatPrice } from '../../lib/format'
import { isVybeStream } from '../../lib/streamLink'
import { Engraving } from '../tickets/Engraving'
import { Sheet } from '../../ui'
import type { EventRow } from '../../lib/types'
import './eventguide.css'

/** The event's ticket types on sale or coming: what the price line and the header button are built from. */
export function useEventTickets(eventId: string) {
  return useAsync(async () => (await loadTicketTypes(eventId).catch(() => [])).filter(t => t.status === 'active'), [eventId])
}

const parts = (iso: string, timeZone?: string | null) => {
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-ZA', { ...o, timeZone: timeZone || undefined }).format(new Date(iso))
  return { day: f({ day: 'numeric' }), month: f({ month: 'short' }).replace('.', ''), longMonth: f({ month: 'long' }), year: f({ year: 'numeric' }), weekday: f({ weekday: 'long' }) }
}

/**
 * The event on one engraved plate. Shut, it is the date and the place; open, it unfolds into the whole moment: date,
 * start time, venue and the online side, with their actions together. The price sits underneath and follows the tickets.
 */
export function EventGuide({ e, attending, canManage, directions, types, onStream, onTickets }: {
  e: EventRow; attending: boolean; canManage: boolean; directions: string | null
  types: Awaited<ReturnType<typeof loadTicketTypes>>; onStream: () => void; onTickets: () => void
}) {
  const [open, setOpen] = useState(false)
  const [sheet, setSheet] = useState(false)
  const format = e.format ?? 'in_person'
  const d = parts(e.starts_at, e.timezone), time = startTime(e.starts_at, e.timezone)
  const venue = format === 'online' ? 'Online' : e.venue || e.location || e.city || 'Venue to be confirmed'
  const address = [e.address, e.city].filter(Boolean).join(', ')
  const vybe = isVybeStream(e.online_url, e.id)
  const lowest = types.length ? Math.min(...types.map(t => t.price_cents)) : 0
  const price = !types.length ? formatPrice(e.price_cents, e.currency) : lowest ? `${types.some(t => t.price_cents !== lowest) ? 'From ' : ''}${money(lowest)}` : types.some(t => t.price_cents) ? 'Free and paid' : 'Free'
  return (
    <section className={`guide eg${open ? ' open' : ''}`} aria-label="Event guide">
      <Engraving seed={`${e.title}:${e.id}`} rosetteAt={352} />
      <button type="button" className="eg-top" aria-expanded={open} aria-controls="eg-body" onClick={() => setOpen(!open)}>
        <span className="eg-leaf" aria-hidden={open}><b>{d.day}</b><small>{d.month}</small></span>
        <span className="eg-head"><b>{venue}</b><small>{d.weekday} · {time}{format === 'hybrid' ? ' · also online' : ''}</small></span>
        <ChevronDown className="eg-chev" size={20} aria-hidden />
      </button>
      <div id="eg-body" className="eg-body" hidden={!open}>
        <div className="eg-date">
          <span className="eg-day">{d.day}</span>
          <span className="eg-my"><b>{d.longMonth}</b><small>{d.year} · {d.weekday}</small></span>
        </div>
        <div className="eg-time"><i aria-hidden /><span><small>Starts at</small> {time}</span><i aria-hidden /></div>
        {format !== 'online' && <p className="eg-venue"><b>{venue}</b>{address && <small>{address}</small>}</p>}
        {format !== 'in_person' && (
          <p className="eg-online"><Radio size={14} aria-hidden /> {vybe ? 'Streamed on VYBE' : e.online_url && attending ? 'Also joinable online' : 'Online link shared with people who are going'}</p>
        )}
        <div className="eg-dock">
          <button type="button" aria-label="Add to calendar" onClick={() => downloadIcs({ ...e, venue: e.venue, address: e.address, city: e.city, online_url: attending ? e.online_url : null })}><span><CalendarPlus size={20} aria-hidden /></span>Calendar</button>
          {directions && <a href={directions} target="_blank" rel="noopener noreferrer" aria-label="Open directions in Google Maps"><span><MapPin size={20} aria-hidden /></span>Directions</a>}
          {format !== 'in_person' && vybe && canManage && <button type="button" onClick={onStream}><span><Radio size={20} aria-hidden /></span>Set up stream</button>}
          {format !== 'in_person' && !vybe && e.online_url && attending && <a href={e.online_url} target="_blank" rel="noopener noreferrer nofollow ugc"><span><ExternalLink size={20} aria-hidden /></span>Join online</a>}
        </div>
      </div>
      <div className="eg-foot">
        <span className="eg-price"><small>{types.length ? 'Tickets' : 'Entry'}</small><b>{price}</b></span>
        {types.length > 0 && <button type="button" className="eg-cta" aria-haspopup="dialog" onClick={() => setSheet(true)}><Ticket size={15} aria-hidden /> See tickets</button>}
      </div>
      {e.ticket_url && <p className="eg-ext">Tickets are sold by an external provider; VYBE does not process this payment. <a href={e.ticket_url} target="_blank" rel="noopener noreferrer nofollow ugc">Open the ticket page <ExternalLink size={12} aria-hidden /></a></p>}
      {sheet && (
        <Sheet title="Tickets available" onClose={() => setSheet(false)}>
          <ul className="eg-types">{types.map(t => {
            const s = saleState(t)
            const why = t.price_cents > 0 && e.sales_review && e.sales_review !== 'approved' ? 'Opens once VYBE has reviewed this event' : t.left <= 0 ? 'Sold out' : s === 'soon' ? 'Sales open soon' : s === 'closed' ? 'Sales closed' : `${t.left} left`
            return <li key={t.id}><span className="grow"><b>{t.name}</b><small>{why}</small></span><strong>{t.price_cents ? money(t.price_cents) : 'Free'}</strong></li>
          })}</ul>
          <button type="button" className="btn primary block" onClick={() => { setSheet(false); onTickets() }}>{canManage ? 'Manage tickets' : 'Choose tickets'}</button>
        </Sheet>
      )}
    </section>
  )
}
