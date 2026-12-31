import { useEffect, useReducer, useRef } from 'react'
import { CLEARED, OFFLINE_KEYS, readJson, writeJson } from './offlineMode'
import { netTier, noteThroughput, snapshot } from './velocity/network'
import { capIndex, hlsTuning } from './velocity/video'
import { currentPolicy } from './dataMode'
import { callFunction } from './functions'
import { UploadError, backoff, classify, queued, tracked, xhrRequest } from './upload'

/**
 * Cloudflare Stream (migration 51, edge function stream-video).
 *  * New post and reel videos go from the phone straight to Stream (`uploadToStream`); nothing is stored in Supabase
 *    Storage for them. Their path is '<owner>/stream-<id>' and their poster '<owner>/stream-<id>.jpg'; lib/media signs
 *    both through the function, so they work anywhere a stored file did.
 *  * Players use adaptive HLS (the picture quality follows the connection) through a signed URL. Older videos stored in
 *    Supabase play their Stream copy once it exists, and the stored file otherwise, exactly as before.
 *
 * Choices are fixed per player: a video that started from the stored file is never switched to HLS mid-play. Feeds and
 * Reels ask ahead (`primeStream`) so the answer is usually known before a video scrolls into view.
 */
type Known = { hls: string | null; processing?: boolean; until: number }
const known = new Map<string, Known>()
// Addresses still valid from the last visit are used at once, so a reel can start without asking the server first.
let recalled = false
if (typeof window !== 'undefined') window.addEventListener(CLEARED, () => known.clear())
function recall() {
  if (recalled) return
  recalled = true
  for (const [p, k] of readJson<[string, Known][]>(OFFLINE_KEYS.streams) ?? []) if (k?.hls && k.until > Date.now() && !known.has(p)) known.set(p, k)
}
const remember = () => writeJson(OFFLINE_KEYS.streams, [...known].filter(([, k]) => k.hls && k.until > Date.now()).slice(-120))
const broken = new Set<string>()                 // HLS failed for this video in this session: play the stored file
let queue = new Set<string>()
const asking = new Set<string>()               // already on its way to the server
let scheduled = false
let unavailable = false                          // Stream is not configured on the server
const READY_FOR = 50 * 60_000                    // a signed URL is valid to the end of the next hour (at least 60 min)
const NONE_FOR = 2 * 60_000                      // no copy yet: ask again a little later (it may be processing)
const PROCESSING_FOR = 12_000                    // a fresh upload Stream is still processing: check again soon
const BATCH = 40
// How long a player waits for the answer before using the stored file. On a weak or unmeasured connection it waits longer:
// the stored file is the full original, the slowest thing to load there, and may be a format this phone can't show.
const ANSWER_MS = { fast: 2500, slow: 9000 }
const answerMs = () => (['excellent', 'good'].includes(netTier()) ? ANSWER_MS.fast : ANSWER_MS.slow)

const now = () => Date.now()
const fresh = (p: string) => { const k = known.get(p); return Boolean(k && k.until > now()) }

/** Ask the server, in batches, which of these videos have a ready Stream copy. Cheap to call repeatedly. */
export function primeStream(paths: (string | null | undefined)[]) {
  if (unavailable) return
  recall()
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
      const answer = callFunction<{ videos: Record<string, { hls: string }>; processing?: string[] }>('stream-video', { action: 'play', paths: part }).then(r => {
        const busy = new Set(r.processing ?? [])
        for (const p of part) {
          const h = r.videos?.[p]?.hls ?? null
          known.set(p, busy.has(p) ? { hls: null, processing: true, until: now() + PROCESSING_FOR } : { hls: h, until: now() + (h ? READY_FOR : NONE_FOR) })
        }
        remember()
      })
      answer.catch(() => {})                         // an answer after the deadline still counts for the next player
      await Promise.race([answer, new Promise<never>((_, no) => window.setTimeout(() => no(new Error('slow')), answerMs()))])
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

/** A video uploaded straight to Stream (or its poster, '….jpg'). */
export const isStreamPath = (p?: string | null): p is string => Boolean(p && /^[0-9a-f-]{36}\/stream-[0-9a-f]{32}(\.jpg)?$/.test(p))

/**
 * The HLS URL a player should use for `path`, or null for the file itself, fixed for this player once known.
 * `pending`: the answer is still on its way (at most ANSWER_MS); show the poster and mount the player after.
 * `processing`: a fresh upload Stream has not finished preparing; show the poster with a note (re-checked every 12 s).
 * `fail()` switches this player to the file itself for good (and every later player in this session): a stored file,
 * or for a Stream upload its MP4 (signed through lib/media).
 */
export function useStreamSource(path: string | null | undefined, wanted: boolean): { hls: string | null; pending: boolean; processing: boolean; fail: () => void; rescue: () => Promise<boolean> } {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const lock = useRef<{ path: string; hls: string | null } | null>(null)
  const direct = isStreamPath(path)
  recall()
  useEffect(() => { if (path && (hlsMode() || direct)) primeStream([path]) }, [path, direct])
  useEffect(() => { subs.add(bump); return () => { subs.delete(bump) } }, [])
  const k0 = path ? known.get(path) : undefined
  const busy = Boolean(wanted && k0?.processing && !lock.current)
  // Still processing: ask again when the answer goes stale (the batch answer then re-renders this player).
  useEffect(() => {
    if (!busy || !path) return
    const t = window.setTimeout(() => primeStream([path]), Math.max(500, (k0?.until ?? 0) - now()))
    return () => window.clearTimeout(t)
  }, [busy, path, k0?.until])
  if (!path || unavailable || (!hlsMode() && !direct)) return { hls: null, pending: false, processing: false, fail: () => {}, rescue: async () => false }
  if (lock.current?.path !== path) lock.current = null
  const k = fresh(path) ? known.get(path) : undefined           // an expired answer (old signed URL) is asked again
  // The stored file plays without a picture here: move this player to the converted stream if there is one (asked again).
  const rescue = async () => {
    if (broken.has(path) || !hlsMode()) return false
    if (!known.get(path)?.hls) { known.delete(path); queue.add(path); await flush() }
    const h = known.get(path)?.hls
    if (!h) return false
    lock.current = { path, hls: h }; bump()
    return true
  }
  const fail = () => { broken.add(path); lock.current = { path, hls: null }; bump() }
  if (wanted && !lock.current && k?.processing && !broken.has(path)) return { hls: null, pending: false, processing: true, fail, rescue }
  if (wanted && !lock.current && (k || broken.has(path))) lock.current = { path, hls: broken.has(path) || !hlsMode() ? null : k?.hls ?? null }
  if (wanted && !lock.current) primeStream([path])
  return { hls: wanted ? lock.current?.hls ?? null : null, pending: wanted && !lock.current, processing: false, fail, rescue }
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
    void Promise.all([import('hls.js'), import('./segmentCache')]).then(([{ default: Hls }, seg]) => {
      if (!live) return
      if (!Hls.isSupported()) { fatal.current(); return }
      // Where to start and how much to buffer follow the measured connection (velocity/video); data saver caps at 480p.
      const tune = hlsTuning(snapshot(), small, currentPolicy().lowEnd)
      // Pieces already watched come from this phone (lib/segmentCache).
      const loader = seg.keepingLoader(Hls.DefaultConfig.loader as never, () => h?.bandwidthEstimate || 1e6) as never
      const player = new Hls({ ...tune.config, fLoader: loader, pLoader: loader })
      h = player
      seg.registerPlayer(video, player, hls)
      let netTries = 0, mediaTries = 0, parsed = false
      player.on(Hls.Events.MANIFEST_PARSED, (_e, d) => {
        parsed = true
        // A quality that is here from start to end plays from the phone alone, unless a clearly better one can be streamed.
        const whole = seg.keptFull(seg.parseSigned(hls)?.id ?? ''), at = whole ? d.levels.findIndex(l => l.height === whole) : -1
        if (at >= 0 && (whole! >= 480 || tune.maxHeight != null || navigator.onLine === false)) { player.currentLevel = at; return }
        const cap = capIndex(d.levels, tune.maxHeight)
        if (cap >= 0) {
          player.autoLevelCapping = cap
          // On a weak link the cap lifts once hls.js has measured that the connection can carry more (saver keeps it).
          if (!small) player.on(Hls.Events.FRAG_LOADED, () => { if (player.autoLevelCapping !== -1 && player.bandwidthEstimate > 2.5e6) player.autoLevelCapping = -1 })
        }
      })
      // hls.js's own bandwidth estimate feeds the shared network measurement (no extra traffic).
      player.on(Hls.Events.FRAG_LOADED, (_e, d) => { if (!(d.networkDetails == null) && player.bandwidthEstimate > 0) noteThroughput(player.bandwidthEstimate) })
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
    return () => { live = false; h?.destroy(); void import('./segmentCache').then(m => m.unregisterPlayer(video)) }
  }, [video, hls, small])
}

/** Older stored videos: ask Stream to copy them (server to server). Direct uploads are on Stream already. Best effort. */
export async function ingestStream(paths: string[]) {
  const stored = paths.filter(p => !isStreamPath(p))
  if (!stored.length || unavailable) return
  try { await callFunction('stream-video', { action: 'ingest', paths: stored }) } catch { /* the original file still plays */ }
}

const MAX_UPLOAD_TRIES = 4

/**
 * Sends a video from this device straight to Cloudflare Stream: a one-time upload URL from the function, the file posted
 * to Cloudflare (progress reported), then the function confirms Stream received it. Nothing goes through Supabase
 * Storage. A dropped connection starts again with a fresh URL (a one-time URL cannot be resumed). Returns the video's path.
 */
// Cloudflare Stream refused to create an upload (its token or account cannot take uploads right now). Until the app reloads,
// videos go to R2 instead (played as a plain MP4/WebM), so posting a video never depends on Stream alone.
let streamRefused = false
const STREAM_REFUSED = /unavailable right now/i
const FALLBACK = Symbol('r2')

export async function uploadToStream(file: File, t: { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal; first?: boolean; seconds?: number } = {}): Promise<{ path: string; type: 'video' }> {
  const viaR2 = async () => ({ path: await (await import('./media')).uploadToR2('', file, t, 'video'), type: 'video' as const })
  if (streamRefused) return viaR2()
  const got = await tracked('upload_video', queued(async () => {
    // Big videos on a phone: send in resumable pieces; anything that way refuses goes the ordinary way below.
    if (file.size > 20 * 1024 * 1024) {
      const path = await (await import('./resumable')).uploadVideoResumable(file, t.seconds, { UploadError, backoff, classify, xhrRequest }, t).catch(e => {
        if (STREAM_REFUSED.test(String((e as Error).message))) return null
        throw e
      })
      if (path) return { path, type: 'video' as const }
    }
    for (let attempt = 0; ; attempt++) {
      if (t.signal?.aborted) throw new UploadError('cancelled', 'Upload cancelled.')
      try {
        let u: { uploadURL: string; path: string }
        try { u = await callFunction<{ uploadURL: string; path: string }>('stream-video', { action: 'upload-url', bytes: file.size, ...(t.seconds ? { seconds: t.seconds } : {}) }) }
        catch (e) { if (STREAM_REFUSED.test(String((e as Error).message))) { streamRefused = true; return FALLBACK } throw e }
        const form = new FormData(); form.append('file', file, file.name || 'video')
        const res = await xhrRequest({ method: 'POST', url: u.uploadURL, headers: {}, body: form as unknown as Blob, signal: t.signal, onProgress: sent => t.onProgress?.(Math.min(sent, file.size), file.size) })
        if (res.status === 413) throw new UploadError('too_large', 'This video is larger than the upload limit.')
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new UploadError('rejected', 'Cloudflare did not accept this video. Try another file.')
        if (res.status < 200 || res.status >= 300) throw new UploadError('server', 'The video service is busy. Retrying…')
        await callFunction('stream-video', { action: 'confirm', path: u.path })
        t.onProgress?.(file.size, file.size)
        return { path: u.path, type: 'video' as const }
      } catch (e) {
        const err = e instanceof UploadError ? e : new UploadError(/not finished|busy|unavailable|fetch|network/i.test(String((e as Error).message)) ? 'server' : 'rejected', (e as Error).message)
        if (!err.retryable || attempt + 1 >= MAX_UPLOAD_TRIES || t.signal?.aborted) throw err.kind === 'cancelled' || !t.signal?.aborted ? err : new UploadError('cancelled', 'Upload cancelled.')
        await new Promise(res => setTimeout(res, backoff(attempt)))
      }
    }
  }, t.first))
  // Outside the Stream slot in the upload queue, so the R2 upload takes its own place in line (no waiting on itself).
  return got === FALLBACK ? viaR2() : got
}

/** The poster frame of a Stream upload, as a share of its length (0–1). Best effort. */
export async function setStreamPoster(path: string, pct: number) {
  if (!isStreamPath(path) || !(pct >= 0 && pct <= 1)) return
  try { await callFunction('stream-video', { action: 'confirm', path, thumb_pct: pct }) } catch { /* Stream's default frame */ }
}

/** Tests only. */
export const _resetStream = () => { streamRefused = false; known.clear(); asking.clear(); broken.clear(); queue = new Set(); scheduled = false; recalled = false; unavailable = false; mode = undefined }
