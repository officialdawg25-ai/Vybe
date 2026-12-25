import { supabase } from './supabase'

/**
 * LiveMap client: the trusted circle, event meeting points, self-declared presence and temporary location shares
 * (database update 126). Every rule (who can see what, expiry, blocks, circle membership) is enforced by the server;
 * this file only calls it. Before update 126 the functions don't exist and callers get LIVEMAP_OFF.
 */
export const LIVEMAP_OFF = 'LiveMap is not switched on yet.'
export interface Person { id: string; username: string; display_name: string | null; avatar_path: string | null }
export interface CircleEntry extends Person { state: 'member' | 'sent' | 'received'; since: string }
export type MeetingKind = 'main_stage' | 'vip' | 'food' | 'entrance' | 'exit' | 'parking' | 'toilets' | 'first_aid' | 'bar' | 'other'
export interface MeetingPoint { id: string; event_id?: string; name: string; kind: MeetingKind; details: string | null; lat: number | null; lng: number | null; sort?: number }
export type PresenceStatus = 'on_my_way' | 'arrived' | 'left'
export interface SharePoint { id: string; mode: 'once' | 'live'; lat: number; lng: number; accuracy_m: number | null; captured_at: string; expires_at: string }
export interface CirclePerson extends Person {
  rsvp: 'going' | 'maybe' | null; status: PresenceStatus | null; note: string | null; updated_at: string | null
  meeting_point: MeetingPoint | null; share: SharePoint | null
}
export interface EventCircle {
  attending: boolean; circle: number; people: CirclePerson[]
  me: { status: PresenceStatus | null; meeting_point_id: string | null; note: string | null; updated_at: string } | null
}
export interface SharedWithMe extends SharePoint { note: string | null; event_id: string | null; event_title: string | null; meeting_point: MeetingPoint | null; owner: Person }
export interface MyShare { id: string; mode: 'once' | 'live'; event_id: string | null; event_title: string | null; expires_at: string; captured_at: string | null; meeting_point: string | null; note: string | null; recipients: Person[] }

export const MEETING_KINDS: { id: MeetingKind; label: string }[] = [
  { id: 'main_stage', label: 'Main stage' }, { id: 'vip', label: 'VIP area' }, { id: 'food', label: 'Food court' }, { id: 'bar', label: 'Bar' },
  { id: 'entrance', label: 'Entrance' }, { id: 'exit', label: 'Exit' }, { id: 'parking', label: 'Parking' }, { id: 'toilets', label: 'Toilets' },
  { id: 'first_aid', label: 'First aid' }, { id: 'other', label: 'Other' },
]
export const kindLabel = (k: MeetingKind) => MEETING_KINDS.find(m => m.id === k)?.label ?? 'Meeting point'
/** "Main stage" or "Gate 3 · Entrance": the kind is added only when the name doesn't already say it. */
export const pointLabel = (p: Pick<MeetingPoint, 'name' | 'kind'>) => (p.name.trim().toLowerCase() === kindLabel(p.kind).toLowerCase() ? p.name : `${p.name} · ${kindLabel(p.kind)}`)
export const STATUS_LABEL: Record<PresenceStatus, string> = { on_my_way: 'On my way', arrived: 'Says they’re here', left: 'Has left' }
export const MY_STATUS_LABEL: Record<PresenceStatus, string> = { on_my_way: 'On my way', arrived: 'I’m here', left: 'I’ve left' }

type Err = { code?: string; message?: string } | null
const isMissing = (e: Err) => e != null && (e.code === 'PGRST202' || e.code === '42883' || e.code === 'PGRST205' || e.code === '42P01')
async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (isMissing(error)) throw new Error(LIVEMAP_OFF)
  if (error) throw new Error(error.message)
  return data as T
}

export const myCircle = () => call<CircleEntry[]>('my_circle')
export const circleInvite = (friend: string) => call<'pending' | 'accepted'>('circle_invite', { p_friend: friend })
export const circleRespond = (other: string, accept: boolean) => call<'accepted' | 'declined'>('circle_respond', { p_other: other, p_accept: accept })
export const circleLeave = (other: string) => call<void>('circle_leave', { p_other: other })
export const eventCircle = (eventId: string) => call<EventCircle>('event_circle', { p_event: eventId })
export const setPresence = (eventId: string, status: PresenceStatus | null, meetingPoint: string | null, note?: string | null) =>
  call<void>('presence_set', { p_event: eventId, p_status: status, p_meeting_point: meetingPoint, p_note: note ?? null })
export const sharesMine = () => call<MyShare[]>('location_shares_mine')
export const sharedWithMe = (eventId?: string | null) => call<SharedWithMe[]>('location_shared_with_me', { p_event: eventId ?? null })
export const stopShare = (id?: string) => call<number>('location_share_stop', { p_share: id ?? null }).then(n => { forgetLive(id); return n })
export const hideShare = (id: string) => call<void>('location_share_hide', { p_share: id })
export const updateShare = (id: string, p: Fix) => call<boolean>('location_share_update', { p_share: id, p_lat: p.lat, p_lng: p.lng, p_accuracy: p.accuracy })

export async function startShare(o: { mode: 'once' | 'live'; to: string[]; minutes: number; fix: Fix; eventId?: string | null; meetingPoint?: string | null; note?: string | null }) {
  const id = await call<string>('location_share_start', {
    p_mode: o.mode, p_recipients: o.to, p_minutes: o.minutes, p_lat: o.fix.lat, p_lng: o.fix.lng, p_accuracy: o.fix.accuracy,
    p_event: o.eventId ?? null, p_meeting_point: o.meetingPoint ?? null, p_note: o.note ?? null,
  })
  if (o.mode === 'live') rememberLive(id, new Date(Date.now() + o.minutes * 60_000).toISOString())
  return id
}

export async function meetingPoints(eventId: string): Promise<MeetingPoint[]> {
  const { data, error } = await supabase.from('event_meeting_points').select('id,event_id,name,kind,details,lat,lng,sort').eq('event_id', eventId).order('sort').order('created_at')
  if (isMissing(error)) return []
  // Meeting points are what still works when the signal drops, so the last copy is kept on the device (public venue
  // information, never anyone's location).
  const kept = `vybe:points:${eventId}`
  if (error) {
    try { const c = localStorage.getItem(kept); if (c) return JSON.parse(c) as MeetingPoint[] } catch { /* storage off */ }
    throw new Error(error.message)
  }
  const rows = (data ?? []) as MeetingPoint[]
  try { rows.length ? localStorage.setItem(kept, JSON.stringify(rows)) : localStorage.removeItem(kept) } catch { /* storage off */ }
  return rows
}
export async function saveMeetingPoint(eventId: string, p: { id?: string; name: string; kind: MeetingKind; details?: string | null; lat?: number | null; lng?: number | null; sort?: number }) {
  const row = { event_id: eventId, name: p.name.trim().slice(0, 60), kind: p.kind, details: p.details?.trim().slice(0, 200) || null, lat: p.lat ?? null, lng: p.lng ?? null, sort: p.sort ?? 0 }
  const q = p.id ? supabase.from('event_meeting_points').update(row).eq('id', p.id) : supabase.from('event_meeting_points').insert(row)
  const { error } = await q
  if (isMissing(error)) throw new Error(LIVEMAP_OFF)
  if (error) throw new Error(error.message)
}
export async function deleteMeetingPoint(id: string) {
  const { error } = await supabase.from('event_meeting_points').delete().eq('id', id)
  if (error) throw new Error(error.message)
}

/* ---------------------------------------------------------------- the device's position */
export interface Fix { lat: number; lng: number; accuracy: number | null; at: number }
const geoError = (e: GeolocationPositionError) =>
  new Error(e.code === e.PERMISSION_DENIED ? 'Location is turned off for VYBE. Allow it in your browser or phone settings to share where you are.'
    : e.code === e.TIMEOUT ? 'Your location took too long. Try again, or pick a meeting point instead.' : 'Your location could not be found. Pick a meeting point instead.')
const toFix = (p: GeolocationPosition): Fix => ({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), accuracy: Number.isFinite(p.coords.accuracy) ? Math.round(p.coords.accuracy) : null, at: p.timestamp || Date.now() })
/** One reading, asked for only when the member taps share. Never cached for long: a share must be where they are now. */
export function currentFix(): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('This device can’t share its location. Pick a meeting point instead.'))
    navigator.geolocation.getCurrentPosition(p => resolve(toFix(p)), e => reject(geoError(e)), { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 })
  })
}
export function watchFix(onFix: (f: Fix) => void, onError: (e: Error) => void): () => void {
  if (!('geolocation' in navigator)) { onError(new Error('This device can’t share its location.')); return () => {} }
  const id = navigator.geolocation.watchPosition(p => onFix(toFix(p)), e => onError(geoError(e)), { enableHighAccuracy: true, timeout: 30_000, maximumAge: 10_000 })
  return () => navigator.geolocation.clearWatch(id)
}

/* ---------------------------------------------------------------- live shares started on this device */
// Only share ids and end times are kept on the device (never coordinates), so the open app can keep a live share
// up to date while it is on screen, and show the "you're sharing" bar on every page.
const LIVE_KEY = 'vybe:live-shares'
export interface LiveRef { id: string; expires_at: string }
const listeners = new Set<() => void>()
export function liveRefs(): LiveRef[] {
  try {
    const v = JSON.parse(localStorage.getItem(LIVE_KEY) ?? '[]') as LiveRef[]
    return Array.isArray(v) ? v.filter(r => typeof r?.id === 'string' && Date.parse(r.expires_at) > Date.now()) : []
  } catch { return [] }
}
const writeLive = (v: LiveRef[]) => { try { v.length ? localStorage.setItem(LIVE_KEY, JSON.stringify(v)) : localStorage.removeItem(LIVE_KEY) } catch { /* private mode */ } listeners.forEach(f => f()); window.dispatchEvent(new Event('vybe:live-shares')) }
export const rememberLive = (id: string, expires_at: string) => writeLive([...liveRefs().filter(r => r.id !== id), { id, expires_at }])
export const forgetLive = (id?: string) => writeLive(id ? liveRefs().filter(r => r.id !== id) : [])
export const onLiveChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }

/* ---------------------------------------------------------------- how fresh a location is */
export const LIVE_FRESH_MS = 2 * 60_000
export function freshness(s: Pick<SharePoint, 'mode' | 'captured_at'>, now = Date.now()) {
  const age = Math.max(0, now - Date.parse(s.captured_at))
  const ago = age < 60_000 ? 'just now' : age < 3600_000 ? `${Math.round(age / 60_000)} min ago` : `${Math.floor(age / 3600_000)} h ${Math.round((age % 3600_000) / 60_000)} min ago`
  if (s.mode === 'once') return { live: false, stale: age > LIVE_FRESH_MS, text: `Shared once, ${ago}` }
  return age <= LIVE_FRESH_MS ? { live: true, stale: false, text: `Live · updated ${ago}` } : { live: false, stale: true, text: `Last updated ${ago} · may have moved` }
}
export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`
export const untilText = (iso: string) => new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
export const personName = (p: Person) => p.display_name || p.username
