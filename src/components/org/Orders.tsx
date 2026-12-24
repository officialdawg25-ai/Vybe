import { BackSheet } from './BackSheet'
import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { money } from '../../lib/tickets'
import { Empty, ErrorState, Spinner, errMsg, toast } from '../../ui'
import { FULFILMENT_LABEL, ORDER_COLS, nextSteps, optional, profilesById, type ShopOrder } from '../../lib/org'
import { NeedsUpdate, when } from './shared'

type Row = ShopOrder & { who: string; org_slots?: { starts_at: string } | null }
export function Orders({ orgId }: { orgId: string }) {
  const [open, setOpen] = useState<Row | null>(null)
  const list = useAsync(async () => {
    const rows = await optional<(ShopOrder & { org_slots?: { starts_at: string } | null })[]>(supabase.from('shop_orders').select(`${ORDER_COLS},org_slots(starts_at)`).eq('organization_id', orgId).in('status', ['paid', 'refunded']).order('created_at', { ascending: false }).limit(100))
    if (!rows) return null
    const people = await profilesById(rows.map(r => r.buyer))
    return rows.map(r => ({ ...r, who: people.get(r.buyer)?.username ?? 'someone' }))
  }, [orgId])
  const act = async (fn: string, args: Record<string, unknown>, done: string) => {
    const { error } = await supabase.rpc(fn, args)
    if (error) return toast(errMsg(error))
    toast(done); setOpen(null); list.reload()
  }
  if (list.loading && !list.data) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data) return <NeedsUpdate />
  return (
    <section aria-labelledby="os-or">
      <div className="os-head"><h2 id="os-or" className="t-section">Orders</h2></div>
      {!list.data.length ? <Empty title="No orders yet">Orders for your listings appear here as soon as they are paid.</Empty> : (
        <ul className="os-list">{list.data.map(o => (
          <li key={o.id}><button type="button" className="os-row" onClick={() => setOpen(o)}>
            <span className="grow"><b>{o.title}{o.qty > 1 && ` × ${o.qty}`}</b><span className="t-meta">@{o.who} · {when(o.created_at)} · {o.total_cents ? money(o.subtotal_cents) : 'Free'}</span></span>
            <span className={`os-state ${o.status === 'refunded' || o.refund_requested_at ? 'bad' : o.fulfilment === 'new' ? 'pending' : 'published'}`}>{o.status === 'refunded' ? 'Refunded' : o.refund_requested_at ? 'Refund asked' : FULFILMENT_LABEL[o.fulfilment]}</span>
          </button></li>))}</ul>
      )}
      <p className="t-meta">Money for an order becomes payable after the buyer confirms it arrived (or 7 days after you mark it delivered), plus the usual holding days.</p>
      {open && (
        <BackSheet title={open.title} onClose={() => setOpen(null)}>
          <dl className="os-dl">
            <dt>Buyer</dt><dd>@{open.who}</dd>
            {open.org_slots && <><dt>Booked for</dt><dd>{when(open.org_slots.starts_at)}</dd></>}
            {open.contact.name && <><dt>Name</dt><dd>{open.contact.name}</dd></>}
            {open.contact.phone && <><dt>Phone</dt><dd>{open.contact.phone}</dd></>}
            {open.contact.address && <><dt>Deliver to</dt><dd>{open.contact.address}</dd></>}
            {open.contact.note && <><dt>Note</dt><dd>{open.contact.note}</dd></>}
            <dt>Your share</dt><dd>{money(open.subtotal_cents)}</dd>
            <dt>Progress</dt><dd>{FULFILMENT_LABEL[open.fulfilment]}</dd>
            {open.refund_reason && <><dt>Refund reason</dt><dd>{open.refund_reason}</dd></>}
          </dl>
          <p className="t-meta">Use these details only to fulfil this order.</p>
          <div className="os-actions">
            {nextSteps(open).map(s => <button key={s.state} type="button" className="btn primary" onClick={() => void act('shop_set_fulfilment', { p_order: open.id, p_state: s.state }, 'Updated')}>{s.label}</button>)}
            {open.status === 'paid' && open.total_cents > 0 && !open.refund_requested_at && <button type="button" className="btn ghost" onClick={() => {
              const why = prompt('Why can’t you fulfil this order? VYBE will return the money to the buyer.')
              if (why) void act('shop_request_refund', { p_order: open.id, p_reason: why }, 'Sent to VYBE to refund')
            }}>Can’t fulfil: refund</button>}
          </div>
        </BackSheet>
      )}
    </section>
  )
}
