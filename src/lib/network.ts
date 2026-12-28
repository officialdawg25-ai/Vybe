import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/** The connected foundation (migration 90). Every read runs as the member, under each table's own RLS. */
export type EntityKind = 'post' | 'plan' | 'booking' | 'opportunity' | 'community' | 'profile' | 'conversation' | 'service'

export interface SearchHit { kind: 'person' | 'plan' | 'community' | 'opportunity' | 'service'; id: string; title: string; subtitle: string | null; image_path: string | null; url_key: string | null; action: 'open' | 'apply' | 'book'; score: number }

/** One search across people, plans, communities, opportunities and services. Null when the server lacks update 98. */
export async function searchAll(q: string, limit = 30): Promise<SearchHit[] | null> {
  const { data, error } = await supabase.rpc('search_all', { p_q: q, p_limit: limit })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (Array.isArray(data) ? data : []) as SearchHit[]
}

/** Ids that match, best first, limited to what this member may see. Null when the server lacks update 131. */
export async function searchIds(kind: 'person' | 'post' | 'plan', q: string, limit = 25): Promise<string[] | null> {
  const { data, error } = await supabase.rpc('search_ids', { p_kind: kind, p_q: q, p_limit: limit })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (data ?? []) as string[]
}
/** Rows come back from `in (…)` in any order; put them back in the order the search ranked them. */
export const inOrder = <T extends { id: string }>(rows: T[] | null, ids: string[]): T[] => {
  const by = new Map((rows ?? []).map(r => [r.id, r]))
  return ids.flatMap(id => by.get(id) ?? [])
}
/** People by username or name. `q` must already be free of PostgREST filter characters. */
export async function searchPeople<T extends { id: string }>(q: string, columns: string, limit = 25): Promise<T[]> {
  const ids = await searchIds('person', q, limit)
  if (ids && !ids.length) return []
  const from = supabase.from('profiles').select(columns)
  const { data, error } = await (ids ? from.in('id', ids) : from.or(`username.ilike.${q}%,display_name.ilike.%${q}%`).limit(limit))
  if (error) throw error
  const rows = data as unknown as T[]
  return ids ? inOrder(rows, ids) : rows
}

/** Where a result goes, and what its button says. The button always opens the real flow; nothing happens on tap alone. */
export function hitTarget(h: SearchHit): { to: string; label: string } {
  switch (h.kind) {
    case 'person': return { to: `/app/u/${h.url_key}`, label: 'View profile' }
    case 'plan': return { to: `/app/plans/${h.id}`, label: 'View plan' }
    case 'community': return { to: `/app/communities/${h.id}`, label: 'View community' }
    case 'opportunity': return { to: `/app/discover/opportunities/${h.id}`, label: 'See and apply' }
    case 'service': return { to: `/app/book/${h.url_key}?service=${h.id}`, label: 'Request to book' }
  }
}

export interface LinkedItem { link_id: string; kind: EntityKind; id: string; relation: 'shared' | 'requested' | 'came_from'; title: string | null; subtitle: string | null; state: string | null; starts_at: string | null; created_by: string; created_at: string }

export async function linkedItems(kind: EntityKind, id: string): Promise<LinkedItem[] | null> {
  const { data, error } = await supabase.rpc('linked_items', { p_kind: kind, p_id: id })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (Array.isArray(data) ? data : []) as LinkedItem[]
}

export async function link(sourceKind: EntityKind, sourceId: string, targetKind: EntityKind, targetId: string, relation: LinkedItem['relation'] = 'shared') {
  const { error } = await supabase.from('action_links').insert({ source_kind: sourceKind, source_id: sourceId, target_kind: targetKind, target_id: targetId, relation })
  if (error && error.code !== '23505') throw new Error(/row-level security/i.test(error.message) ? 'Only things you can see can be shared here.' : error.message)
}
export async function unlink(linkId: string) {
  const { error } = await supabase.from('action_links').delete().eq('id', linkId)
  if (error) throw new Error(error.message)
}

export async function chatRequestBooking(conversation: string, service: string | null, startsAt: string, duration: number | null, location: string, message: string): Promise<string> {
  const { data, error } = await supabase.rpc('chat_request_booking', { p_conversation: conversation, p_service: service, p_starts_at: startsAt, p_duration: duration, p_location: location, p_message: message })
  if (error) throw new Error(error.message)
  return data as string
}

export function linkPath(i: Pick<LinkedItem, 'kind' | 'id'>): string | null {
  switch (i.kind) {
    case 'plan': return `/app/plans/${i.id}`
    case 'booking': return `/app/bookings/${i.id}`
    case 'opportunity': return `/app/discover/opportunities/${i.id}`
    case 'community': return `/app/communities/${i.id}`
    case 'post': return `/app/posts/${i.id}`
    default: return null
  }
}

const STATE: Record<string, string> = {
  requested: 'Waiting for the creator', awaiting_payment: 'Accepted, waiting for payment', confirmed: 'Confirmed', completed: 'Completed',
  declined: 'Declined', cancelled: 'Cancelled', disputed: 'Problem reported', active: '', open: 'Open', closed: 'Closed', filled: 'Filled', paused: 'Paused',
}
export const stateLabel = (s: string | null) => (s ? STATE[s] ?? s : '')

// ---------------------------------------------------------------- migration 91

/** The publisher of an opportunity requests a booking with an applicant they accepted. Same checks as any booking request. */
export async function bookApplicant(application: string, startsAt: string, minutes: number, location: string, message: string): Promise<string> {
  const { data, error } = await supabase.rpc('opportunity_book_applicant', { p_application: application, p_starts_at: startsAt, p_duration: minutes, p_location: location, p_message: message })
  if (error) throw new Error(error.message)
  return data as string
}

export interface HoursWindow { id: string; weekday: number; start_min: number; end_min: number; timezone: string }
/** My weekly booking hours. Null when the server lacks update 99. */
export async function myHours(): Promise<HoursWindow[] | null> {
  const { data, error } = await supabase.from('booking_availability').select('id, weekday, start_min, end_min, timezone').order('weekday').order('start_min')
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (data ?? []) as HoursWindow[]
}
export async function addHours(weekday: number, startMin: number, endMin: number, timezone: string) {
  const { error } = await supabase.from('booking_availability').insert({ weekday, start_min: startMin, end_min: endMin, timezone })
  if (error) throw new Error(/end_min|check constraint/i.test(error.message) ? 'The end time must be after the start time.' : error.message)
}
export async function removeHours(id: string) {
  const { error } = await supabase.from('booking_availability').delete().eq('id', id)
  if (error) throw new Error(error.message)
}
/** Free start times only. Empty when the creator set no hours (then any time can be requested). Null without update 99. */
export async function openSlots(creator: string, minutes: number, days = 14): Promise<string[] | null> {
  const { data, error } = await supabase.rpc('creator_open_slots', { p_creator: creator, p_minutes: minutes, p_days: days })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return ((data ?? []) as { starts_at: string }[]).map(r => r.starts_at)
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const minToTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
export const timeToMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0) }

export interface Intent { id: string; what: string; city: string | null; kinds: string[]; expires_at: string; matches: number; last_matched_at: string | null }
/** Things I asked to hear about. Private to me. Null without update 99. */
export async function myIntents(): Promise<Intent[] | null> {
  const { data, error } = await supabase.from('intents').select('id, what, city, kinds, expires_at, matches, last_matched_at').gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (data ?? []) as Intent[]
}
export async function saveIntent(what: string, city: string | null, days = 30): Promise<string> {
  const { data, error } = await supabase.rpc('intent_save', { p_what: what, p_city: city, p_kinds: ['plan', 'opportunity'], p_days: days })
  if (error) throw new Error(/check constraint/i.test(error.message) ? 'Describe it in 3 to 120 characters.' : error.message)
  return data as string
}
export async function deleteIntent(id: string) {
  const { error } = await supabase.from('intents').delete().eq('id', id)
  if (error) throw new Error(error.message)
}

export interface PulseItem { kind: 'booking_request' | 'booking_pay' | 'applications' | 'plan' | 'booking' | 'application'; id: string; title: string; who?: string; at: string; count?: number; place?: string; status?: string }
export interface MyPulse { needs_you: PulseItem[]; coming_up: PulseItem[]; updates: PulseItem[] }
/** What needs me and what is coming up. Null when switched off or without update 99. */
export async function myPulse(): Promise<MyPulse | null> {
  const { data, error } = await supabase.rpc('my_pulse')
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (data ?? null) as MyPulse | null
}
export function pulsePath(i: PulseItem): string {
  switch (i.kind) {
    case 'booking_request': case 'booking_pay': case 'booking': return `/app/bookings/${i.id}`
    case 'applications': return `/app/discover/opportunities/${i.id}`
    case 'application': return `/app/discover/opportunities/${i.id}`
    case 'plan': return `/app/plans/${i.id}`
  }
}
export function pulseText(i: PulseItem): string {
  switch (i.kind) {
    case 'booking_request': return `${i.who} asked to book you: ${i.title}`
    case 'booking_pay': return `${i.who} accepted ${i.title}. Pay to confirm it.`
    case 'applications': return `${i.count} new ${i.count === 1 ? 'application' : 'applications'} for ${i.title}`
    case 'application': return `Your application for ${i.title}: ${i.status === 'accepted' ? 'accepted' : i.status === 'shortlisted' ? 'shortlisted' : i.status === 'declined' ? 'not taken forward' : i.status}`
    case 'plan': return i.title
    case 'booking': return i.title
  }
}

export interface Participation { plans_attended: number; plans_hosted: number; bookings_delivered: number; bookings_made: number; opportunities_won: number; audience: string }
/** Counts of what someone took part in, if I may see that section. */
export async function participation(user: string): Promise<Participation | null> {
  const { data, error } = await supabase.rpc('participation_facts', { p_user: user })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (data ?? null) as Participation | null
}
