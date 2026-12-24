import { supabase } from './supabase'
import { callFunction } from './functions'
import { UploadError, backoff, classify, queued, tracked, uploadObject, xhrRequest } from './upload'
import { noteMedia } from './mediaHealth'
import { OFFLINE_KEYS, isOffline, readJson, writeJson } from './offlineMode'
import { uploadToStream } from './stream'

/** Progress and cancellation for one upload. `first` lets a cover image jump the upload queue. */
export interface Transfer { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal; first?: boolean; fingerprint?: string }
const put = (bucket: string, path: string, file: Blob, contentType: string, cacheControl: string, t: Transfer = {}) =>
  queued(() => uploadObject({ bucket, path, file, contentType, cacheControl, onProgress: t.onProgress, signal: t.signal, fingerprint: t.fingerprint }), t.first)
export { UploadError }
/** Uploads to a bucket other than the member's own media (brand creatives, campaign assets) with progress and resume. */
export const putObject = (bucket: 'brand' | 'brand-draft', path: string, file: Blob, contentType: string, t: Transfer = {}) => put(bucket, path, file, contentType, '31536000', t)

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024
const IMAGE = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
const VIDEO = ['video/mp4', 'video/webm', 'video/quicktime']
export const AUDIO_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg']

export type MediaCheck = { ok: true; type: 'image' | 'video' } | { ok: false; error: string }

/** Client-side pre-check; the bucket enforces the same MIME and size limits server-side. */
export function validateMedia(file: { type: string; size: number }): MediaCheck {
  if (IMAGE.includes(file.type)) {
    return file.size <= MAX_IMAGE_BYTES ? { ok: true, type: 'image' } : { ok: false, error: `Images must be ${MAX_IMAGE_BYTES / 1024 / 1024} MB or smaller.` }
  }
  if (VIDEO.includes(file.type)) {
    return file.size <= MAX_VIDEO_BYTES ? { ok: true, type: 'video' } : { ok: false, error: 'Videos must be 200 MB or smaller.' }
  }
  return { ok: false, error: 'Use a JPG, PNG, WebP, GIF, MP4, WebM or MOV file.' }
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }

/** Objects live under `<user id>/` — storage policies key off that folder. */
export const mediaPath = (uid: string, mime: string) => `${uid}/${crypto.randomUUID()}.${EXT[mime] ?? 'bin'}`

/**
 * Downscales big photos in the browser before upload (max edge `max`, WebP). Smaller files load far faster for
 * everyone else. GIFs and files that are already small are left alone; any failure falls back to the original.
 */
export async function shrinkImage(file: File, max = 2048): Promise<File> {
  if (file.type === 'image/gif' || !file.type.startsWith('image/')) return file
  try {
    const bmp = await createImageBitmap(file)
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
    if (scale === 1 && file.size < 1.2 * 1024 * 1024) { bmp.close?.(); return file }
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.()
    const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/webp', 0.86))
    return blob && blob.size < file.size ? new File([blob], 'photo.webp', { type: 'image/webp' }) : file
  } catch { return file }
}

/**
 * Photos and videos never go to Supabase Storage any more (migrations 51 and 52): videos go straight to Cloudflare Stream
 * (lib/stream), pictures straight to the private Cloudflare R2 bucket (`uploadToR2`). Uploaded exactly as chosen: no
 * re-compression or resizing here, so they keep their original resolution and quality.
 */
export async function uploadMedia(uid: string, file: File, t: Transfer = {}): Promise<{ path: string; type: 'image' | 'video' }> {
  const check = validateMedia(file)
  if (!check.ok) throw new Error(check.error)
  if (check.type === 'video') return uploadToStream(file, t)
  return { path: await uploadToR2(uid, file, t), type: 'image' }
}

const R2_TRIES = 4
/** What goes to R2: pictures and sounds (key 'media/…'), chat files (key 'attachments/…'). */
export type R2Kind = 'image' | 'audio' | 'file' | 'evidence' | 'video'

/**
 * Sends a file from this device straight to Cloudflare R2 (Supabase Storage is no longer used for new files): a 15-minute
 * signed PUT URL from the media-url function, the file to R2 (progress reported), then the function checks what arrived
 * (size, and for pictures and sounds the real type) before the path can be used. Network failures are retried.
 */
export async function uploadToR2(uid: string, file: Blob, t: Transfer = {}, kind: R2Kind = 'image', name?: string): Promise<string> {
  void uid
  const type = file.type.split(';')[0] || (kind === 'image' ? 'image/webp' : kind === 'audio' ? 'audio/webm' : kind === 'video' ? 'video/mp4' : 'application/octet-stream')
  const label = kind === 'image' ? 'picture' : kind === 'video' ? 'video' : kind === 'audio' ? 'recording' : kind === 'evidence' ? 'evidence file' : 'file'
  return tracked(kind === 'image' ? 'upload_picture' : kind === 'video' ? 'upload_video' : kind === 'audio' ? 'upload_sound' : 'upload_file', queued(async () => {
    if (file.size > 10 * 1024 * 1024) {
      const path = await (await import('./resumable')).uploadInParts(file, type, kind, name, { UploadError, backoff, classify, xhrRequest }, t)
      if (path) return path
    }
    for (let attempt = 0; ; attempt++) {
      if (t.signal?.aborted) throw new UploadError('cancelled', 'Upload cancelled.')
      let u: { url: string; path: string; headers: Record<string, string> }
      try { u = await callFunction('media-url', { action: 'upload-url', bytes: file.size, type, kind, name }) } catch (e) {
        const msg = String((e as Error).message)
        if (/not set up/i.test(msg)) throw new UploadError('rejected', `Uploads are not available right now (file storage is not set up). Your ${label} was not sent.`)
        if (/MB or smaller|Use a|Use an|cannot be sent/i.test(msg) || attempt + 1 >= R2_TRIES) throw new UploadError('rejected', msg)
        await new Promise(res => setTimeout(res, backoff(attempt))); continue
      }
      try {
        const res = await xhrRequest({ method: 'PUT', url: u.url, headers: u.headers, body: file, signal: t.signal, onProgress: sent => t.onProgress?.(sent, file.size) })
        if (res.status < 200 || res.status >= 300) throw new UploadError(res.status >= 500 ? 'server' : 'rejected', `Upload failed (${res.status}).`)
      } catch (e) {
        const err = e as UploadError
        if (err.kind === 'cancelled') throw err
        if (!err.retryable || attempt + 1 >= R2_TRIES) throw err
        await new Promise(res => setTimeout(res, backoff(attempt))); continue
      }
      await callFunction('media-url', { action: 'confirm', path: u.path, kind })
      t.onProgress?.(file.size, file.size)
      return u.path
    }
  }, t.first))
}

const cache = new Map<string, { url: string; exp: number }>()
// Last signed address per path, kept on the device (bounded, removed on sign-out) with the moment it stops working.
//  * Online, an address that is still valid for more than a minute is used as it is on the next app start, so pictures the
//    device already holds paint without waiting for a new signing round trip first (Velocity: warm start). The server
//    issued it to this account and it expires on its own schedule, exactly as when it was kept in memory.
//  * Offline, the last address is used whatever its expiry: the service worker serves the picture it already has for that
//    path, so saved pictures show with no connection.
// Older entries (a bare address, no expiry) are only ever used offline.
const LAST_MAX = 800
type Last = string | [string, number]
let last: Map<string, Last> | null = null
let lastSave: number | undefined
const lastMap = () => (last ??= new Map(Object.entries(readJson<Record<string, Last>>(OFFLINE_KEYS.urls) ?? {})))
function remember(path: string, url: string, exp: number) {
  const m = lastMap(); m.delete(path); m.set(path, [url, exp])
  while (m.size > LAST_MAX) m.delete(m.keys().next().value!)
  if (typeof window !== 'undefined') { window.clearTimeout(lastSave); lastSave = window.setTimeout(() => writeJson(OFFLINE_KEYS.urls, Object.fromEntries(m)), 1500) }
}
const lastUrl = (e: Last | undefined) => (e == null ? null : typeof e === 'string' ? e : e[0])
const offlineUrl = (path: string) => (isOffline() ? lastUrl(lastMap().get(path)) : null)
/** A still-valid address from an earlier visit, adopted into the session cache. */
function remembered(path: string): { url: string; exp: number } | undefined {
  const e = lastMap().get(path)
  if (!Array.isArray(e) || typeof e[1] !== 'number') return undefined
  const hit = { url: e[0], exp: e[1] }
  cache.set(path, hit)
  return hit
}
export const forgetOfflineUrls = () => { last = new Map(); cache.clear(); pinned = new Set(); pinSent.clear() }

/*
 * Pinned pictures: profile pictures, covers, logos and Discover artwork stay on the device so they paint on the first frame,
 * on every screen, every visit, on a weak connection or none.
 *  - The service worker keeps them in their own cache (public/sw.js, "vybe-pinned"), apart from feed photos, so scrolling
 *    the feed never pushes a face out. It is keyed by the file's path, not its signature.
 *  - The last address of a file is used straight away even after it expired, because the service worker answers it from
 *    that cache by path; a new address is signed at the same moment and takes over without a visible change. Only when the
 *    page has a service worker (so the address is never sent to the network expired and unanswered by the cache first).
 *  - `isPinned(path)`: this device has shown that picture before, so screens draw it without a loading state.
 * The list of pinned paths (file paths only) is kept for this account and removed on sign-out with everything else.
 */
const PINNED_MAX = 1500
let pinned: Set<string> | null = null
const pinSent = new Set<string>()
let pinSave: number | undefined
const pinnedSet = () => (pinned ??= new Set((readJson<string[]>(OFFLINE_KEYS.pinned) ?? []).filter(x => typeof x === 'string')))
const swControls = () => typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller)
/** True when this device has shown the picture before (it is in the pinned cache). */
export const isPinned = (key?: string | null) => Boolean(key && pinnedSet().has(key))
/** Keep this picture on the device (call once its address is known; repeated calls are free). */
export function pinPicture(key: string | null | undefined, url: string | null | undefined) {
  if (!key || !url || pinSent.has(key) || /^(blob|data):/.test(url)) return
  pinSent.add(key)
  const set = pinnedSet()
  set.delete(key); set.add(key)
  while (set.size > PINNED_MAX) set.delete(set.values().next().value!)
  if (typeof window !== 'undefined') { window.clearTimeout(pinSave); pinSave = window.setTimeout(() => writeJson(OFFLINE_KEYS.pinned, [...set]), 1500) }
  try { navigator.serviceWorker?.controller?.postMessage({ type: 'pin', url }) } catch { /* no service worker */ }
}
/** The last address this device had for a file, even an expired one, when the service worker can answer it from its cache. */
export const staleUrl = (path?: string | null) => (path && swControls() && isPinned(path) ? lastUrl(lastMap().get(path)) : null)
const inflight = new Map<string, Promise<string | null>>()
const fresh = (path: string) => { const hit = cache.get(path) ?? remembered(path); return hit && hit.exp > Date.now() + 60_000 ? hit.url : null }
const keep = (path: string, url: string, exp: number) => { cache.set(path, { url, exp }); remember(path, url, exp) }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const TTL = 3600

/**
 * Every member file is signed by the media-url function, which serves it from where it is (migration 52): R2 for
 * pictures, Cloudflare Stream for videos, Supabase Storage for anything not moved yet, after checking the member may see
 * it (the same rule as storage). R2 and Stream URLs stay the same for an hour, so the browser cache keeps working.
 * Requests made in the same moment go as one call. If the function cannot be reached, stored files are signed by
 * storage directly, exactly as before; files only on R2 or Stream then wait for the next try.
 */
const OFF_STORAGE = /^[0-9a-f-]{36}\/(stream-[0-9a-f]{32}(\.jpg)?|r2-[0-9a-f-]{36}\.[a-z0-9]+)$/
const processing = new Set<string>()
const missing = new Set<string>()                 // the server found nothing to serve: no hammering
let batch: Set<string> | null = null
let batchRun: Promise<void> | null = null
function signLater(path: string): Promise<void> {
  if (!batch) {
    batch = new Set()
    const mine = batch
    batchRun = new Promise<void>(res => setTimeout(() => { batch = null; void signMany([...mine]).finally(res) }, 12))
  }
  batch.add(path)
  return batchRun!
}
async function signMany(paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += 100) {
    const part = paths.slice(i, i + 100)
    try {
      const r = await callFunction<{ urls: Record<string, string>; expires?: Record<string, number>; processing?: string[]; missing?: string[] }>('media-url', { action: 'sign', paths: part })
      noteMedia('sign_media', true)
      for (const [p, url] of Object.entries(r.urls ?? {})) { keep(p, url, Math.min(r.expires?.[p] ?? Infinity, Date.now() + 2 * TTL * 1000)); processing.delete(p); missing.delete(p) }
      for (const p of r.processing ?? []) processing.add(p)
      for (const p of r.missing ?? []) missing.add(p)
    } catch {
      noteMedia('sign_media', false, 'server')
      const stored = part.filter(p => !OFF_STORAGE.test(p))
      if (stored.length) {
        const { data } = await supabase.storage.from('media').createSignedUrls(stored, TTL).catch(() => ({ data: null }))
        for (const x of data ?? []) if (x.path && x.signedUrl) keep(x.path, x.signedUrl, Date.now() + TTL * 1000)
      }
    }
  }
}

/**
 * Signs one path, retrying transient failures so a hiccup never leaves a picture permanently blank. A video Cloudflare is
 * still preparing (a chat video sent a moment ago) is asked again every 8 s for up to 4 minutes.
 */
async function sign(path: string): Promise<string | null> {
  for (let attempt = 0, waited = 0; attempt < 3; attempt++) {
    await signLater(path)
    const hit = fresh(path); if (hit) return hit
    if (missing.has(path)) return null
    if (processing.has(path) && waited < 30) { waited++; attempt--; await sleep(8000); continue }
    await sleep(350 * 2 ** attempt)
  }
  return null
}

/** Signed URLs are cached per path until shortly before expiry, and concurrent requests for one path share a single call. */
export async function signedUrl(path: string): Promise<string | null> {
  const hit = fresh(path) ?? offlineUrl(path)
  if (hit) return hit
  const pending = inflight.get(path)
  if (pending) return pending
  const p = sign(path).finally(() => inflight.delete(path))
  inflight.set(path, p)
  return p
}

/** Forget a cached URL (it expired or failed to load) so the next read signs a new one. */
export const invalidateSigned = (path?: string | null) => {
  if (!path) return
  cache.delete(path)
  // The stored copy of that address must not come back on the next read: keep it for offline use only.
  const m = lastMap(), e = m.get(path)
  if (Array.isArray(e)) m.set(path, e[0])
}
/** Milliseconds until a cached URL needs refreshing (null when nothing is cached). */
export const signedExpiresIn = (path?: string | null) => { const hit = path ? cache.get(path) : null; return hit ? Math.max(0, hit.exp - Date.now() - 90_000) : null }

/**
 * Signs many paths in ONE request (feeds call this as soon as a page of posts arrives), so images stop waiting in line.
 * Any path the batch could not sign is retried on its own, so a partial failure never blanks a picture.
 */
export async function primeSignedUrls(paths: (string | null | undefined)[]) {
  const need = [...new Set(paths.filter((p): p is string => Boolean(p)))].filter(p => !fresh(p) && !inflight.has(p))
  if (!need.length) return
  const run = signMany(need).catch(() => {})
  for (const p of need) inflight.set(p, run.then(() => fresh(p) ?? sign(p)).finally(() => inflight.delete(p)))
  await run
}

/** Synchronous cache read so already-signed images render on the first paint. */
export const cachedUrl = (path?: string | null) => (path ? fresh(path) ?? offlineUrl(path) : null)

/* ---------------------------------------------------------------- chat files (any type) */
export const MAX_FILE_BYTES = 200 * 1024 * 1024
const BLOCKED = /\.(exe|msi|bat|cmd|com|scr|pif|js|jse|vbs|vbe|wsf|ps1|apk|jar|sh|dll|app|dmg|lnk|hta|reg|iso)$/i

export const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`)

/** Any document, archive, audio or other file may be sent in chat, except programs and scripts that can run on someone's device. */
export function validateAttachment(file: { name: string; size: number }): string | null {
  if (!file.size) return 'That file is empty.'
  if (BLOCKED.test(file.name)) return 'For safety, programs and scripts cannot be sent in chat.'
  if (file.size > MAX_FILE_BYTES) return `Files must be ${fileSize(MAX_FILE_BYTES)} or smaller.`
  return null
}

const safeExt = (name: string) => (name.match(/\.([A-Za-z0-9]{1,8})$/)?.[1] ?? 'bin').toLowerCase()

/** Uploads a chat file straight to R2 (key 'attachments/…', under the sender's folder). Only the sender and the members of
 *  the conversation it is sent in can open it (media-url `file`). */
export async function uploadAttachment(uid: string, file: File, t: Transfer = {}): Promise<{ path: string; name: string; size: number; mime: string }> {
  const err = validateAttachment(file); if (err) throw new Error(err)
  const path = await uploadToR2(uid, file, t, 'file', `x.${safeExt(file.name)}`)
  return { path, name: file.name.slice(0, 200), size: file.size, mime: (file.type || 'application/octet-stream').slice(0, 120) }
}

/** Short-lived download link for a chat file (saved under its original name), from R2 or, for an older file not copied
 *  yet, from Supabase Storage. */
export async function signedFileUrl(path: string, name?: string): Promise<string | null> {
  try { return (await callFunction<{ url?: string }>('media-url', { action: 'file', path, name })).url ?? null } catch { return null }
}

/* ---------------------------------------------------------------- songs from the member's own device */
export const AUDIO_FILE_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/opus', 'audio/flac', 'audio/webm']
export const MAX_SONG_BYTES = 50 * 1024 * 1024
/** Some phones report an empty or generic type for music files, so fall back to the file extension. */
export function audioMime(file: { name: string; type: string }): string | null {
  if (AUDIO_FILE_TYPES.includes(file.type)) return file.type === 'audio/mp3' ? 'audio/mpeg' : file.type === 'audio/m4a' ? 'audio/x-m4a' : file.type
  const ext = file.name.match(/\.([A-Za-z0-9]{2,5})$/)?.[1]?.toLowerCase()
  return ({ mp3: 'audio/mpeg', m4a: 'audio/x-m4a', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/opus', flac: 'audio/flac', weba: 'audio/webm' } as Record<string, string>)[ext ?? ''] ?? null
}
export function validateSong(file: { name: string; type: string; size: number }): string | null {
  if (!audioMime(file)) return 'Choose an audio file (MP3, M4A, AAC, WAV, OGG, FLAC or OPUS).'
  if (file.size > MAX_SONG_BYTES) return `Songs must be ${MAX_SONG_BYTES / 1024 / 1024} MB or smaller.`
  return null
}
/** "Dua_Lipa-Houdini (Official).mp3" → "Dua Lipa-Houdini (Official)" */
export const titleFromFile = (name: string) => name.replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)

export async function uploadSong(uid: string, file: File, t: Transfer = {}): Promise<string> {
  const err = validateSong(file); if (err) throw new Error(err)
  const mime = audioMime(file)!
  // Straight to R2 under the type the server knows (m4a variants are one type there).
  const as = mime === 'audio/x-m4a' ? 'audio/mp4' : mime
  return uploadToR2(uid, file.type === as ? file : new Blob([file], { type: as }), t, 'audio')
}

/** Removes objects this member uploaded but never used (a removed attachment, a discarded draft). Best effort. */
export const discardUploads = (bucket: 'media' | 'attachments' | 'brand', paths: (string | null | undefined)[]) => {
  const direct = paths.filter((p): p is string => Boolean(p) && OFF_STORAGE.test(p!))
  // Direct R2 / Stream uploads: the server removes them if nothing uses them (and the daily sweep catches the rest).
  if (direct.length) void callFunction('media-url', { action: 'discard', paths: direct }).then(() => {}, () => {})
  const list = paths.filter((p): p is string => Boolean(p) && !OFF_STORAGE.test(p!))
  if (list.length) void supabase.storage.from(bucket).remove(list).then(() => {}, () => {})
}
