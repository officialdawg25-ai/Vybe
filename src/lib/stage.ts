import { supabase } from './supabase'
import { callFunction } from './functions'
import type { Checkout, Provider } from './tickets'

/** VYBE STAGE (migration 50): paid live stages. A pass is created only by the payment webhook after the provider's
 *  verified notification; the commission on a pass is fixed by the server when the order is made. The app shows those
 *  numbers and never computes them. */

export type StreamStatus = 'scheduled' | 'live' | 'ended' | 'cancelled'
export interface Stage {
  id: string; host: string; title: string; status: StreamStatus; visibility: 'public' | 'friends'; scheduled_for: string | null
  access: 'open' | 'ticket' | 'paid'; price_cents: number | null; started_at: string | null; ended_at: string | null; host_published_at: string | null
  profiles: { id: string; username: string; display_name: string; avatar_path: string | null } | null
}
export type PassStatus = 'active' | 'disputed' | 'refund_due' | 'refunded'
export interface Pass {
  id: string; stream_id: string; holder: string; price_cents: number; commission_bps: number; commission_cents: number; commission_vat_cents: number
  host_net_cents: number; status: PassStatus; issue_note: string; released_at: string | null; refund_ref: string | null; refunded_at: string | null; created_at: string
}

export const PASS_LABEL: Record<PassStatus, string> = {
  active: 'Your pass', disputed: 'Problem reported, VYBE is reviewing', refund_due: 'Refund on its way', refunded: 'Refunded',
}

const must = <T,>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data }
const STAGE_COLS = 'id,host,title,status,visibility,scheduled_for,access,price_cents,started_at,ended_at,host_published_at,profiles:host(id,username,display_name,avatar_path)'
const PASS_COLS = 'id,stream_id,holder,price_cents,commission_bps,commission_cents,commission_vat_cents,host_net_cents,status,issue_note,released_at,refund_ref,refunded_at,created_at'

export const getStage = async (id: string) =>
  must(await supabase.from('live_streams').select(STAGE_COLS).eq('id', id).maybeSingle()) as unknown as Stage | null
/** The caller's passes for one stage (normally one; a refunded pass and a new one can both exist). */
export const myPasses = async (stream: string, uid: string) =>
  must(await supabase.from('stage_passes').select(PASS_COLS).eq('stream_id', stream).eq('holder', uid).order('created_at', { ascending: false })) as Pass[]
/** Everything sold for a stage (row security: only its host and admins see other people's passes). */
export const stageSales = async (stream: string) =>
  must(await supabase.from('stage_passes').select(PASS_COLS).eq('stream_id', stream).order('created_at', { ascending: false })) as Pass[]
export const myStages = async (uid: string) =>
  must(await supabase.from('live_streams').select(STAGE_COLS).eq('host', uid).eq('access', 'paid').order('created_at', { ascending: false }).limit(50)) as unknown as Stage[]

/** Every stream I host, free, ticket-holder or paid, newest first: one list for everything "Go live" creates. */
export const myStreams = async (uid: string) =>
  must(await supabase.from('live_streams').select(STAGE_COLS).eq('host', uid).is('space_id', null).order('created_at', { ascending: false }).limit(50)) as unknown as Stage[]
/** Passes sold across several stages (row security: only the host sees them). */
export const passTotals = async (ids: string[]) => {
  if (!ids.length) return [] as { stream_id: string; price_cents: number; host_net_cents: number; status: PassStatus }[]
  return must(await supabase.from('stage_passes').select('stream_id,price_cents,host_net_cents,status').in('stream_id', ids)) as { stream_id: string; price_cents: number; host_net_cents: number; status: PassStatus }[]
}

export const createStage = async (title: string, when: string | null, visibility: 'public' | 'friends', priceCents: number) =>
  must(await supabase.rpc('stage_create', { p_title: title, p_when: when, p_visibility: visibility, p_price_cents: priceCents, p_consent: false })) as string
export const setStagePrice = async (id: string, priceCents: number) => must(await supabase.rpc('stage_set_price', { p_stream: id, p_price_cents: priceCents }))
export const cancelStage = async (id: string) => must(await supabase.from('live_streams').update({ status: 'cancelled' }).eq('id', id))
export const reportStageIssue = async (pass: string, note: string) => must(await supabase.rpc('stage_report_issue', { p_pass: pass, p_note: note }))

/** Creates (or re-uses, by idempotency key) the payment order, then asks pay-start for the provider's signed form. */
export async function buyPass(stream: string, provider: Provider, key: string): Promise<Checkout> {
  const o = must(await supabase.rpc('create_stage_order', { p_stream: stream, p_provider: provider, p_idem: key })) as { id: string }
  return callFunction<Checkout>('pay-start', { order_id: o.id })
}

export type AdminPass = Pass & { live_streams: { id: string; title: string; host: string; status: StreamStatus } | null }
export const adminOpenPasses = async () =>
  must(await supabase.from('stage_passes').select(`${PASS_COLS},live_streams:stream_id(id,title,host,status)`).in('status', ['disputed', 'refund_due']).order('created_at').limit(100)) as unknown as AdminPass[]
export const adminResolvePass = async (id: string, release: boolean, note: string) => must(await supabase.rpc('admin_resolve_stage_pass', { p_pass: id, p_release: release, p_note: note }))
export const adminPassRefunded = async (id: string, ref: string) => must(await supabase.rpc('admin_mark_stage_refunded', { p_pass: id, p_ref: ref }))

export const fmtStageWhen = (s: Pick<Stage, 'status' | 'scheduled_for'>) =>
  s.status === 'live' ? 'Live now'
    : s.status === 'ended' ? 'Ended' : s.status === 'cancelled' ? 'Cancelled'
    : s.scheduled_for ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s.scheduled_for)) : 'Starts when the host goes live'
