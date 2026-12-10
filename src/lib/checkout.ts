import { supabase } from './supabase'
import { callFunction } from './functions'
import { submitCheckout, type Checkout, type Provider } from './tickets'

/**
 * Checkout for plans (update 96): Studio, creator and community plans pay through the same path as everything else VYBE
 * sells (an order priced by the server, then pay-start and the provider's page). The browser only says which plan and
 * which provider; it never sends a price.
 */
export type PlanKind = 'studio' | 'creator' | 'community'
export interface PlanOffer {
  kind: PlanKind; id: string; name: string; description: string; price_cents: number; currency: string; period_days: number
  benefits?: string[]; community?: { id: string; name: string }; on_sale: boolean; reason: string | null
}
export interface PlanOrder { id: string; plan_kind: PlanKind; plan_id: string | null; community_plan_id: string | null; period_days: number; total_cents: number; provider: Provider; status: 'pending' | 'paid' | 'failed' | 'cancelled' | 'expired'; created_at: string; paid_at: string | null }

const missing = (m: string) => /Could not find the function|schema cache|does not exist/i.test(m)
const fail = (e: { message: string } | null) => { if (e) throw new Error(missing(e.message) ? 'Checkout for plans needs the latest VYBE update on the server.' : e.message) }

export async function planOffer(kind: PlanKind, id: string): Promise<PlanOffer> {
  const { data, error } = await supabase.rpc('plan_offer', { p_kind: kind, p_plan: id }); fail(error); return data as PlanOffer
}
/** Creates (or, with the same key, finds) the order, then hands the browser to the provider. */
export async function payForPlan(kind: PlanKind, id: string, provider: Provider, idem: string) {
  const { data, error } = await supabase.rpc('create_plan_order', { p_kind: kind, p_plan: id, p_provider: provider, p_idem: idem }); fail(error)
  const o = data as { id: string; status: string }
  if (o.status !== 'pending') throw new Error(`That order is already ${o.status}. Try again.`)
  submitCheckout(await callFunction<Checkout>('pay-start', { order_id: o.id }))
}
export async function planOrder(id: string): Promise<PlanOrder | null> {
  const { data, error } = await supabase.from('plan_orders').select('id,plan_kind,plan_id,community_plan_id,period_days,total_cents,provider,status,created_at,paid_at').eq('id', id).maybeSingle(); fail(error)
  return data as PlanOrder | null
}
