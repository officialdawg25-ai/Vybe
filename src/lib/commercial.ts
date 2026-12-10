import { supabase } from './supabase'

/** Commercial model (migration 47). Prices and commission rates live in the database and are set by admins; the app
 *  only reads and shows them. Nothing here computes what VYBE keeps from a sale: that is commission_for() on the server. */

export const PRODUCTS = [['music_sale', 'Music sales'], ['booking', 'Bookings'], ['stage_ticket', 'Stage tickets'], ['tip', 'Tips'], ['community_plan', 'Community plans']] as const
export type Product = (typeof PRODUCTS)[number][0]
export type Rates = Partial<Record<Product, number | null>>
export interface Plan { id: string; name: string; description: string; price_cents: number | null; currency: string; billing_interval: 'month' | 'year'; active: boolean; rates: Rates }
export interface RateRow { id: string; plan_id: string; product: Product; commission_bps: number; effective_from: string; retired_at: string | null; note: string; created_at: string }

const must = <T,>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data }

/** Basis points as a percentage people read: 1000 → "10%", 750 → "7.5%". */
export const pct = (bps: number | null | undefined) => bps == null ? '—' : `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`
export const rand = (cents: number) => `R${(cents / 100).toLocaleString('en-ZA', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
export const priceLabel = (p: Pick<Plan, 'price_cents' | 'billing_interval'>) =>
  p.price_cents == null ? 'No price set' : p.price_cents === 0 ? 'Free' : `${rand(p.price_cents)} / ${p.billing_interval}`

export const commercialTerms = async () => (must(await supabase.rpc('commercial_terms')) ?? []) as Plan[]
export const myCommercialTerms = async () => must(await supabase.rpc('my_commercial_terms')) as { plan: string; rates: Rates }

export const rateHistory = async () =>
  must(await supabase.from('commission_rates').select('id,plan_id,product,commission_bps,effective_from,retired_at,note,created_at').order('effective_from', { ascending: false }).limit(200)) as RateRow[]

export const adminSetPlan = async (p: { id: string; name?: string; description?: string; price_cents?: number | null; billing_interval?: 'month' | 'year'; active?: boolean }) =>
  must(await supabase.rpc('admin_set_plan', { p }))
export const adminSetCommission = async (plan: string, product: Product, bps: number, note: string, from: string | null = null) =>
  must(await supabase.rpc('admin_set_commission', { p_plan: plan, p_product: product, p_bps: bps, p_note: note, p_from: from }))

/** "7.5" → 750 basis points; null when it is not a number between 0 and 10. */
export function bpsFromPercent(s: string): number | null {
  const t = s.trim().replace(',', '.').replace(/%$/, '')
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) return null
  const bps = Math.round(Number(t) * 100)
  return bps >= 0 && bps <= 1000 ? bps : null
}
/** "99" or "99.50" → cents; null when it is not a valid amount. */
export function centsFromRand(s: string): number | null {
  const t = s.trim().replace(/^R\s*/i, '').replace(/[\s,]/g, '')
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(t)) return null
  return Math.round(Number(t) * 100)
}
