import { supabase } from './supabase'
import { callFunction } from './functions'
import { money } from './tickets'

export { money }
export interface Balance { gross_sales_cents: number; settled_sales_cents: number; refunds_and_chargebacks_cents: number; paid_out_cents: number; pending_payout_cents: number; open_disputes_cents: number; balance_cents: number; available_cents: number; min_payout_cents: number; hold_days: number }
/** What was sold, VYBE's fee and the seller's share (migration 116). Null before that update is applied. */
export interface Earnings {
  gross_cents: number; fee_cents: number; net_cents: number; tickets_sold: number
  by_source: { source: string; sales: number; gross_cents: number; fee_cents: number; net_cents: number }[]
  by_event: { event_id: string; title: string; orders: number; tickets: number; gross_cents: number; fee_cents: number; net_cents: number; min_bps: number | null; max_bps: number | null }[]
}
export async function earnings(orgId: string | null): Promise<Earnings | null> {
  const { data, error } = await supabase.rpc('payout_earnings', { p_org: orgId })
  if (error) { if (/payout_earnings|schema cache|does not exist|PGRST202/i.test(`${error.code} ${error.message}`)) return null; throw new Error(error.message) }
  const e = data as Earnings
  const n = (x: unknown) => Number(x ?? 0)
  return { ...e, gross_cents: n(e.gross_cents), fee_cents: n(e.fee_cents), net_cents: n(e.net_cents), tickets_sold: n(e.tickets_sold),
    by_source: (e.by_source ?? []).map(r => ({ ...r, gross_cents: n(r.gross_cents), fee_cents: n(r.fee_cents), net_cents: n(r.net_cents) })),
    by_event: (e.by_event ?? []).map(r => ({ ...r, gross_cents: n(r.gross_cents), fee_cents: n(r.fee_cents), net_cents: n(r.net_cents), tickets: n(r.tickets) })) }
}
/** "5 %", or "5–7.5 %" when an event sold under more than one rate. */
export function rateLabel(min: number | null, max: number | null) {
  if (min == null || max == null) return ''
  const p = (b: number) => `${(b / 100).toLocaleString('en-ZA', { maximumFractionDigits: 2 })}`
  return min === max ? `${p(min)} %` : `${p(min)}–${p(max)} %`
}
export const SOURCE_LABEL: Record<string, string> = { tickets: 'Event tickets', bookings: 'Bookings', stage: 'Stage passes', plans: 'Plans and memberships', shop: 'Shop', other: 'Other' }

export interface RefundRow { id: string; order_id: string; kind: string; status: string; ticket_amount_cents: number; fee_amount_cents: number; reason: string; error: string | null; created_at: string; provider_ref?: string | null; orders?: { id: string; event_id: string; buyer: string; total_cents: number; events: { title: string } | null; profiles?: { username: string; display_name: string } | null } }

export const REFUND_LABEL: Record<string, string> = { requested: 'Waiting for the organizer', approved: 'Approved — processing', processing: 'Processing', succeeded: 'Refunded', failed: 'Failed', rejected: 'Declined', manual_required: 'Approved — being completed by VYBE staff' }

/** Hands an approved refund to the edge function (it talks to the payment provider). Returns the outcome. */
export async function processRefund(refundId: string): Promise<'succeeded' | 'manual_required'> {
  const r = await callFunction<{ status: 'succeeded' | 'manual_required' }>('refund-process', { refund_id: refundId })
  return r.status
}

export async function requestRefund(orderId: string, reason: string, tickets?: string[]) {
  const { data, error } = await supabase.rpc('request_refund', { p_order: orderId, p_reason: reason, p_tickets: tickets ?? null })
  if (error) throw new Error(error.message)
  const r = data as { id: string; status: string; ticket_amount_cents: number }
  if (r.status === 'approved') { try { await processRefund(r.id) } catch { /* the queue retries; the refund stays approved */ } }
  return r
}

/** Processes every approved refund for an event (used after cancelling it). Returns counts. */
export async function processApprovedForEvent(eventId: string) {
  const { data } = await supabase.from('refunds').select('id,orders!inner(event_id)').eq('status', 'approved').eq('orders.event_id', eventId).limit(500)
  let done = 0, manual = 0, failed = 0
  for (const r of (data ?? []) as { id: string }[]) {
    try { (await processRefund(r.id)) === 'succeeded' ? done++ : manual++ } catch { failed++ }
  }
  return { done, manual, failed }
}

/** CSV text. Text cells a spreadsheet would run as a formula (=, +, -, @ …) get a leading apostrophe; numbers stay numbers. */
export function toCsv(rows: (string | number)[][]) {
  return rows.map(r => r.map(c => {
    let s = String(c)
    if (typeof c === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }).join(',')).join('\n')
}
export function download(name: string, content: string, type = 'text/csv') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href)
}
