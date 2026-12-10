import { supabase } from './supabase'
import { callFunction } from './functions'
import type { Checkout, Provider } from './tickets'

/** VYBE CONNECT (migration 49). Every state change is a database function; the price split (commission, VAT, what the
 *  creator keeps) is fixed by the server when the creator accepts. The app shows those numbers and never computes them. */

export interface Service { id: string; creator: string; title: string; description: string; duration_minutes: number; price_cents: number | null; active: boolean; sort: number }
export type BookingStatus = 'requested' | 'awaiting_payment' | 'confirmed' | 'completed' | 'declined' | 'cancelled' | 'disputed'
export interface Booking {
  id: string; client: string; creator: string; service_id: string | null; title: string; starts_at: string; duration_minutes: number; location: string; message: string
  status: BookingStatus; price_cents: number | null; commission_bps: number | null; commission_cents: number | null; commission_vat_cents: number | null; creator_net_cents: number | null
  creator_note: string; paid_at: string | null; completed_at: string | null; cancel_reason: string; cancelled_by: string | null; issue_note: string
  refund_due_cents: number; refunded_at: string | null; created_at: string
}
export interface Person { id: string; username: string; display_name: string; avatar_path: string | null }

export const STATUS_LABEL: Record<BookingStatus, string> = {
  requested: 'Waiting for the creator', awaiting_payment: 'Accepted, waiting for payment', confirmed: 'Confirmed and paid', completed: 'Completed',
  declined: 'Declined', cancelled: 'Cancelled', disputed: 'Problem reported, VYBE is reviewing',
}

const must = <T,>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data }
const COLS = 'id,client,creator,service_id,title,starts_at,duration_minutes,location,message,status,price_cents,commission_bps,commission_cents,commission_vat_cents,creator_net_cents,creator_note,paid_at,completed_at,cancel_reason,cancelled_by,issue_note,refund_due_cents,refunded_at,created_at'

export const listServices = async (creator: string) =>
  must(await supabase.from('booking_services').select('id,creator,title,description,duration_minutes,price_cents,active,sort').eq('creator', creator).order('sort').order('created_at')) as Service[]
export const addService = async (s: Pick<Service, 'title' | 'description' | 'duration_minutes' | 'price_cents'>, sort: number) =>
  must(await supabase.from('booking_services').insert({ ...s, title: s.title.trim(), description: s.description.trim(), sort }))
export const updateService = async (id: string, s: Partial<Pick<Service, 'title' | 'description' | 'duration_minutes' | 'price_cents' | 'active'>>) =>
  must(await supabase.from('booking_services').update(s).eq('id', id))
export const removeService = async (id: string) => must(await supabase.from('booking_services').delete().eq('id', id))

export const findCreator = async (username: string) =>
  must(await supabase.from('profiles').select('id,username,display_name,avatar_path').ilike('username', username).maybeSingle()) as Person | null

export const requestBooking = async (creator: string, service: string | null, startsAt: string, duration: number | null, location: string, message: string) =>
  must(await supabase.rpc('booking_request', { p_creator: creator, p_service: service, p_starts_at: startsAt, p_duration: duration, p_location: location, p_message: message })) as string

async function withPeople(rows: Booking[]) {
  const ids = [...new Set(rows.flatMap(b => [b.client, b.creator]))]
  const people = ids.length ? (must(await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', ids)) as Person[]) : []
  const by = new Map(people.map(p => [p.id, p]))
  return rows.map(b => ({ ...b, clientP: by.get(b.client) ?? null, creatorP: by.get(b.creator) ?? null }))
}
export type BookingView = Booking & { clientP: Person | null; creatorP: Person | null }

export const myBookings = async () =>
  withPeople(must(await supabase.from('bookings').select(COLS).order('starts_at', { ascending: false }).limit(200)) as Booking[])
export async function getBooking(id: string): Promise<BookingView | null> {
  const b = must(await supabase.from('bookings').select(COLS).eq('id', id).maybeSingle()) as Booking | null
  return b ? (await withPeople([b]))[0] : null
}

export const respond = async (id: string, accept: boolean, priceCents: number | null, note: string) =>
  must(await supabase.rpc('booking_respond', { p_booking: id, p_accept: accept, p_price_cents: priceCents, p_note: note }))
export const cancelBooking = async (id: string, reason: string) => must(await supabase.rpc('booking_cancel', { p_booking: id, p_reason: reason }))
export const completeBooking = async (id: string) => must(await supabase.rpc('booking_complete', { p_booking: id }))
export const reportIssue = async (id: string, note: string) => must(await supabase.rpc('booking_report_issue', { p_booking: id, p_note: note }))

/** Creates (or re-uses, by idempotency key) the payment order, then asks pay-start for the provider's signed form. */
export async function payForBooking(id: string, provider: Provider, key: string): Promise<Checkout> {
  const o = must(await supabase.rpc('create_booking_order', { p_booking: id, p_provider: provider, p_idem: key })) as { id: string }
  return callFunction<Checkout>('pay-start', { order_id: o.id })
}

export const adminOpenBookings = async () =>
  withPeople(must(await supabase.from('bookings').select(COLS).or('status.eq.disputed,and(refund_due_cents.gt.0,refunded_at.is.null)').order('created_at').limit(100)) as Booking[])
export const adminResolve = async (id: string, release: boolean, note: string) => must(await supabase.rpc('admin_resolve_booking', { p_booking: id, p_release: release, p_note: note }))
export const adminRefunded = async (id: string, ref: string) => must(await supabase.rpc('admin_mark_booking_refunded', { p_booking: id, p_ref: ref }))

export const fmtWhen = (iso: string, mins: number) => {
  const d = new Date(iso)
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · ${fmtLength(mins)}`
}
export const fmtLength = (mins: number) => mins < 60 ? `${mins} min` : mins % 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins / 60} h`

// ---------------------------------------------------------------- group bookings (migration 92)
export interface ShareRow { id: string; member: string; username: string; name: string; avatar_path: string | null; cents: number; status: 'invited' | 'accepted' | 'declined' | 'paid' }
export interface SplitView { enabled: boolean; price: number; paid: number; shares: number; client_paid: number; client_due: number; rows: ShareRow[] }
/** Who is sharing a booking and what is left for the person who booked. Null on a server without update 100. */
export async function bookingSplit(id: string): Promise<SplitView | null> {
  const { data, error } = await supabase.rpc('booking_split_view', { p_booking: id })
  if (error) { if (/booking_split_view|PGRST202|42883/.test(`${error.code} ${error.message}`)) return null; throw new Error(error.message) }
  return (data ?? null) as SplitView | null
}
export const inviteShare = async (booking: string, member: string, cents: number) =>
  must(await supabase.rpc('booking_share_invite', { p_booking: booking, p_member: member, p_cents: cents })) as string
export const respondShare = async (share: string, accept: boolean) => must(await supabase.rpc('booking_share_respond', { p_share: share, p_accept: accept }))
export const removeShare = async (share: string) => must(await supabase.rpc('booking_share_remove', { p_share: share }))
export const adminBookingPayments = async (id: string) =>
  must(await supabase.rpc('admin_booking_payments', { p_booking: id })) as { order: string; buyer: string; username: string; cents: number; provider: string; provider_ref: string | null; paid_at: string; share: string | null }[]
