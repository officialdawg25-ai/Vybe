import { useEffect, useState } from 'react'
import { PayConsent } from '../PayConsent'
import { Link, useSearchParams } from 'react-router-dom'
import { Download } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { signedFileUrl } from '../../lib/media'
import { money, startPayment, submitCheckout } from '../../lib/tickets'
import { errMsg, toast } from '../../ui'
import { FULFILMENT_LABEL, ORDER_COLS, optional, type Enquiry, type ShopOrder } from '../../lib/org'
import { when } from './shared'
import './org.css'

type Order = ShopOrder & { expires_at: string; organizations: { name: string; slug: string } | null } & { org_slots?: { starts_at: string } | null }
type Ask = Enquiry & { organizations: { name: string; slug: string } | null }

/** The buyer's side: what they ordered from organisations, their files, and the replies to what they asked. */
export default function MyShop() {
  const { uid } = useAuth()
  const [params] = useSearchParams()
  const back = params.get('shop')
  const [agreed, setAgreed] = useState(false)
  const d = useAsync(async () => {
    const orders = await optional<Order[]>(supabase.from('shop_orders').select(`${ORDER_COLS},expires_at,organizations(name,slug),org_slots(starts_at)`).eq('buyer', uid!).order('created_at', { ascending: false }).limit(30))
    if (!orders) return null
    const asks = (await optional<Ask[]>(supabase.from('org_enquiries').select('id,organization_id,listing_id,from_user,message,preferred_at,status,reply,created_at,organizations(name,slug)').eq('from_user', uid!).order('created_at', { ascending: false }).limit(20))) ?? []
    const digital = orders.filter(o => o.status === 'paid' && o.kind === 'digital').map(o => o.listing_id)
    const files = digital.length ? (await optional<{ id: string; listing_id: string; path: string; name: string }[]>(supabase.from('org_listing_files').select('id,listing_id,path,name').in('listing_id', digital))) ?? [] : []
    return { orders, asks, files }
  }, [uid])
  // The payment provider notifies our server, not this page: look again for a while after coming back from it.
  const waiting = Boolean(back && !params.get('cancelled') && d.data?.orders.some(o => o.id === back && o.status === 'pending'))
  useEffect(() => {
    if (!waiting) return
    const t = window.setInterval(d.reload, 4000), stop = window.setTimeout(() => window.clearInterval(t), 90_000)
    return () => { window.clearInterval(t); window.clearTimeout(stop) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting])
  if (!d.data || (!d.data.orders.length && !d.data.asks.length)) return null
  const { orders, asks, files } = d.data
  const act = async (fn: string, args: Record<string, unknown>, done: string) => { const { error } = await supabase.rpc(fn, args); if (error) toast(errMsg(error)); else { toast(done); d.reload() } }
  const pay = async (id: string) => { try { submitCheckout(await startPayment(id)) } catch (e) { toast(errMsg(e)) } }
  const download = async (path: string, name: string) => {
    const url = await signedFileUrl(path, name)
    if (!url) return toast('The file could not be opened. Try again.')
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  }
  // Orders abandoned before paying are not worth a line unless the buyer has just come back from one.
  const shown = orders.filter(o => o.status === 'paid' || o.status === 'refunded' || o.id === back || (o.status === 'pending' && new Date(o.expires_at).getTime() > Date.now()))
  return (
    <section id="shop" aria-label="Shop orders and enquiries">
      {shown.length > 0 && <><h2 className="t-section os-sub">Shop orders</h2>
        {waiting && <p className="notice" role="status">Waiting for the payment provider to confirm…</p>}
        {shown.some(o => o.status === 'pending' && new Date(o.expires_at).getTime() > Date.now()) && <PayConsent kind="shop" agreed={agreed} onAgreed={setAgreed} />}
        <ul className="os-list">{shown.map(o => (
          <li key={o.id} className="os-enq">
            <p><b>{o.title}{o.qty > 1 && ` × ${o.qty}`}</b></p>
            {o.org_slots && <p>Booked for {when(o.org_slots.starts_at)}</p>}
            <p className="t-meta">{o.organizations && <Link to={`/app/pages/${o.organizations.slug}`}>{o.organizations.name}</Link>} · {when(o.created_at)} · {o.total_cents ? money(o.total_cents) : 'Free'}</p>
            <span className={`os-state ${o.status === 'paid' ? 'published' : o.status === 'pending' ? 'pending' : 'bad'}`}>{o.status === 'paid' ? (o.refund_requested_at ? 'Refund being arranged' : FULFILMENT_LABEL[o.fulfilment]) : o.status === 'pending' ? 'Not paid yet' : o.status}</span>
            <div className="os-actions">
              {o.status === 'pending' && new Date(o.expires_at).getTime() > Date.now() && <button type="button" className="btn sm primary" disabled={!agreed} onClick={() => void pay(o.id)}>Pay now</button>}
              {files.filter(f => f.listing_id === o.listing_id && o.status === 'paid').map(f => <button key={f.id} type="button" className="btn sm" onClick={() => void download(f.path, f.name)}><Download size={14} aria-hidden /> {f.name}</button>)}
              {o.status === 'paid' && o.fulfilment !== 'completed' && !o.refund_requested_at && <>
                {o.kind !== 'digital' && <button type="button" className="btn sm" onClick={() => { if (confirm('Confirm you received this order? The seller can then be paid.')) void act('shop_confirm_received', { p_order: o.id }, 'Thank you') }}>I received it</button>}
                {o.total_cents > 0 && <button type="button" className="btn sm ghost" onClick={() => { const why = prompt('What went wrong? VYBE reviews refund requests.'); if (why) void act('shop_request_refund', { p_order: o.id, p_reason: why }, 'Refund request sent') }}>Ask for a refund</button>}
              </>}
            </div>
          </li>))}</ul></>}
      {asks.length > 0 && <><h2 className="t-section os-sub">Your enquiries</h2>
        <ul className="os-list">{asks.map(a => (
          <li key={a.id} className="os-enq">
            <p className="t-meta">{a.organizations && <Link to={`/app/pages/${a.organizations.slug}`}>{a.organizations.name}</Link>} · {when(a.created_at)}</p>
            <p style={{ whiteSpace: 'pre-wrap' }}>{a.message}</p>
            {a.reply && <p className="os-reply">{a.reply}</p>}
            <span className={`os-state ${a.status === 'open' ? 'pending' : a.status === 'declined' ? 'bad' : 'published'}`}>{a.status === 'open' ? 'Waiting for a reply' : a.status}</span>
          </li>))}</ul></>}
    </section>
  )
}
