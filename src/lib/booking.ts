import { supabase } from './supabase'
import { money } from './tickets'

/**
 * VYBE Protected Booking: client side of migrations 43-46. The database decides who may do what, what the money is, which
 * deadline applies and what a ruling means; this file asks, and presents what it says. No amount on screen is invented here
 * except the preview of the price (which mirrors the server's arithmetic and is always replaced by the server's numbers).
 *
 * Wording rule: VYBE collects the payment into its own account and holds it until the service is confirmed or a reviewer
 * decides. It is not a bank escrow, so no screen calls it that. The label is HELD_LABEL.
 */
export const HELD_LABEL = 'Payment held by VYBE'

export type BookingStatus =
  | 'requested' | 'countered' | 'accepted' | 'deposit_secured' | 'fully_secured' | 'in_service' | 'awaiting_confirmation' | 'confirmed' | 'disputed'
  | 'settled' | 'refunded' | 'partially_settled' | 'declined' | 'withdrawn' | 'expired' | 'cancelled_by_client' | 'cancelled_by_artist' | 'payment_default'
export type Party = 'client' | 'artist'
export type Policy = 'flexible' | 'moderate' | 'strict'

export interface Booking {
  id: string; artist_org: string; client: string; title: string; venue: string; starts_at: string; ends_at: string; fee_cents: number
  buyer_fee_bps: number; deposit_bps: number; cancellation_policy: Policy; balance_due_at: string | null; status: BookingStatus; version: number
  held_cents: number; held_fee_cents: number; refund_due_cents: number; refunded_at: string | null; refund_ref: string | null
  release_eligible_at: string | null; confirmed_at: string | null; created_at: string; updated_at: string
}
export interface Allocation { id: string; booking_id: string; kind: 'deposit' | 'balance'; amount_cents: number; fee_cents: number; total_cents: number; due_at: string; status: 'pending' | 'secured' | 'released' | 'refund_due' | 'refunded' | 'void'; secured_at: string | null }
export interface Terms { booking_id: string; version: number; proposed_by: string; body: string; sha256: string; created_at: string }
export interface Signature { booking_id: string; version: number; role: Party; signer: string; terms_sha256: string; signed_at: string }
export interface AuditEvent { id: number; kind: string; detail: Record<string, unknown>; created_at: string }
export interface Dispute {
  id: string; booking_id: string; raised_by: string | null; kind: string; reason: string; status: 'open' | 'in_review' | 'ruled' | 'appealed' | 'executed' | 'closed'
  response_due_at: string | null; evidence_due_at: string | null; opened_at: string; ruled_at: string | null; appeal_until: string | null; appeal_count: number
  assigned_to: string | null; ruling: Ruling | null; executed_at: string | null; frozen?: Record<string, unknown>
}
export interface Ruling { artist_cents: number; refund_cents: number; fee_refund_cents: number; outcome: string; reasoning: string; needs_second?: boolean; proposed_by?: string; confirmed_by?: string }
export interface Review { id: number; dispute_id: string; stage: string; outcome: string; artist_cents: number; refund_cents: number; fee_refund_cents: number; reasoning: string; created_at: string }
export interface Statement { id: number; dispute_id: string; party: string; body: string; created_at: string }
export interface Evidence { id: string; kind: string; role: string; file_path: string | null; sha256: string | null; size_bytes: number | null; mime: string | null; note: string; captured_at: string | null; created_at: string; verification: string }
export interface Assessment {
  agreed_minutes: number; recorded_minutes: number | null; client_observed_minutes: number | null; checked_in: boolean; gaps: string[]
  artist_declaration: string | null; client_declaration: string | null; witness_declarations: string[]; evidence_items: number; evidence_files: number; status: 'both_confirm' | 'incomplete' | 'conflict'
}
export interface Eligibility {
  decision: string; cta: 'book' | 'complete_setup' | 'verify_identity' | 'restricted' | 'unavailable'; reasons: string[]; checks: Record<string, boolean>
  min_fee_cents: number | null; lead_time_days: number | null; services: string[]; deposit_bps: number | null; cancellation_policy: Policy | null; buyer_fee_bps: number
}

export const STATUS_TEXT: Record<BookingStatus, string> = {
  requested: 'Waiting for the artist', countered: 'New terms to review', accepted: 'Signed. Deposit due', deposit_secured: 'Deposit paid. Balance due', fully_secured: 'Fully paid',
  in_service: 'Service under way', awaiting_confirmation: 'Waiting for confirmation', confirmed: 'Confirmed. Releasing soon', disputed: 'In the Resolution Centre',
  settled: 'Completed', refunded: 'Refunded', partially_settled: 'Completed (shared)', declined: 'Declined', withdrawn: 'Withdrawn', expired: 'Expired',
  cancelled_by_client: 'Cancelled by the client', cancelled_by_artist: 'Cancelled by the artist', payment_default: 'Payment missed',
}
/** Which statuses are over (nothing more will happen except a refund being paid out). */
export const FINISHED: BookingStatus[] = ['settled', 'refunded', 'partially_settled', 'declined', 'withdrawn', 'expired', 'cancelled_by_client', 'cancelled_by_artist', 'payment_default']
export const statusTone = (s: BookingStatus): 'ok' | 'warn' | 'bad' | 'idle' =>
  s === 'disputed' || s === 'payment_default' ? 'bad' : ['settled', 'confirmed', 'fully_secured', 'in_service'].includes(s) ? 'ok' : FINISHED.includes(s) ? 'idle' : 'warn'

export const POLICY_TEXT: Record<Policy, string> = {
  flexible: 'Flexible: if the client cancels 14 or more days before, everything paid is refunded; 7 to 13 days, half of the fee paid; less than 7 days, none of the fee.',
  moderate: 'Moderate: if the client cancels 30 or more days before, everything paid is refunded; 14 to 29 days, half of the fee paid; less than 14 days, none of the fee.',
  strict: 'Strict: if the client cancels 60 or more days before, half of the fee paid is refunded; less than 60 days, none. If the artist cancels, the client always gets everything back, booking fee included.',
}
export const DECLARATION_TEXT: Record<string, string> = {
  delivered: 'The service was delivered', partially_delivered: 'It was only partly delivered', not_delivered: 'It was not delivered', needs_evidence: 'I need to add evidence first',
}
export const GAP_TEXT: Record<string, string> = {
  no_arrival_confirmation: 'No arrival check-in', late_arrival: 'Arrived more than 30 minutes late', artist_did_not_record_start_and_end: 'The artist did not record start and end times',
  recorded_duration_shorter_than_agreed: 'Recorded time is shorter than agreed', artist_and_client_durations_differ: 'The two sides recorded different durations',
}
export const DISPUTE_KIND: Record<string, string> = {
  conflict: 'The two sides disagree', no_response: 'No confirmation after the service', artist_no_show: 'The artist did not arrive', non_delivery_claim: 'The service was not delivered',
  delivery_claim: 'The service was delivered but is not confirmed', payment: 'A payment problem', other: 'Something else',
}
export const EVENT_TEXT: Record<string, string> = {
  requested: 'Booking requested', terms_proposed: 'New terms proposed', accepted: 'Both sides signed', payment_started: 'A payment was started', payment_secured: 'A payment was secured',
  payment_late_refund_due: 'A late payment is owed back', cancelled: 'Cancelled', declined: 'Declined', request_expired: 'The request lapsed', deposit_expired: 'The deposit was not paid in time',
  payment_default: 'The balance was not paid in time', checked_in: 'The artist’s arrival was confirmed', milestone: 'A time was recorded', confirmed_by_both: 'Both sides confirmed delivery',
  dispute_opened: 'A dispute was opened', dispute_statement: 'A statement was added', dispute_claimed: 'A reviewer took the case', ruled: 'A reviewer ruled', dispute_appealed: 'The ruling was appealed',
  ruling_executed: 'The ruling was carried out', settled: 'The payment was settled', refund_paid: 'The refund was paid back through PayFast', artist_completion_overdue: 'The artist has not confirmed the service yet',
  client_confirmation_overdue: 'The client has not confirmed the service yet', ruling_proposed: 'A ruling was proposed', ruling_rejected_by_second_reviewer: 'A second reviewer asked for a new look',
}
export const eventText = (k: string) => EVENT_TEXT[k] ?? k.replace(/^declared_/, 'Declared: ').replace(/_/g, ' ')

/** The same arithmetic as the database (rounded to the cent, the fee split between deposit and balance in proportion). The server's allocations always win. */
export function priceBreakdown(feeCents: number, feeBps: number, depositBps: number) {
  const fee = Math.round(feeCents * feeBps / 10000)
  const dep = Math.round(feeCents * depositBps / 10000)
  const depFee = Math.round(fee * dep / feeCents)
  const balance = feeCents - dep
  return { fee, total: feeCents + fee, deposit: dep, depositFee: depFee, depositTotal: dep + depFee, balance, balanceFee: fee - depFee, balanceTotal: balance + (fee - depFee) }
}

export const feePercent = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)} %`
export const when = (iso: string) => new Date(iso).toLocaleString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
export const dateOnly = (iso: string) => new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })

/** "in 3 days", "2 hours ago": for deadlines. */
export function relative(iso: string, now = Date.now()) {
  const d = Date.parse(iso) - now, a = Math.abs(d), m = Math.round(a / 60000)
  const t = m < 90 ? `${Math.max(1, m)} min` : m < 36 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`
  return d >= 0 ? `in ${t}` : `${t} ago`
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
}

export async function rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}

export interface Names { orgs: Record<string, { name: string; slug: string; avatar_path: string | null }>; people: Record<string, { username: string; display_name: string | null }> }
/** Names for a set of bookings (separate lookups, so they work whatever the foreign-key names are). */
export async function namesFor(list: Pick<Booking, 'artist_org' | 'client'>[]): Promise<Names> {
  const orgIds = [...new Set(list.map(b => b.artist_org))], uids = [...new Set(list.map(b => b.client))]
  const [o, p] = await Promise.all([
    orgIds.length ? supabase.from('organizations').select('id,name,slug,avatar_path').in('id', orgIds) : Promise.resolve({ data: [], error: null }),
    uids.length ? supabase.from('profiles').select('id,username,display_name').in('id', uids) : Promise.resolve({ data: [], error: null }),
  ])
  const orgs: Names['orgs'] = {}, people: Names['people'] = {}
  for (const r of (o.data ?? []) as { id: string; name: string; slug: string; avatar_path: string | null }[]) orgs[r.id] = r
  for (const r of (p.data ?? []) as { id: string; username: string; display_name: string | null }[]) people[r.id] = r
  return { orgs, people }
}

/** What the signed-in person should do next, in one sentence. Pure so it can be tested; the database enforces every step regardless. */
export function nextStep(b: Pick<Booking, 'status' | 'starts_at' | 'ends_at'>, party: Party, allocations: Allocation[], signedByMe: boolean, now = Date.now()): { title: string; detail: string } | null {
  const pending = allocations.find(a => a.status === 'pending')
  switch (b.status) {
    case 'requested': return party === 'artist' ? { title: 'Review and sign', detail: 'Read the terms. You can sign them, send changes, or decline.' } : { title: 'Waiting for the artist', detail: 'You have signed. The artist can sign, send changes or decline.' }
    case 'countered': return signedByMe ? { title: 'Waiting for the other side', detail: 'You signed these terms. The other side has not yet.' } : { title: 'New terms to review', detail: 'Read what changed, then sign, send changes or decline.' }
    case 'accepted': return party === 'client' ? { title: `Pay the deposit by ${pending ? when(pending.due_at) : 'the due date'}`, detail: 'Your booking is not secured until the deposit is paid. If it is not paid in time, the booking lapses.' } : { title: 'Waiting for the deposit', detail: 'The client has to pay the deposit before the date shown.' }
    case 'deposit_secured': return party === 'client' ? { title: `Pay the balance by ${pending ? when(pending.due_at) : 'the due date'}`, detail: 'If the balance is not paid in time, the cancellation terms apply to what you have paid.' } : { title: 'Waiting for the balance', detail: 'The deposit is held. The balance is due before the date.' }
    case 'fully_secured': return now < Date.parse(b.starts_at) ? { title: 'All paid. Nothing to do yet', detail: 'On the day, the artist shows a check-in code and the client confirms it.' } : party === 'artist' ? { title: 'Check in now', detail: 'Show the check-in code to the client so they can confirm you arrived.' } : { title: 'Confirm the artist’s arrival', detail: 'Scan the artist’s check-in code when they arrive.' }
    case 'in_service': return now < Date.parse(b.ends_at) ? { title: 'Service under way', detail: 'Record when it starts and ends. After it ends, each side confirms how it went.' } : { title: 'Confirm how it went', detail: 'Say whether the service was delivered. Money is only released when both sides agree.' }
    case 'awaiting_confirmation': return { title: 'Confirm how it went', detail: 'Both sides say whether the service was delivered. If you disagree, a reviewer decides.' }
    case 'confirmed': return { title: 'Both confirmed', detail: 'The payment is released after a short hold, unless someone raises a problem.' }
    case 'disputed': return { title: 'A reviewer will decide', detail: 'Add your statement and evidence. The money stays held until then.' }
    default: return null
  }
}

/** Which of these actions the person can use right now (the database re-checks each). */
export const canCancel = (b: Pick<Booking, 'status' | 'starts_at'>, now = Date.now()) => ['accepted', 'deposit_secured', 'fully_secured'].includes(b.status) && Date.parse(b.starts_at) > now
export const canDispute = (b: Pick<Booking, 'status' | 'held_cents'>) => !['requested', 'countered', 'declined', 'withdrawn', 'expired', 'settled', 'refunded', 'partially_settled', 'cancelled_by_client', 'cancelled_by_artist'].includes(b.status) && b.held_cents > 0

export { money }
