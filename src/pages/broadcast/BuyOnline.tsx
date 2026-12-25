import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Radio } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { loadTicketTypes, money, saleState } from '../../lib/tickets'
import { guessTier } from '../../lib/ticketTiers'
import { accessOf } from '../../lib/ticketAccess'
import { CheckoutSheet } from '../../components/EventExtras'
import { Spinner } from '../../ui'
import type { EventRow } from '../../lib/types'
import './buyonline.css'

/** The broadcast's own ticket counter: online tickets only, bought right here, then the picture starts. */
export default function BuyOnline({ eventId, broadcast, onBought }: { eventId: string; broadcast: string; onBought: () => void }) {
  const data = useAsync(async () => {
    const [{ data: e }, types] = await Promise.all([supabase.from('events').select('*').eq('id', eventId).maybeSingle(), loadTicketTypes(eventId)])
    return { e: e as (EventRow & { sales_review?: string }) | null, types: types.filter(t => accessOf(t) !== 'venue') }
  }, [eventId])
  const [pick, setPick] = useState('')
  const [checkout, setCheckout] = useState(false)
  if (data.loading) return <Spinner />
  const e = data.data?.e
  if (data.error || !e) return <Link className="btn primary" to={`/app/plans/${eventId}#tickets-anchor`}>See tickets</Link>
  const list = data.data!.types.map(t => {
    const locked = t.price_cents > 0 && Boolean(e.sales_review) && e.sales_review !== 'approved', s = saleState(t)
    const why = locked ? 'On sale once VYBE has reviewed this event' : t.left <= 0 ? 'Sold out' : s === 'soon' ? 'Sales open soon' : s === 'closed' ? 'Sales closed' : s === 'paused' ? 'Paused' : ''
    return { t, why }
  })
  if (!list.length) return <p className="bo-none">The organiser hasn’t put online tickets on sale yet.</p>
  const chosen = list.find(x => x.t.id === pick && !x.why)?.t ?? list.find(x => !x.why)?.t
  return (
    <div className="bo">
      <ul role="radiogroup" aria-label="Online tickets">{list.map(({ t, why }) => (
        <li key={t.id}><button type="button" role="radio" aria-checked={chosen?.id === t.id} disabled={Boolean(why)} onClick={() => setPick(t.id)}>
          <Radio size={18} aria-hidden /><span className="grow"><b>{t.name}</b><small>{why || t.description || 'Watch on VYBE'}</small></span><strong>{t.price_cents ? money(t.price_cents) : 'Free'}</strong>
        </button></li>))}</ul>
      {chosen && <button type="button" className="btn primary" onClick={() => setCheckout(true)}>{chosen.price_cents ? `Buy and watch · ${money(chosen.price_cents)}` : 'Get it and watch'}</button>}
      {checkout && chosen && <CheckoutSheet e={e} broadcast subtotal={chosen.price_cents} units={1} onClose={() => setCheckout(false)} watch={{ id: broadcast, done: onBought }}
        items={[{ ticket_type_id: chosen.id, qty: 1, name: chosen.name, price: chosen.price_cents, tier: chosen.tier ?? guessTier(chosen.name, chosen.kind), accent: chosen.accent, design: chosen.design, access: accessOf(chosen) }]} />}
    </div>
  )
}
