import { useEffect, useState } from 'react'
import { supabase } from './supabase'
import { callFunction } from './functions'

/**
 * Client for the `maps` edge function (Google Places / Routes / Static Maps live server-side behind GOOGLE_MAPS_SERVER_KEY).
 * Everything degrades: no key, no function, or a failed call all end up as "unavailable" and callers show plain addresses instead.
 */
let gmaps: Promise<GMaps> | null = null
let status: Promise<{ configured: boolean; browserKey: string | null }> | null = null
const loadStatus = () => (status ??= callFunction<{ configured: boolean; browser_key?: string | null }>('maps', { op: 'status' })
  .then(r => ({ configured: Boolean(r.configured), browserKey: typeof r.browser_key === 'string' && /^[A-Za-z0-9_-]{20,80}$/.test(r.browser_key) ? r.browser_key : null }))
  .catch(() => ({ configured: false, browserKey: null })))
export const mapsConfigured = () => loadStatus().then(s => s.configured)
/** The browser key for the interactive map (Google Maps JavaScript API). It is a public key by design, restricted by
 *  Google to this site's address; it is served at run time so it can be added or rotated without a new build. */
export const mapsBrowserKey = () => loadStatus().then(s => s.browserKey)
export const resetMapsStatus = () => { status = null; gmaps = null; routes.clear(); previews.clear() }

/* Google calls this when it refuses the browser key (wrong site, API off, no billing). Without it the map is a grey box. */
let refused = false
const onRefused = new Set<() => void>()
export function onMapsRefused(f: () => void) {
  if (refused) f()
  onRefused.add(f)
  return () => { onRefused.delete(f) }
}

/* Minimal typing for the parts of the Google Maps JavaScript API the map screen uses. */
export interface GLatLng { lat(): number; lng(): number }
export interface GMap { addListener?(e: string, f: () => void): void; fitBounds(b: unknown, pad?: number): void; panTo(p: { lat: number; lng: number }): void; setZoom(z: number): void; getZoom(): number; setCenter(p: { lat: number; lng: number }): void }
export interface GMarker { setMap(m: GMap | null): void; setIcon(i: unknown): void; setZIndex(z: number): void; addListener(e: string, f: () => void): void }
export interface GMaps {
  Map: new (el: HTMLElement, o: Record<string, unknown>) => GMap
  Marker: new (o: Record<string, unknown>) => GMarker
  LatLngBounds: new () => { extend(p: { lat: number; lng: number }): void }
  Size: new (w: number, h: number) => unknown
  Point: new (x: number, y: number) => unknown
}
/** Loads Google's script once, only when a map is opened (nothing is fetched from Google otherwise). */
export function loadGoogleMaps(key: string): Promise<GMaps> {
  const w = window as unknown as { google?: { maps?: GMaps }; __vybeMaps?: () => void }
  if (w.google?.maps?.Map) return Promise.resolve(w.google.maps)
  ;(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => { refused = true; onRefused.forEach(f => f()) }
  return (gmaps ??= new Promise<GMaps>((resolve, reject) => {
    const timer = window.setTimeout(() => { gmaps = null; reject(new Error('Google Maps took too long to load.')) }, 15000)
    w.__vybeMaps = () => { window.clearTimeout(timer); w.google?.maps ? resolve(w.google.maps) : reject(new Error('Google Maps did not start.')) }
    const s = document.createElement('script')
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__vybeMaps`
    s.async = true
    s.onerror = () => { window.clearTimeout(timer); gmaps = null; reject(new Error('Google Maps could not load.')) }
    document.head.appendChild(s)
  }))
}
export function useMapsConfigured() {
  const [ok, setOk] = useState<boolean | null>(null)
  useEffect(() => { let live = true; mapsConfigured().then(v => live && setOk(v)); return () => { live = false } }, [])
  return ok                                    // null = still checking
}

export interface Suggestion { place_id: string; text: string; main: string; secondary: string }
export interface PlaceDetails { name: string | null; address: string | null; lat: number | null; lng: number | null; city: string | null; country: string | null }
export interface RouteInfo { distance_m: number; duration_s: number; mode: string; polyline: string | null }
export type Mode = 'DRIVE' | 'WALK' | 'BICYCLE' | 'TRANSIT'

/* One Google "session" per search: the suggestions typed for and the place finally picked share a token, so Google bills
 * the session once instead of every request. Picking a place ends the session; the next search starts a new one. */
let placeSession: string | null = null
const newSession = () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').padEnd(16, '0').slice(0, 64)
export const searchPlaces = (q: string, near?: { lat: number; lng: number }) =>
  callFunction<{ results: Suggestion[] }>('maps', { op: 'autocomplete', q, near, session: (placeSession ??= newSession()) }).then(r => r.results)
/** Details for the suggestion a member tapped. The name comes from that suggestion (asking Google for it costs more). */
export const placeDetails = (place_id: string, name?: string | null) => {
  const session = placeSession ?? undefined
  placeSession = null
  return callFunction<PlaceDetails>('maps', { op: 'place', place_id, session }).then(d => ({ ...d, name: d.name ?? name ?? null }))
}
/* Each route and map picture is a paid Google call, so the same question asked again (or twice at once) is answered from
 * memory. Failures are not remembered. */
function remember<T>(cache: Map<string, { at: number; v: Promise<T> }>, key: string, ttl: number, ask: () => Promise<T>, keep: (v: T) => boolean = () => true) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttl) return hit.v
  const v = ask()
  cache.set(key, { at: Date.now(), v })
  if (cache.size > 20) cache.delete(cache.keys().next().value as string)
  v.then(r => { if (!keep(r)) cache.delete(key) }, () => cache.delete(key))
  return v
}
const routes = new Map<string, { at: number; v: Promise<RouteInfo> }>()
const previews = new Map<string, { at: number; v: Promise<Blob | null> }>()
const at4 = (p: { lat: number; lng: number }) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`
export const routeBetween = (origin: { lat: number; lng: number }, dest: { lat: number; lng: number }, mode: Mode) =>
  remember(routes, `${at4(origin)}>${at4(dest)}:${mode}`, 5 * 60_000, () => callFunction<RouteInfo>('maps', { op: 'route', origin, dest, mode }))

/** One real request to each Google service, for the admin health check: a saved key is not the same as a working one. */
export async function testMaps(): Promise<{ label: string; ok: boolean; why?: string }[]> {
  const a = { lat: -22.9456, lng: 30.485 }, b = { lat: -22.9781, lng: 30.4516 }
  const one = async (label: string, ask: () => Promise<unknown>) => {
    try { await ask(); return { label, ok: true } } catch (e) { return { label, ok: false, why: (e as Error).message } }
  }
  return Promise.all([
    one('Place search', () => callFunction('maps', { op: 'autocomplete', q: 'Thohoyandou' })),
    one('Travel times', () => callFunction('maps', { op: 'route', origin: a, dest: b, mode: 'DRIVE' })),
    one('Map previews', async () => { if (!await fetchStatic([a], { w: 200, h: 120 })) throw new Error('Google did not return a picture.') }),
  ])
}

/** Static preview as an object URL. The request carries the member's session; the Google key stays on the server. */
export async function staticMap(markers: { lat: number; lng: number }[], opts: { w?: number; h?: number; dark?: boolean } = {}): Promise<string | null> {
  const blob = await remember(previews, JSON.stringify([markers, opts]), 30 * 60_000, () => fetchStatic(markers, opts), v => v != null)
  return blob ? URL.createObjectURL(blob) : null
}
async function fetchStatic(markers: { lat: number; lng: number }[], opts: { w?: number; h?: number; dark?: boolean }): Promise<Blob | null> {
  const { data: s } = await supabase.auth.getSession()
  const token = s.session?.access_token
  const base = import.meta.env.VITE_SUPABASE_URL as string | undefined
  if (!token || !base) return null
  try {
    const r = await fetch(`${base}/functions/v1/maps`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string }, body: JSON.stringify({ op: 'static', markers, ...opts }) })
    if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('image/')) return null
    return await r.blob()
  } catch { return null }
}

/* Admin: today's map calls against the daily ceiling for everyone combined (update 126). Null before that update. */
export type MapsOp = 'autocomplete' | 'place' | 'route' | 'static'
export interface MapsUsage { caps: Partial<Record<MapsOp, number>>; used: Partial<Record<MapsOp, number>>; week: Partial<Record<MapsOp, number>> }
const missing = (e: { code?: string; message?: string } | null) => e != null && (e.code === 'PGRST202' || /maps_usage_today|maps_set_caps/.test(e.message ?? '') && /find|exist/i.test(e.message ?? ''))
export async function mapsUsage(): Promise<MapsUsage | null> {
  const { data, error } = await supabase.rpc('maps_usage_today')
  if (missing(error)) return null
  if (error) throw error
  const d = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Partial<MapsUsage>
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Partial<Record<MapsOp, number>>
  return { caps: obj(d.caps), used: obj(d.used), week: obj(d.week) }
}
export async function setMapsCaps(caps: Partial<Record<MapsOp, number>>) {
  const { data, error } = await supabase.rpc('maps_set_caps', { p_caps: caps })
  if (error) throw error
  return data as Partial<Record<MapsOp, number>>
}

export const formatDistance = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`)
export const formatDuration = (s: number) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim() }
