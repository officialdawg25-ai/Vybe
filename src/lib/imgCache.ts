import { useCallback, useEffect, useRef, useState } from 'react'
import { useSignedState } from '../ui'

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
  const [ok, setOk] = useState(() => isReady(url))
  useEffect(() => {
    if (!url) { setOk(false); return }
    if (isReady(url)) { setOk(true); return }
    let live = true
    setOk(false)
    void preload(url).then(r => { if (live) setOk(r) })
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
  const { url: signed, refresh } = useSignedState(path)
  const [shown, setShown] = useState<string | null>(() => (path && goodFor.get(path)) || (signed && isReady(signed) ? signed : null))
  const [failed, setFailed] = useState(false)
  const [round, setRound] = useState(0)
  const tries = useRef(0)
  // A different file: start from what is known about it.
  const lastPath = useRef(path)
  if (lastPath.current !== path) { lastPath.current = path; tries.current = 0; const g = (path && goodFor.get(path)) || null; if (g !== shown) setShown(g); if (failed) setFailed(false) }
  useEffect(() => {
    if (!path || !signed) return
    let live = true, timer: number | undefined
    void preload(signed).then(okNow => {
      if (!live) return
      if (okNow) { goodFor.set(path, signed); tries.current = 0; setShown(signed); setFailed(false); return }
      if (tries.current < ART_RETRY_MS.length) timer = window.setTimeout(() => { if (live) { refresh(); setRound(r => r + 1) } }, ART_RETRY_MS[tries.current++])
      else setFailed(true)
    })
    return () => { live = false; window.clearTimeout(timer) }
  }, [path, signed, round]) // eslint-disable-line react-hooks/exhaustive-deps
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
