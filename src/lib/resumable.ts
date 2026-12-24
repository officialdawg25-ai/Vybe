// Large uploads that survive a dropped connection. Loaded only when a file is big enough to need it.
//  * Pictures and files go to R2 in parts (media-url multipart actions): a drop costs one part.
//  * Videos go to Cloudflare Stream with tus: it carries on from the last byte Stream holds.
// Both remember an unfinished upload on this device, so choosing the same file again after closing the app continues it.
import { callFunction } from './functions'
// The upload helpers are handed in by the caller: importing them here would split the start-up download into one more file.
import type * as Upload from './upload'
import type { Req, Reply } from './upload'
export type Kit = Pick<typeof Upload, 'UploadError' | 'backoff' | 'classify' | 'xhrRequest'>

const TRIES = 8, TUS_CHUNK = 5 * 1024 * 1024, KEEP = 'vybe:resume:'
type Transfer = { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal }
export interface Deps { call?: typeof callFunction; send?: (r: Req) => Promise<Reply>; pause?: (attempt: number) => Promise<void> }

const fingerprint = (f: Blob) => `${KEEP}${(f as File).name ?? ''}:${f.size}:${f.type}:${(f as File).lastModified ?? 0}`
const recall = <T,>(k: string): T | null => { try { const v = JSON.parse(localStorage.getItem(k) ?? 'null'); return v && Date.now() - v.at < 5 * 3_600_000 ? v as T : null } catch { return null } }
const remember = (k: string, v: object) => { try { localStorage.setItem(k, JSON.stringify({ ...v, at: Date.now() })) } catch { /* private mode: no resume after closing */ } }
const forget = (k: string) => { try { localStorage.removeItem(k) } catch { /* nothing kept */ } }

/** Waits before another try; while the phone is offline it waits for the connection instead of using up tries. */
export async function pause(attempt: number, backoff: Kit['backoff']) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    await new Promise<void>(res => { const done = () => { window.removeEventListener('online', done); clearTimeout(t); res() }; const t = setTimeout(done, 120_000); window.addEventListener('online', done) })
    return
  }
  await new Promise(res => setTimeout(res, backoff(attempt)))
}
const stop = (t: Transfer, { UploadError }: Kit) => { if (t.signal?.aborted) throw new UploadError('cancelled', 'Upload cancelled.') }

/** Returns the stored path, or null when sending in parts does not work here (the caller sends it in one piece instead). */
export async function uploadInParts(file: Blob, type: string, kind: string, name: string | undefined, kit: Kit, t: Transfer = {}, deps: Deps = {}): Promise<string | null> {
  const { UploadError, backoff } = kit
  const call = deps.call ?? callFunction, send = deps.send ?? kit.xhrRequest, wait = deps.pause ?? ((n: number) => pause(n, backoff))
  const key = fingerprint(file)
  let at = recall<{ path: string; uploadId: string; partSize: number }>(key)
  let moved = false                                                // has any part ever arrived?
  for (let attempt = 0; ; attempt++) {
    stop(t, kit)
    try {
      if (!at) {
        try { at = await call<{ path: string; uploadId: string; partSize: number }>('media-url', { action: 'multipart-start', bytes: file.size, type, kind, name }) }
        catch (e) { if (/unknown action/i.test(String((e as Error).message))) return null; throw e }
        remember(key, at)
      }
      const ids = { path: at.path, uploadId: at.uploadId, bytes: file.size, kind }
      const p = await call<{ done: number[]; urls: Record<string, string> }>('media-url', { action: 'multipart-parts', ...ids })
      const size = at.partSize, sizeOf = (n: number) => Math.min(size, file.size - size * (n - 1))
      let sent = p.done.reduce((s, n) => s + sizeOf(n), 0)
      moved ||= sent > 0
      t.onProgress?.(sent, file.size)
      for (const [n, url] of Object.entries(p.urls)) {
        stop(t, kit)
        const from = size * (Number(n) - 1)
        const res = await send({ method: 'PUT', url, headers: {}, body: file.slice(from, from + size), signal: t.signal, onProgress: x => t.onProgress?.(sent + x, file.size) })
        if (res.status < 200 || res.status >= 300) throw new UploadError(res.status >= 500 || res.status === 403 ? 'server' : 'rejected', `Upload failed (${res.status}).`)
        sent += sizeOf(Number(n)); moved = true; attempt = 0                   // progress was made: the next drop starts counting again
      }
      await call('media-url', { action: 'multipart-complete', ...ids })
      await call('media-url', { action: 'confirm', path: at.path, kind })
      forget(key)
      t.onProgress?.(file.size, file.size)
      return at.path
    } catch (e) {
      const msg = String((e as Error).message)
      if (e instanceof UploadError && !e.retryable) { if (e.kind !== 'cancelled') forget(key); throw e }
      if (/expired|not your upload/i.test(msg)) { forget(key); at = null }
      else if (/MB or smaller|Use a|cannot be sent|type it claims/i.test(msg)) { forget(key); throw new UploadError('rejected', msg) }
      // Three failures with nothing through: stop insisting on parts, the ordinary upload may still work.
      if (!moved && attempt >= 2) { forget(key); return null }
      if (attempt + 1 >= TRIES) throw e instanceof UploadError ? e : new UploadError('network', 'The connection keeps dropping. Choose the file again to carry on where it stopped.')
      await wait(attempt)
    }
  }
}

/** A video sent with tus. Returns null if Stream will not take it this way, so the caller can send it in one piece. */
export async function uploadVideoResumable(file: File, seconds: number | undefined, kit: Kit, t: Transfer = {}, deps: Deps = {}): Promise<string | null> {
  const { UploadError, backoff, classify } = kit
  const call = deps.call ?? callFunction, send = deps.send ?? kit.xhrRequest, wait = deps.pause ?? ((n: number) => pause(n, backoff))
  const key = fingerprint(file), tus = { 'tus-resumable': '1.0.0' }
  let at = recall<{ uploadURL: string; path: string }>(key)
  let moved = false
  for (let attempt = 0; ; attempt++) {
    stop(t, kit)
    try {
      if (!at) {
        const u = await call<{ uploadURL: string; path: string; tus?: boolean }>('stream-video', { action: 'upload-url', resumable: true, bytes: file.size, ...(seconds ? { seconds } : {}) })
        if (!u.tus) return null
        at = { uploadURL: u.uploadURL, path: u.path }
        remember(key, at)
      }
      const head = await send({ method: 'HEAD', url: at.uploadURL, headers: tus, signal: t.signal })
      if (head.status === 404 || head.status === 410) { forget(key); at = null; if (attempt + 1 >= TRIES) return null; continue }
      if (head.status < 200 || head.status >= 300) throw classify(head.status, head.text)
      let offset = Number(head.header('upload-offset') ?? 0)
      while (offset < file.size) {
        stop(t, kit)
        const chunk = file.slice(offset, offset + TUS_CHUNK), from = offset
        const res = await send({ method: 'PATCH', url: at.uploadURL, body: chunk, signal: t.signal, onProgress: x => t.onProgress?.(Math.min(from + x, file.size), file.size),
          headers: { ...tus, 'upload-offset': String(from), 'content-type': 'application/offset+octet-stream' } })
        if (res.status < 200 || res.status >= 300) throw classify(res.status === 409 ? 500 : res.status, res.text)
        offset = Number(res.header('upload-offset') ?? from + chunk.size)
        moved = true; attempt = 0
      }
      await call('stream-video', { action: 'confirm', path: at.path })
      forget(key)
      t.onProgress?.(file.size, file.size)
      return at.path
    } catch (e) {
      if (e instanceof UploadError && e.kind === 'cancelled') { forget(key); throw e }
      // Refused before a single part arrived: this way of sending does not work here, so use the ordinary one.
      if (!moved && e instanceof UploadError && !e.retryable) { forget(key); return null }
      if (attempt + 1 >= TRIES) { if (!moved) return null; throw new UploadError('network', 'The connection keeps dropping. Choose the video again to carry on where it stopped.') }
      await wait(attempt)
    }
  }
}
