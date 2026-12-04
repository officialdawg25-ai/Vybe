import { supabase } from './supabase'
import { callFunction } from './functions'
import { UploadError, backoff, queued, uploadObject, xhrRequest } from './upload'
import { uploadToStream } from './stream'

/** Progress and cancellation for one upload. `first` lets a cover image jump the upload queue. */
export interface Transfer { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal; first?: boolean; fingerprint?: string }
const put = (bucket: string, path: string, file: Blob, contentType: string, cacheControl: string, t: Transfer = {}) =>
  queued(() => uploadObject({ bucket, path, file, contentType, cacheControl, onProgress: t.onProgress, signal: t.signal, fingerprint: t.fingerprint }), t.first)
export { UploadError }
/** Uploads to a bucket other than the member's own media (brand creatives, campaign assets) with progress and resume. */
export const putObject = (bucket: 'brand' | 'brand-draft', path: string, file: Blob, contentType: string, t: Transfer = {}) => put(bucket, path, file, contentType, '31536000', t)

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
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
    return file.size <= MAX_VIDEO_BYTES ? { ok: true, type: 'video' } : { ok: false, error: 'Videos must be 50 MB or smaller.' }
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
let r2Blocked = false                                  // this browser cannot reach R2 (not configured, or the bucket refuses it)

/**
 * Sends a picture from this device straight to R2: a 15-minute signed PUT URL from the media-url function, the file to
 * R2 (progress reported), then the function checks what arrived (size, real picture type) before the path can be used.
 * Only if R2 cannot be used at all from this browser (not configured, or the bucket's access rules refuse the app) does
 * the picture go to Supabase Storage as before, so posting never breaks; the admin copy job then moves it to R2.
 */
export async function uploadToR2(uid: string, file: Blob, t: Transfer = {}): Promise<string> {
  const type = file.type || 'image/webp'
  const fallback = async () => { const path = mediaPath(uid, type); await put('media', path, file, type, '31536000', t); return path }
  if (r2Blocked) return fallback()
  return queued(async () => {
    for (let attempt = 0; ; attempt++) {
      if (t.signal?.aborted) throw new UploadError('cancelled', 'Upload cancelled.')
      let u: { url: string; path: string; headers: Record<string, string> }
      try { u = await callFunction('media-url', { action: 'upload-url', bytes: file.size, type }) } catch (e) {
        const msg = String((e as Error).message)
        if (/not set up/i.test(msg)) { r2Blocked = true; return null }
        if (/25 MB|JPG, PNG/i.test(msg) || attempt + 1 >= R2_TRIES) throw new UploadError('rejected', msg)
        await new Promise(res => setTimeout(res, backoff(attempt))); continue
      }
      try {
        const res = await xhrRequest({ method: 'PUT', url: u.url, headers: u.headers, body: file, signal: t.signal, onProgress: sent => t.onProgress?.(sent, file.size) })
        if (res.status < 200 || res.status >= 300) throw new UploadError(res.status >= 500 ? 'server' : 'rejected', `Upload failed (${res.status}).`)
      } catch (e) {
        const err = e as UploadError
        if (err.kind === 'cancelled') throw err
        // Status 0 on the first try is the browser refusing the cross-origin PUT (the bucket's access rules), not the network.
        if (err.kind === 'network' && attempt === 0 && navigator.onLine !== false) { r2Blocked = true; return null }
        if (!err.retryable || attempt + 1 >= R2_TRIES) throw err
        await new Promise(res => setTimeout(res, backoff(attempt))); continue
      }
      await callFunction('media-url', { action: 'confirm', path: u.path })
      t.onProgress?.(file.size, file.size)
      return u.path
    }
  }, t.first).then(p => p ?? fallback())
}

const cache = new Map<string, { url: string; exp: number }>()
const inflight = new Map<string, Promise<string | null>>()
const fresh = (path: string) => { const hit = cache.get(path); return hit && hit.exp > Date.now() + 60_000 ? hit.url : null }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const TTL = 3600

/**
 * Every member file is signed by the media-url function, which serves it from where it is (migration 52): R2 for
 * pictures, Cloudflare Stream for videos, Supabase Storage for anything not moved yet, after checking the member may see
 * it (the same rule as storage). R2 and Stream URLs stay the same for an hour, so the browser cache keeps working.
 * Requests made in the same moment go as one call. If the function cannot be reached, stored files are signed by
 * storage directly, exactly as before; files only on R2 or Stream then wait for the next try.
 */
const OFF_STORAGE = /^[0-9a-f-]{36}\/(stream-[0-9a-f]{32}(\.jpg)?|r2-[0-9a-f-]{36}\.[a-z]+)$/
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
      for (const [p, url] of Object.entries(r.urls ?? {})) { cache.set(p, { url, exp: Math.min(r.expires?.[p] ?? Infinity, Date.now() + 2 * TTL * 1000) }); processing.delete(p); missing.delete(p) }
      for (const p of r.processing ?? []) processing.add(p)
      for (const p of r.missing ?? []) missing.add(p)
    } catch {
      const stored = part.filter(p => !OFF_STORAGE.test(p))
      if (stored.length) {
        const { data } = await supabase.storage.from('media').createSignedUrls(stored, TTL).catch(() => ({ data: null }))
        for (const x of data ?? []) if (x.path && x.signedUrl) cache.set(x.path, { url: x.signedUrl, exp: Date.now() + TTL * 1000 })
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
  const hit = fresh(path)
  if (hit) return hit
  const pending = inflight.get(path)
  if (pending) return pending
  const p = sign(path).finally(() => inflight.delete(path))
  inflight.set(path, p)
  return p
}

/** Forget a cached URL (it expired or failed to load) so the next read signs a new one. */
export const invalidateSigned = (path?: string | null) => { if (path) cache.delete(path) }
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
export const cachedUrl = (path?: string | null) => (path ? fresh(path) : null)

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

/** Uploads a chat file to the private `attachments` bucket under the sender's folder. */
export async function uploadAttachment(uid: string, file: File, t: Transfer = {}): Promise<{ path: string; name: string; size: number; mime: string }> {
  const err = validateAttachment(file); if (err) throw new Error(err)
  const path = `${uid}/${crypto.randomUUID()}.${safeExt(file.name)}`
  try { await put('attachments', path, file, file.type || 'application/octet-stream', '3600', t) }
  catch (e) { throw new Error(e instanceof UploadError && e.kind === 'too_large' ? 'That file is larger than your storage upload limit.' : (e as Error).message) }
  return { path, name: file.name.slice(0, 200), size: file.size, mime: (file.type || 'application/octet-stream').slice(0, 120) }
}

/** Short-lived download link for a chat file (saved under its original name). */
export async function signedFileUrl(path: string, name?: string): Promise<string | null> {
  const { data } = await supabase.storage.from('attachments').createSignedUrl(path, 600, name ? { download: name } : undefined)
  return data?.signedUrl ?? null
}

/* ---------------------------------------------------------------- songs from the member's own device */
export const AUDIO_FILE_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/opus', 'audio/flac', 'audio/webm']
const AUDIO_EXT: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/flac': 'flac', 'audio/webm': 'webm' }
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
  const path = `${uid}/${crypto.randomUUID()}.${AUDIO_EXT[mime] ?? 'mp3'}`
  await put('media', path, file, mime, '31536000', t)
  return path
}

/** Removes objects this member uploaded but never used (a removed attachment, a discarded draft). Best effort. */
export const discardUploads = (bucket: 'media' | 'attachments' | 'brand', paths: (string | null | undefined)[]) => {
  const direct = paths.filter((p): p is string => Boolean(p) && OFF_STORAGE.test(p!))
  // Direct R2 / Stream uploads: the server removes them if nothing uses them (and the daily sweep catches the rest).
  if (direct.length) void callFunction('media-url', { action: 'discard', paths: direct }).then(() => {}, () => {})
  const list = paths.filter((p): p is string => Boolean(p) && !OFF_STORAGE.test(p!))
  if (list.length) void supabase.storage.from(bucket).remove(list).then(() => {}, () => {})
}
