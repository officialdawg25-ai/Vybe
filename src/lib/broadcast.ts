import { supabase } from './supabase'
import { callFunction } from './functions'

/**
 * Event broadcasting (migration 119, the `broadcast` Edge Function). One-to-many video from a real encoder into a
 * Cloudflare Stream live input, watched as adaptive HLS on VYBE's own broadcast screen. Separate from VYBE Live rooms.
 * Who may watch is decided on the server (broadcast_play_start); this file only asks and shows.
 */
import type { AccessMode } from './ticketAccess'
export type { AccessMode }
export type BroadcastStatus = 'setup' | 'ready' | 'live' | 'interrupted' | 'ended' | 'cancelled'
export type Entitlement = 'manager' | 'paid' | 'free' | null

export interface BroadcastItem {
  id: string; title: string; access: 'tickets' | 'public'; status: BroadcastStatus
  scheduled_start: string | null; scheduled_end: string | null; went_live_at: string | null; ended_at: string | null
  record: boolean; replay_days: number; replay: boolean; replay_until: string | null; entitlement: Entitlement
}
export interface Ingest { rtmps: { url: string; key: string } | null; srt: { url: string; stream_id: string; passphrase: string } | null }
export interface PlaySource { kind: 'live' | 'replay'; hls: string; poster: string; duration_s?: number | null }
export interface Play { session: string; entitlement: Entitlement; status: BroadcastStatus; title: string; replay_until: string | null; sources: PlaySource[]; expires_at: string }
export interface Dashboard {
  watching: number; peak: number; viewer_minutes: number; replay_views: number; has_input: boolean; state_checked_at: string | null
  tickets: Partial<Record<AccessMode, number>>; free_viewer_cap: number; delivery_fee_cents: number; recordings: number
}
export interface Output { id: string; label: string; url_host: string; enabled: boolean }
export interface BroadcastSettings { delivery_fee_cents: number; free_viewer_cap: number; max_replay_days: number; max_per_event: number; free_minutes_organiser?: number; free_minutes_platform?: number }

/** Cloudflare's list price for delivery, and an assumed exchange rate: for estimates only, never for billing. */
export const USD_PER_1000_MINUTES = 1, ZAR_PER_USD = 18.5
export function estimateDelivery(viewers: number, hours: number) {
  const minutes = Math.round(Math.max(0, viewers || 0) * Math.max(0, hours || 0) * 60)
  return { minutes, rand: (minutes / 1000) * USD_PER_1000_MINUTES * ZAR_PER_USD }
}
export interface FreeBudget { used?: number; limit?: number; platform_out?: boolean; platform_used?: number; platform_limit?: number }

/** Thrown when this server has no broadcasting yet (database update 127 not applied). */
export const BROADCAST_OFF = 'broadcast_off'
const missing = (e: { code?: string; message?: string } | null) => Boolean(e && (e.code === 'PGRST202' || e.code === '42883' || e.code === '42P01' || /could not find the function|does not exist|schema cache/i.test(e.message ?? '')))
async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (missing(error)) throw new Error(BROADCAST_OFF)
  if (error) throw new Error(error.message)
  return data as T
}
const fn = <T>(op: string, body: Record<string, unknown> = {}) => callFunction<T>('broadcast', { op, ...body })

export { ACCESS_HINT, ACCESS_LABEL, accessOf } from './ticketAccess'

export const listBroadcasts = (eventId: string) => rpc<BroadcastItem[]>('event_broadcasts_for', { p_event: eventId }).then(x => x ?? [])
export const termsVersion = () => rpc<string | null>('broadcast_terms_version')
export const createBroadcast = (eventId: string, b: { title: string; access: 'tickets' | 'public'; start?: string | null; end?: string | null; record: boolean; replay_days: number }) =>
  rpc<string>('broadcast_create', { p_event: eventId, p_title: b.title, p_access: b.access, p_start: b.start ?? null, p_end: b.end ?? null, p_record: b.record, p_replay_days: b.replay_days })
export const updateBroadcast = (id: string, patch: Record<string, unknown>) => rpc<void>('broadcast_update', { p_broadcast: id, p_patch: patch })
export const cancelBroadcast = (id: string) => rpc<void>('broadcast_cancel', { p_broadcast: id })
export const dashboard = (id: string) => rpc<Dashboard>('broadcast_dashboard', { p_broadcast: id })
export const heartbeat = (session: string, watched: number) => rpc<'ok' | 'replaced' | 'ended' | 'revoked'>('broadcast_heartbeat', { p_session: session, p_watched: watched })
export const stopSession = (session: string) => rpc<void>('broadcast_stop', { p_session: session }).catch(() => undefined)
export const getSettings = () => rpc<BroadcastSettings>('broadcast_settings_get')
export const setSettings = (p: Partial<BroadcastSettings>) => rpc<BroadcastSettings>('broadcast_settings_set', { p })
export const usage = () => rpc<{ months: { month: string; viewer_minutes: number; viewers: number; broadcasts: number }[]; delivery_charges: { month: string; cents: number; tickets: number }[]; live_now: number; settings: BroadcastSettings }>('broadcast_usage_admin')

/** Free viewing minutes used this month (organisers: their own; no event: the platform, admins). Null before update 128. */
export const freeBudget = (eventId: string | null) => rpc<FreeBudget>('broadcast_free_budget', { p_event: eventId }).catch(() => null)

export const configured = () => fn<{ configured: boolean }>('status').then(r => r.configured).catch(() => false)
export const setup = (id: string) => fn<{ ingest: Ingest; connected?: boolean }>('setup', { broadcast: id })
export const ingest = (id: string) => fn<{ ingest: Ingest; connected?: boolean }>('ingest', { broadcast: id })
export const rotate = (id: string) => fn<{ ingest: Ingest }>('rotate', { broadcast: id })
export const endBroadcast = (id: string) => fn<{ status: BroadcastStatus }>('end', { broadcast: id })
export const state = (id: string) => fn<{ status: BroadcastStatus }>('state', { broadcast: id }).then(r => r.status)
export const play = (id: string, replay = false) => fn<Play>('play', { broadcast: id, device: deviceId(), replay })
export const outputs = (id: string) => fn<{ outputs: Output[] }>('outputs', { broadcast: id }).then(r => r.outputs)
export const addOutput = (id: string, o: { label: string; url: string; key: string }) => fn<{ output: Output }>('output_add', { broadcast: id, ...o }).then(r => r.output)
export const setOutput = (id: string, output: string, enabled: boolean) => fn<{ enabled: boolean }>('output_set', { broadcast: id, output, enabled })
export const removeOutput = (id: string, output: string) => fn<{ removed: boolean }>('output_remove', { broadcast: id, output })

/** This device, so one ticket plays on one screen at a time. Random; says nothing about the person. */
export function deviceId(): string {
  const K = 'vybe:bdev'
  try {
    let v = localStorage.getItem(K)
    if (!v || !/^[A-Za-z0-9_-]{8,64}$/.test(v)) { v = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem(K, v) }
    return v
  } catch { return 'nostore-' + Math.random().toString(36).slice(2, 14) }
}

export const STATUS_LABEL: Record<BroadcastStatus, string> = {
  setup: 'Not set up yet', ready: 'Waiting for the encoder', live: 'Live', interrupted: 'Signal lost: reconnecting', ended: 'Ended', cancelled: 'Cancelled',
}

/** The encoders VYBE broadcasts accept, with where their settings go. Each takes the RTMPS server and key below. */
export const ENCODERS: { name: string; how: string }[] = [
  { name: 'OBS Studio', how: 'Settings → Stream → Service: Custom. Paste the server and the stream key.' },
  { name: 'vMix', how: 'Stream settings → Destination: Custom RTMP Server. Paste the server (URL) and the key.' },
  { name: 'Wirecast', how: 'Output settings → Destination: RTMP Server. Address = the server, Stream = the key.' },
  { name: 'Larix Broadcaster (phone)', how: 'Connections → New → URL: the server followed by the key, or use the SRT details.' },
  { name: 'Blackmagic ATEM Mini Pro', how: 'ATEM Software Control → Output → Live stream: Custom, server and key (or load an XML profile).' },
  { name: 'Hardware encoders (Teradek, LiveU, Kiloview…)', how: 'Choose RTMPS or SRT output and paste the details. SRT is best on unreliable networks.' },
]
/** Usual encoder settings for live HLS delivery (H.264 video, AAC audio, 2-second keyframes). */
export const ENCODER_SETTINGS = ['Video H.264, 1080p or 720p, 30 or 60 fps', 'Bitrate 4 500–6 000 kbps for 1080p, 2 500–4 000 for 720p', 'Keyframe interval 2 seconds', 'Audio AAC, 48 kHz, 128–160 kbps']
