import { useEffect, useReducer, useRef } from 'react'
import { callFunction } from './functions'

/**
 * Cloudflare Stream playback (migration 51, edge function stream-video). A post's video is still stored in Supabase; once
 * Stream has its own copy, the app plays that copy as adaptive HLS (the picture quality follows the connection) through a
 * signed URL. Anything else (no copy yet, Stream not configured, an error) plays the stored file exactly as before.
 *
 * Choices are fixed per player: a video that started from the stored file is never switched to HLS mid-play. Feeds and
 * Reels ask ahead (`primeStream`) so the answer is usually known before a video scrolls into view.
 */
type Known = { hls: string | null; until: number }
const known = new Map<string, Known>()
const broken = new Set<string>()                 // HLS failed for this video in this session: play the stored file
let queue = new Set<string>()
const asking = new Set<string>()               // already on its way to the server
let scheduled = false
let unavailable = false                          // Stream is not configured on the server
const READY_FOR = 50 * 60_000                    // a signed URL is valid to the end of the next hour (at least 60 min)
const NONE_FOR = 2 * 60_000                      // no copy yet: ask again a little later (it may be processing)
const BATCH = 40
const ANSWER_MS = 2500                           // how long a player waits for the answer before using the stored file

const now = () => Date.now()
const fresh = (p: string) => { const k = known.get(p); return Boolean(k && k.until > now()) }

/** Ask the server, in batches, which of these videos have a ready Stream copy. Cheap to call repeatedly. */
export function primeStream(paths: (string | null | undefined)[]) {
  if (unavailable) return
  for (const p of paths) if (p && !fresh(p) && !asking.has(p)) queue.add(p)
  if (!queue.size || scheduled) return
  scheduled = true
  queueMicrotask(() => { scheduled = false; void flush() })     // gathers every call made in the same render pass
}

async function flush() {
  const all = [...queue]; queue = new Set()
  all.forEach(p => asking.add(p))
  for (let i = 0; i < all.length; i += BATCH) {
    const part = all.slice(i, i + BATCH)
    try {
      // A network deadline, not a navigation workaround: past it the stored file plays (never a stuck video).
      const r = await Promise.race([
        callFunction<{ videos: Record<string, { hls: string }> }>('stream-video', { action: 'play', paths: part }),
        new Promise<never>((_, no) => window.setTimeout(() => no(new Error('slow')), ANSWER_MS)),
      ])
      for (const p of part) { const h = r.videos?.[p]?.hls ?? null; known.set(p, { hls: h, until: now() + (h ? READY_FOR : NONE_FOR) }) }
    } catch (e) {
      if (/not set up/i.test(String((e as Error).message))) unavailable = true
      for (const p of part) known.set(p, { hls: null, until: now() + NONE_FOR })
    }
    part.forEach(p => asking.delete(p))
  }
  emit()
}

const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())

/** How this device can play HLS: through Media Source Extensions (hls.js), natively (Safari), or not at all. */
export type HlsMode = 'mse' | 'native' | null
let mode: HlsMode | undefined
export function hlsMode(): HlsMode {
  if (mode !== undefined) return mode
  if (typeof window === 'undefined') return (mode = null)
  const ms = (window as unknown as { MediaSource?: { isTypeSupported(t: string): boolean } }).MediaSource
  if (ms?.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"')) return (mode = 'mse')
  return (mode = document.createElement('video').canPlayType('application/vnd.apple.mpegurl') ? 'native' : null)
}

/**
 * The HLS URL a player should use for `path`, or null for the stored file, fixed for this player once known.
 * `pending`: the answer is still on its way (at most ANSWER_MS); show the poster and mount the player after.
 * `fail()` switches this player to the stored file for good (and every later player in this session).
 */
export function useStreamSource(path: string | null | undefined, wanted: boolean): { hls: string | null; pending: boolean; fail: () => void } {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const lock = useRef<{ path: string; hls: string | null } | null>(null)
  useEffect(() => { if (path && hlsMode()) primeStream([path]) }, [path])
  useEffect(() => { subs.add(bump); return () => { subs.delete(bump) } }, [])
  if (!path || !hlsMode() || unavailable) return { hls: null, pending: false, fail: () => {} }
  if (lock.current?.path !== path) lock.current = null
  const k = fresh(path) ? known.get(path) : undefined           // an expired answer (old signed URL) is asked again
  if (wanted && !lock.current && (k || broken.has(path))) lock.current = { path, hls: broken.has(path) ? null : k?.hls ?? null }
  if (wanted && !lock.current) primeStream([path])
  const fail = () => { broken.add(path); lock.current = { path, hls: null }; bump() }
  return { hls: wanted ? lock.current?.hls ?? null : null, pending: wanted && !lock.current, fail }
}

/**
 * Attaches an HLS stream to a <video> through hls.js (loaded only when needed). Network and media errors get one recovery
 * attempt each; after that `onFatal` hands the player back to the stored file. `small`: data saver, at most 480p.
 */
export function useHlsAttach(video: HTMLVideoElement | null, hls: string | null, small: boolean, onFatal: () => void) {
  const fatal = useRef(onFatal); fatal.current = onFatal
  useEffect(() => {
    if (!video || !hls || hlsMode() !== 'mse') return
    let live = true
    let h: import('hls.js').default | null = null
    void import('hls.js').then(({ default: Hls }) => {
      if (!live) return
      if (!Hls.isSupported()) { fatal.current(); return }
      const player = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 20, backBufferLength: 10 })
      h = player
      let netTries = 0, mediaTries = 0, parsed = false
      player.on(Hls.Events.MANIFEST_PARSED, (_e, d) => {
        parsed = true
        if (small) { const ok = d.levels.map((l, i) => ({ i, h: l.height || 0 })).filter(l => l.h > 0 && l.h <= 480); if (ok.length) player.autoLevelCapping = ok[ok.length - 1].i }
      })
      player.on(Hls.Events.ERROR, (_e, d) => {
        if (!d.fatal) return
        // Before the playlist has loaded there is nothing to resume (hls.js already retried it): use the stored file.
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR && parsed && netTries++ < 1) player.startLoad()
        else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaTries++ < 1) player.recoverMediaError()
        else { player.destroy(); h = null; if (live) fatal.current() }
      })
      player.loadSource(hls)
      player.attachMedia(video)
    }).catch(() => { if (live) fatal.current() })
    return () => { live = false; h?.destroy() }
  }, [video, hls, small])
}

/** After publishing: ask Stream to copy the post's videos (server to server). Best effort; playback falls back meanwhile. */
export async function ingestStream(paths: string[]) {
  if (!paths.length || unavailable) return
  try { await callFunction('stream-video', { action: 'ingest', paths }) } catch { /* the original file still plays */ }
}

/** Tests only. */
export const _resetStream = () => { known.clear(); asking.clear(); broken.clear(); queue = new Set(); scheduled = false; unavailable = false; mode = undefined }
