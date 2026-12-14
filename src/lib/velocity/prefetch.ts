import { currentPolicy } from '../dataMode'
import { netTier } from './network'

/**
 * Predictive screen loading (Phase 2). Each screen's code is a separate download, fetched the first time the member opens
 * it, so the first visit to Reels or Messages waited for it. Once the app is idle after start-up, the code for the screens
 * this member opens most is fetched ahead of time, so that first tap is instant.
 *  - Which screens: the ones this member has opened most on this device (a count per screen kept only on the device:
 *    names of screens, nothing else), then the defaults. At most MAX_SCREENS.
 *  - Only the app's own code: public, unchanged per release, cached like any other app file. No member data, no media.
 *  - Never on data saver, a poor, critical or offline connection, or a constrained device.
 */
export const MAX_SCREENS = 4
const KEY = 'vybe:screen-visits'
export const SCREEN_DEFAULTS = ['reels', 'messages', 'notifications', 'profile', 'discover'] as const
export type Screen = string

/** The screen a path belongs to, or null for screens not worth predicting (the path is never stored). */
export function screenOf(path: string): Screen | null {
  const m = /^\/app\/([a-z-]+)/.exec(path)
  if (!m) return null
  const s = m[1] === 'u' ? 'profile' : m[1]
  return /^(reels|messages|notifications|profile|discover|friends|plans|communities|search|settings|live)$/.test(s) ? s : null
}

function read(): Record<string, number> {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}
export function noteVisit(path: string) {
  const s = screenOf(path); if (!s) return
  try { const v = read(); v[s] = Math.min(10_000, (v[s] ?? 0) + 1); localStorage.setItem(KEY, JSON.stringify(v)) } catch { /* storage full or blocked */ }
}

/** Pure: the screens to prepare, most visited first, then the defaults, without the one on screen. */
export function pickScreens(visits: Record<string, number>, here: Screen | null, available: string[]): Screen[] {
  const ranked = Object.entries(visits).filter(([s, n]) => n > 0 && available.includes(s)).sort((a, b) => b[1] - a[1]).map(([s]) => s)
  const order = [...ranked, ...SCREEN_DEFAULTS.filter(s => available.includes(s))]
  return [...new Set(order)].filter(s => s !== here).slice(0, MAX_SCREENS)
}

/** Pure: whether prefetching is allowed on this connection and policy. */
export const mayPrefetch = (tier: string, p: { saver: boolean; lowEnd: boolean }) => !p.saver && !p.lowEnd && !['poor', 'critical', 'offline'].includes(tier)

let done = false
/** Once per app start, when the browser is idle: fetch the code for the likely next screens. */
export function prefetchScreens(loaders: Record<Screen, () => Promise<unknown>>, path: string) {
  if (done || typeof window === 'undefined') return
  done = true
  const run = () => {
    if (!mayPrefetch(netTier(), currentPolicy())) return
    const list = pickScreens(read(), screenOf(path), Object.keys(loaders))
    // One after another, so the prefetch never competes with what the member is doing.
    void list.reduce<Promise<unknown>>((p, s) => p.then(() => loaders[s]().catch(() => {})), Promise.resolve())
  }
  const idle = (window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  window.setTimeout(() => (idle ? idle(run, { timeout: 4000 }) : run()), 2500)     // after start-up has settled
}
export const _resetPrefetch = () => { done = false }

/** Once the app is idle after start-up, run `fn`, under the same rules as the screen prefetch (never on data saver, a poor connection or a constrained device). */
export function whenIdle(fn: () => unknown) {
  if (typeof window === 'undefined') return
  const run = () => { if (mayPrefetch(netTier(), currentPolicy())) void Promise.resolve().then(fn).catch(() => {}) }
  const idle = (window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  window.setTimeout(() => (idle ? idle(run, { timeout: 5000 }) : run()), 3500)
}
