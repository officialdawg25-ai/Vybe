import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { money } from '../../lib/tickets'
import { Spinner, errMsg, toast } from '../../ui'
import { ORDER_COLS, optional, type ShopOrder } from '../../lib/org'

type Row = ShopOrder & { organizations: { name: string } | null }

/** Staff: switch paid checkout for organisation listings on or off, and record refunds that were asked for. */
export default function AdminShop() {
  const d = useAsync(async () => {
    const state = await optional<{ checkout: boolean }>(supabase.rpc('shop_state'))
    if (!state) return null
    const refunds = (await optional<Row[]>(supabase.from('shop_orders').select(`${ORDER_COLS},organizations(name)`).eq('status', 'paid').not('refund_requested_at', 'is', null).order('refund_requested_at').limit(50))) ?? []
    return { on: Boolean(state.checkout), refunds }
  }, [])
  const [busy, submit] = useSubmit()
  if (d.loading && !d.data) return <Spinner />
  if (!d.data) return null
  const { on, refunds } = d.data
  const set = () => submit(async () => {
    if (!on && !confirm('Open paid checkout for organisation listings? Members will be able to pay real money for products and services, collected by VYBE. You are then responsible for refunds and delivery disputes.')) return
    const { error } = await supabase.rpc('admin_set_shop_checkout', { p_enabled: !on })
    if (error) toast(errMsg(error)); else { toast(on ? 'Checkout closed' : 'Checkout is open'); d.reload() }
  })
  const refunded = (id: string) => submit(async () => {
    const ref = prompt('Refund the buyer in PayFast or Ozow first, then enter that refund’s reference.')
    if (!ref) return
    const { error } = await supabase.rpc('admin_refund_shop_order', { p_order: id, p_reference: ref })
    if (error) toast(errMsg(error)); else { toast('Recorded'); d.reload() }
  })
  return (
    <section className="card" aria-labelledby="adm-shop">
      <h2 id="adm-shop" className="t-section">Organisation shop checkout</h2>
      <p className="t-meta">{on ? 'Open: members can pay for listings.' : 'Closed: listings show, free items work and buyers send enquiries, but no money is taken.'} The same service fee as tickets applies.</p>
      <button type="button" className={`btn ${on ? 'danger' : 'primary'}`} disabled={busy} onClick={set}>{on ? 'Close checkout' : 'Open checkout'}</button>
      {refunds.length > 0 && <div className="list">{refunds.map(o => (
        <div key={o.id} className="item">
          <div className="t-name">{o.title} · {money(o.total_cents)}</div>
          <div className="t-meta">{o.organizations?.name}: {o.refund_reason}</div>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void refunded(o.id)}>Record refund</button>
        </div>))}</div>}
    </section>
  )
}
