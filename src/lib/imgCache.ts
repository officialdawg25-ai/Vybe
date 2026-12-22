import { useCallback, useEffect, useRef, useState } from 'react'
import { useSignedState } from '../ui'
import { isPinned, pinPicture } from './media'

/**
 * Pictures that are decoded once and then remembered for the session, so a card that scrolls away and back, or a screen you
 * return to, paints its artwork on the first frame instead of fading in again. `preload` can be called ahead of time.
 */
const ready = new Set<string>()
const pending = new Map<string, Promise<boolean>>()

export const isReady = (url?: string | null) => Boolean(url && ready.has(url))

export function preload(url?: string | null): Promise<boolean> {
  if (!url) return Promise.resolve(false)
  if (ready.has(url)) return Promise.resolve(true)
  let p = pending.get(url)
  if (!p) {
    p = new Promise<boolean>(resolve => {
      const img = new Image()
      img.decoding = 'async'
      img.onload = () => { void (img.decode ? img.decode().catch(() => undefined) : Promise.resolve()).then(() => { ready.add(url); pending.delete(url); resolve(true) }) }
      img.onerror = () => { pending.delete(url); resolve(false) }
      img.src = url
    })
    pending.set(url, p)
  }
  return p
}

/** True once the picture is decoded (immediately when it already was). Use it to show artwork only when it can paint at once. */
export function useReadyImage(url?: string | null): boolean {
  const [ok, setOk] = useState(() => isReady(url) || isPinned(url))
  useEffect(() => {
    if (!url) { setOk(false); return }
    if (isReady(url)) { setOk(true); return }
    let live = true
    if (!isPinned(url)) setOk(false)
    void preload(url).then(r => { if (live) setOk(r); if (r && !url.includes('?')) pinPicture(url, url) })      // stable public addresses (brand artwork)
    return () => { live = false }
  }, [url])
  return ok
}

/** Inline style for an artwork background: the picture only once decoded; `.art-in` fades it in the first time. */
export function artStyle(url: string | null | undefined, ok: boolean): { backgroundImage?: string } | undefined {
  return url && ok ? { backgroundImage: `url(${url})` } : undefined
}

/**
 * Artwork for a stored file (private bucket, signed URL), with the states a cover needs: loading, loaded, failed.
 * - Readiness follows the file, not the URL. Signed URLs change when they are re-signed (before expiry, or after an error);
 *   the last picture that loaded for this file keeps painting while the new URL loads, so a cover never drops back to
 *   its placeholder because its link was renewed.
 * - A picture that fails to load is re-signed and tried again (a few times, backing off), and again when the connection
 *   returns or the app comes back to the foreground. Only then is it `failed`; `retry()` starts over.
 * The placeholder (initial, colour) is only ever shown while nothing has loaded yet, never in place of a loaded picture.
 */
const goodFor = new Map<string, string>()          // file path → a URL of it that loaded this session
const ART_RETRY_MS = [1500, 5000, 15000]

export function useArtwork(path: string | null | undefined): { url: string | null; ok: boolean; failed: boolean; retry: () => void } {
  const { url: signed, refresh, stale } = useSignedState(path, { pin: true })
  // Pinned artwork (shown on this device before) paints on the first frame from the device's copy (lib/media).
  const known = (p: string | null | undefined, u: string | null) => (p && goodFor.get(p)) || (u && (isReady(u) || (isPinned(p) && u)) ? u : null)
  const [shown, setShown] = useState<string | null>(() => known(path, signed))
  const [failed, setFailed] = useState(false)
  const [round, setRound] = useState(0)
  const tries = useRef(0)
  // A different file: start from what is known about it.
  const lastPath = useRef(path)
  if (lastPath.current !== path) { lastPath.current = path; tries.current = 0; const g = known(path, signed); if (g !== shown) setShown(g); if (failed) setFailed(false) }
  useEffect(() => {
    if (!path || !signed) return
    let live = true, timer: number | undefined
    void preload(signed).then(okNow => {
      if (!live) return
      if (okNow) { goodFor.set(path, signed); pinPicture(path, signed); tries.current = 0; setShown(signed); setFailed(false); return }
      if (stale) return          // an earlier address the device no longer holds: the new one is being signed already
      if (tries.current < ART_RETRY_MS.length) timer = window.setTimeout(() => { if (live) { refresh(); setRound(r => r + 1) } }, ART_RETRY_MS[tries.current++])
      else setFailed(true)
    })
    return () => { live = false; window.clearTimeout(timer) }
  }, [path, signed, round, stale]) // eslint-disable-line react-hooks/exhaustive-deps
  const retry = useCallback(() => { tries.current = 0; setFailed(false); refresh(); setRound(r => r + 1) }, [refresh])
  useEffect(() => {
    if (!failed) return
    const wake = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) retry() }
    window.addEventListener('online', wake); document.addEventListener('visibilitychange', wake)
    return () => { window.removeEventListener('online', wake); document.removeEventListener('visibilitychange', wake) }
  }, [failed, retry])
  const url = path ? shown : null
  return { url, ok: Boolean(url), failed: failed && !url, retry }
}

/*
 * Discover's admin tile videos (public brand files, no member data) are kept on the device: the first visit streams the
 * clip as usual and stores a copy in the background; from then on every visit, and every screen switch, plays it from the
 * device at once, with no loading and no traffic. Large clips (over KEPT_VIDEO_MAX) are left streaming.
 */
const VIDEO_CACHE = 'vybe-brand-video-v1'
const KEPT_VIDEO_MAX = 15 * 1024 * 1024
const keptVideos = new Map<string, string>()
const keeping = new Map<string, Promise<string | null>>()
async function fromDevice(url: string): Promise<string | null> {
  if (keptVideos.has(url)) return keptVideos.get(url)!
  if (typeof caches === 'undefined') return null
  try {
    const r = await (await caches.open(VIDEO_CACHE)).match(url)
    if (!r) return null
    const o = URL.createObjectURL(await r.blob())
    keptVideos.set(url, o)
    return o
  } catch { return null }
}
function keepVideo(url: string): Promise<string | null> {
  let p = keeping.get(url)
  if (!p) {
    p = (async () => {
      if (typeof caches === 'undefined' || navigator.onLine === false) return null
      try {
        const res = await fetch(url, { mode: 'cors', credentials: 'omit' })
        if (!res.ok || Number(res.headers.get('content-length') || 0) > KEPT_VIDEO_MAX) return null
        const blob = await res.blob()
        if (blob.size > KEPT_VIDEO_MAX || !blob.type.startsWith('video/')) return null
        await (await caches.open(VIDEO_CACHE)).put(url, new Response(blob, { headers: { 'content-type': blob.type } }))
        void import('./videoStill').then(m => m.stillFromBlob(url, blob))      // its first frame, for an instant poster next time
        return url
      } catch { return null }
    })()
    keeping.set(url, p)
  }
  return p
}
/** The address to play a public brand clip from: the device's copy when it has one, else the network (and keep a copy). */
export function useKeptVideo(url: string | null | undefined): string | null {
  const [src, setSrc] = useState<string | null>(() => (url ? keptVideos.get(url) ?? null : null))
  useEffect(() => {
    if (!url) { setSrc(null); return }
    const hit = keptVideos.get(url)
    if (hit) { setSrc(hit); return }
    let live = true
    void fromDevice(url).then(o => {
      if (!live) return
      if (o) { setSrc(o); return }
      setSrc(url)                 // stream it now; the copy is used from the next visit (never swapped while playing)
      void keepVideo(url)
    })
    return () => { live = false }
  }, [url])
  return src
}

/**
 * Gets a public brand clip ready ahead of time (a billboard slide or tile on a screen not open yet): a copy is kept on the
 * device, so the screen plays it at once when it opens. Callers skip this on data saver.
 */
export function warmVideo(url: string): Promise<boolean> {
  return fromDevice(url).then(o => (o ? true : keepVideo(url).then(Boolean)))
}
