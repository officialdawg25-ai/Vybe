import { useState } from 'react'
import { CalendarPlus, ChevronDown, ExternalLink, Globe, MapPin, Ticket } from 'lucide-react'
import { useAsync } from '../../lib/hooks'
import { loadTicketTypes, money, saleState } from '../../lib/tickets'
import { dayOfWeek, downloadIcs, fullDate, startTime } from '../../lib/discover'
import { formatPrice } from '../../lib/format'
import { isVybeStream } from '../../lib/streamLink'
import { Sheet } from '../../ui'
import type { EventRow } from '../../lib/types'
import './eventguide.css'

/** The event's ticket types on sale or coming: what the price line and the header button are built from. */
export function useEventTickets(eventId: string) {
  return useAsync(async () => (await loadTicketTypes(eventId).catch(() => [])).filter(t => t.status === 'active'), [eventId])
}

/** When, where and online behind one toggle; the price stays in view and follows the ticket types. */
export function EventGuide({ e, attending, canManage, directions, types, onStream, onTickets }: {
  e: EventRow; attending: boolean; canManage: boolean; directions: string | null
  types: Awaited<ReturnType<typeof loadTicketTypes>>; onStream: () => void; onTickets: () => void
}) {
  const [sheet, setSheet] = useState(false)
  const format = e.format ?? 'in_person'
  const place = [e.venue, e.address].filter(Boolean).join(', ') || e.location
  const lowest = types.length ? Math.min(...types.map(t => t.price_cents)) : 0
  const price = !types.length ? formatPrice(e.price_cents, e.currency) : lowest ? `${types.some(t => t.price_cents !== lowest) ? 'From ' : ''}${money(lowest)}` : types.some(t => t.price_cents) ? 'Free and paid' : 'Free'
  return (
    <section className="guide" aria-label="Event guide">
      <details className="eg">
        <summary className="guide-row">
          <div className="grow"><span className="t-meta">{dayOfWeek(e.starts_at, e.timezone)} · {startTime(e.starts_at, e.timezone)}</span><b>{fullDate(e.starts_at, e.timezone)}</b>
            <span className="t-meta eg-sub">{[format !== 'online' ? e.venue || e.city || e.location : null, format === 'online' ? 'Online' : format === 'hybrid' ? 'also online' : null].filter(Boolean).join(' · ') || 'Details'}</span></div>
          <ChevronDown className="eg-chev" size={22} aria-hidden />
        </summary>
        <div className="guide-row">
          <div className="grow"><span className="t-meta">{dayOfWeek(e.starts_at, e.timezone)}</span><b>Starts at {startTime(e.starts_at, e.timezone)}</b></div>
          <button className="guide-act" aria-label="Add to calendar" onClick={() => downloadIcs({ ...e, venue: e.venue, address: e.address, city: e.city, online_url: attending ? e.online_url : null })}><CalendarPlus size={24} aria-hidden /></button>
        </div>
        {format !== 'online' && (e.venue || e.address || e.location || e.lat != null) && (
          <div className="guide-row">
            <div className="grow"><span className="t-meta">{e.city || 'Location'}</span><b>{place}</b></div>
            {directions && <a className="guide-act" href={directions} target="_blank" rel="noopener noreferrer" aria-label="Open directions in Google Maps"><MapPin size={24} aria-hidden /></a>}
          </div>
        )}
        {format !== 'in_person' && (
          <div className="guide-row">
            <div className="grow"><span className="t-meta">{format === 'hybrid' ? 'Also online' : 'Online event'}</span>
              {isVybeStream(e.online_url, e.id) ? <><b>Streamed on VYBE</b>{canManage
                ? <button type="button" className="linklike" style={{ color: 'var(--brand)', fontWeight: 600 }} onClick={onStream}>Set up your stream</button>
                : <span className="t-meta">Watch from this page, in the Broadcast section, once it’s set up.</span>}</>
              : e.online_url && attending ? <b><a href={e.online_url} target="_blank" rel="noopener noreferrer nofollow ugc" style={{ color: 'var(--brand)' }}>Join online <ExternalLink size={14} aria-hidden /></a></b> : <b>Link shared with people who are going</b>}
            </div>
            <span className="guide-act" aria-hidden><Globe size={24} /></span>
          </div>
        )}
      </details>
      <div className="guide-row">
        <div className="grow"><span className="t-meta">{types.length ? 'Tickets' : 'Price'}</span><b>{price}</b>{e.ticket_url && <span className="t-meta">Tickets are sold by an external provider; VYBE does not process this payment. <a href={e.ticket_url} target="_blank" rel="noopener noreferrer nofollow ugc" style={{ color: 'var(--brand)', fontWeight: 600 }}>Open the ticket page <ExternalLink size={12} aria-hidden /></a></span>}</div>
        {types.length > 0 && <button type="button" className="btn sm primary" aria-haspopup="dialog" onClick={() => setSheet(true)}><Ticket size={15} aria-hidden /> See tickets</button>}
      </div>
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
