import { useEffect, useState } from 'react'

/**
 * Offline support, device side. The service worker (public/sw.js) keeps the app shell, the built files and pictures already
 * seen, so the app opens and shows them with no connection. This module registers it, tracks the connection, keeps small
 * bounded records on the device (last-known picture addresses, the Home feed snapshot) and wipes them on sign-out (watched video: see clearOfflineData).
 * Nothing here ever pretends an action reached the server.
 */
const safe = <T,>(f: () => T, fallback: T): T => { try { return f() } catch { return fallback } }
export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false

/** Device-stored keys owned by this module (all removed on sign-out). */
export const OFFLINE_KEYS = { segments: 'vybe:segments:v1', streams: 'vybe:streams:v1', urls: 'vybe:media-urls:v1', feed: 'vybe:feed:v1', seen: 'vybe:feed-seen:v1', pinned: 'vybe:pinned-pics:v1', me: 'vybe:me:v1', tileArt: 'vybe:tile-art:v1', kept: 'vybe:kept:v1' } as const

export function registerServiceWorker() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !import.meta.env.PROD) return
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js').catch(() => {}) })
}

export const CLEARED = 'vybe:offline-cleared'
/**
 * Removes what was kept for offline use: device records here, and the service worker's picture cache.
 *
 * Watched video is the exception, so signing in again does not download it all a second time. On a phone or tablet it waits
 * for the person who signed out (`uid`), and only for them: it is deleted when anyone else signs in, or after LEFT_DAYS. It
 * can't be played meanwhile, because an address to play is asked of the server each time, for the account signed in. On a
 * computer, which may be shared, or with no `uid` (an account being deleted), it is deleted at once.
 */
export function clearOfflineData(uid?: string | null) {
  const wait = Boolean(uid) && personalDevice()
  safe(() => { window.dispatchEvent(new Event(CLEARED)) }, undefined)          // lib/stream drops what it holds in memory
  safe(() => { for (const k of Object.values(OFFLINE_KEYS)) if (k !== OFFLINE_KEYS.segments) localStorage.removeItem(k) }, undefined)
  safe(() => navigator.serviceWorker?.controller?.postMessage({ type: 'clear-media' }), undefined)
  if (wait) writeJson(LEFT, { uid, at: Date.now() }); else clearVideo()
}
const LEFT = 'vybe:video-left:v1', LEFT_DAYS = 30
export const VIDEO_CLEARED = 'vybe:video-cleared'
/** A phone or tablet: touch is the main way to use it. */
const personalDevice = () => safe(() => window.matchMedia('(pointer: coarse)').matches, false)
/** Deletes every kept video on this device (lib/segmentCache, lib/offlineReels). */
export function clearVideo() {
  safe(() => { window.dispatchEvent(new Event(VIDEO_CLEARED)) }, undefined)
  safe(() => { localStorage.removeItem(OFFLINE_KEYS.segments); localStorage.removeItem(LEFT) }, undefined)
  safe(() => { if (typeof caches !== 'undefined') for (const c of ['offline-reels-v1', 'reel-segments-v1']) void caches.delete(c).catch(() => {}) }, undefined)
}
/** Pure: what happens to video waiting for `left` when `uid` (nobody: null) is signed in. */
export const videoFate = (left: { uid: string; at: number } | null, uid: string | null, now: number): 'none' | 'wait' | 'claim' | 'delete' =>
  !left ? 'none' : now - left.at > LEFT_DAYS * 864e5 || (uid && uid !== left.uid) ? 'delete' : uid ? 'claim' : 'wait'
/** Called with whoever is signed in (or nobody) before their screens load. */
export function settleVideo(uid: string | null) {
  const fate = videoFate(readJson<{ uid: string; at: number }>(LEFT), uid, Date.now())
  if (fate === 'delete') clearVideo(); else if (fate === 'claim') safe(() => localStorage.removeItem(LEFT), undefined)
}

/** Read/write a small JSON record on the device; failures (private mode, full storage) are ignored. */
export const readJson = <T,>(key: string): T | null => safe(() => JSON.parse(localStorage.getItem(key) ?? 'null') as T | null, null)
export const writeJson = (key: string, v: unknown) => safe(() => localStorage.setItem(key, JSON.stringify(v)), undefined)

export function useOnline(): boolean {
  const [on, setOn] = useState(() => !isOffline())
  useEffect(() => {
    const up = () => setOn(true), down = () => setOn(false)
    window.addEventListener('online', up); window.addEventListener('offline', down)
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down) }
  }, [])
  return on
}

/** A thin bar while offline: the app stays usable with what this device already has. */
export function ConnectionBanner() {
  const on = useOnline()
  if (on) return null
  return <div className="conn-banner" role="status">You’re offline. Showing what’s saved on this device; new posts load when you’re back online.</div>
}
