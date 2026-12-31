import { useEffect, useState } from 'react'

/**
 * Offline support, device side. The service worker (public/sw.js) keeps the app shell, the built files and pictures already
 * seen, so the app opens and shows them with no connection. This module registers it, tracks the connection, keeps small
 * bounded records on the device (last-known picture addresses, the Home feed snapshot) and wipes all of it on sign-out.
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
/** Removes everything kept for offline use: device records here, and the service worker's picture cache. */
export function clearOfflineData() {
  safe(() => { window.dispatchEvent(new Event(CLEARED)) }, undefined)          // lib/stream and lib/segmentCache drop what they hold in memory
  safe(() => { for (const k of Object.values(OFFLINE_KEYS)) localStorage.removeItem(k) }, undefined)
  safe(() => navigator.serviceWorker?.controller?.postMessage({ type: 'clear-media' }), undefined)
  safe(() => { if (typeof caches !== 'undefined') for (const c of ['offline-reels-v1', 'reel-segments-v1']) void caches.delete(c).catch(() => {}) }, undefined)   // lib/offlineReels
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
