import { configured, supabase, supabaseKey, supabaseUrl } from './supabase'

/**
 * Media health counters (migration 56): whether uploads, video playback and media links worked on this device. Counted
 * here, added up, and sent in small batches (when the page is hidden or closed, or every minute while something is
 * waiting): event, ok/fail, a coarse reason, connection type and device class. Never a path, URL, id or content.
 * Admins see totals and failure rates on Admin → Performance. Signed-out visits send nothing; automated browsers neither.
 */
export type HealthEvent = 'upload_picture' | 'upload_sound' | 'upload_file' | 'upload_video' | 'play_video' | 'sign_media'
export type HealthReason = 'none' | 'network' | 'rejected' | 'server' | 'offline' | 'playback' | 'slow' | 'other'
type Entry = { e: HealthEvent; o: 'ok' | 'fail'; r: HealthReason; c: string; d: string; n: number }

const pending = new Map<string, Entry>()
let sentToday = 0
const DAILY = 300
let token: string | null = null
let timer = 0
let started = false

function context() {
  const n = navigator as Navigator & { connection?: { effectiveType?: string } }
  const et = n.connection?.effectiveType ?? ''
  const w = Math.min(screen.width, screen.height)
  return {
    c: ['4g', '3g', '2g', 'slow-2g'].includes(et) ? et : 'unknown',
    d: w < 600 ? 'phone' : w < 1024 && matchMedia('(pointer: coarse)').matches ? 'tablet' : 'desktop',
  }
}

/** Notes one outcome. Cheap; safe to call anywhere (does nothing before start or in automated browsers). */
export function noteMedia(e: HealthEvent, ok: boolean, reason: HealthReason = 'other') {
  if (!started || typeof window === 'undefined') return
  const { c, d } = context()
  const r: HealthReason = ok ? 'none' : (navigator.onLine === false ? 'offline' : reason)
  const key = `${e}|${ok}|${r}|${c}|${d}`
  const hit = pending.get(key)
  if (hit) { if (hit.n < 50) hit.n++ } else pending.set(key, { e, o: ok ? 'ok' : 'fail', r, c, d, n: 1 })
  if (!timer) timer = window.setTimeout(flush, 60_000)
}

/** Maps an upload error kind (lib/upload UploadError) to a reason. */
export const uploadReason = (kind: string | undefined): HealthReason =>
  kind === 'network' || kind === 'timeout' ? 'network' : kind === 'rejected' || kind === 'too_large' || kind === 'auth' ? 'rejected' : kind === 'server' ? 'server' : 'other'

export function flush() {
  window.clearTimeout(timer); timer = 0
  if (!token || !pending.size || sentToday >= DAILY) { pending.clear(); return }
  const batch = [...pending.values()].slice(0, 30)
  pending.clear()
  sentToday += batch.reduce((a, b) => a + b.n, 0)
  void fetch(`${supabaseUrl}/rest/v1/rpc/record_media_health`, {
    method: 'POST', keepalive: true,
    headers: { apikey: supabaseKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ events: batch }),
  }).catch(() => { /* best effort: a lost batch is only a lost count */ })
}

/** Starts counting (main.tsx). Lab checks opt in by setting sessionStorage 'vybe:media-health' to '1'. */
export function startMediaHealth() {
  if (started || typeof window === 'undefined' || !configured) return
  let optIn = false
  try { optIn = sessionStorage.getItem('vybe:media-health') === '1' } catch { /* storage unavailable */ }
  if (navigator.webdriver && !optIn) return
  started = true
  supabase.auth.onAuthStateChange((_e, s) => { token = s?.access_token ?? null })
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush() })
  addEventListener('pagehide', flush)
}
