import { useCallback, useEffect, useRef } from 'react'
import { configured, supabase, supabaseKey, supabaseUrl } from './supabase'

/**
 * Which recommendations a person actually saw (migration 96). Nothing here changes what is shown or in what order.
 *
 * A card counts once it is at least half on screen. Each mount of a recommendation area is one "request": the same card
 * seen twice in it counts once. Batches go out every 20 seconds and when the page is hidden (a keepalive fetch), like
 * lib/engagement. Signed-out visits send nothing. The server stamps the version of the rules unless one is given.
 *
 * Cards opt in with the attributes from rec(); a container uses useExposures() on its root element.
 */
export type Surface = 'home' | 'discover'
export type ItemKind = 'rail' | 'profile' | 'org' | 'event' | 'post' | 'community' | 'live' | 'recap' | 'opportunity'
export type Ranker = 'home_rails' | 'feed_suggestions' | 'event_ranking' | 'discovery_surprise' | 'recency' | 'shuffle' | 'schedule' | 'rerank'
/** The version of the Home rail rules this build uses; it must match ranker_versions (a unit test checks the weights). */
export const HOME_RAILS_VERSION = 1

export interface Exposure { r: string; s: Surface; sl: string; p: number; k: ItemKind; i: string; rk: Ranker; v?: number; why?: string[]; pr?: number; o?: boolean }

const CODE = /^[a-z][a-z0-9_]{1,31}$/
const ID = /^[a-z0-9_-]{1,64}$/
/** Data attributes that mark a card as a recommendation. Position is its place in the list (0 first). */
export function rec(kind: ItemKind, id: string, position: number, ranker: Ranker, why?: (string | null | undefined)[], version?: number, propensity?: number) {
  return {
    'data-rec': `${kind}:${id}`, 'data-rec-pos': String(position), 'data-rec-rk': ranker,
    ...(why?.length ? { 'data-rec-why': why.filter((w): w is string => !!w && CODE.test(w)).slice(0, 4).join(',') } : {}),
    ...(version ? { 'data-rec-v': String(version) } : {}),
    ...(propensity && propensity > 0 && propensity <= 1 ? { 'data-rec-pr': propensity.toFixed(6) } : {}),
  }
}

/** Reads a marked element back into an exposure (exported for tests). Null when the marking is incomplete or malformed. */
export function readMark(el: Element, request: string, surface: Surface, slot: string, extra: string[] = []): Exposure | null {
  const [k, i] = (el.getAttribute('data-rec') ?? '').split(':')
  const p = Number(el.getAttribute('data-rec-pos')), rk = el.getAttribute('data-rec-rk') as Ranker | null
  if (!k || !i || !ID.test(i) || !rk || !Number.isInteger(p) || p < 0 || p > 199 || !CODE.test(slot)) return null
  const why = [...new Set([...(el.getAttribute('data-rec-why') ?? '').split(','), ...extra])].filter(w => CODE.test(w)).slice(0, 4)
  const v = Number(el.getAttribute('data-rec-v')), pr = Number(el.getAttribute('data-rec-pr'))
  return { r: request, s: surface, sl: slot, p, k: k as ItemKind, i, rk, ...(why.length ? { why } : {}), ...(v > 0 ? { v } : {}), ...(pr > 0 && pr <= 1 ? { pr } : {}) }
}

let queue: Exposure[] = []
const sent = new Set<string>()
let token: string | null = null
const FLUSH_MS = 20_000, MAX = 100, KEEP = 500

/** Queues one exposure; the same card in the same request is queued once. */
export function expose(e: Exposure) {
  const key = `${e.r}|${e.k}|${e.i}${e.o ? '|o' : ''}`
  if (sent.has(key)) return
  sent.add(key)
  if (sent.size > 5000) sent.clear()
  queue.push(e)
  if (queue.length > KEEP) queue = queue.slice(-KEEP)              // never grows without bound if the network is down
}
/** What goes out next (exported for tests). */
export function takeExposures(): Exposure[] { const out = queue.slice(0, MAX); queue = queue.slice(MAX); return out }

function flush() {
  if (!token) { queue = []; return }
  const batch = takeExposures()
  if (!batch.length) return
  void fetch(`${supabaseUrl}/rest/v1/rpc/record_exposures`, {
    method: 'POST', keepalive: true,
    headers: { apikey: supabaseKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ items: batch }),
  }).catch(() => { /* best effort: a lost batch is a few missing rows, never a broken screen */ })
}

if (configured && typeof window !== 'undefined') {
  supabase.auth.onAuthStateChange((_e, s) => { token = s?.access_token ?? null })
  window.setInterval(flush, FLUSH_MS)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush() })
  window.addEventListener('pagehide', flush)
}

const newRequest = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)))

/**
 * Watches every marked card inside the element this ref is put on (including that element, and cards that appear later)
 * and records each one the first time it is at least half visible. `slot` names the area (a rail kind, a Discover tab).
 * A callback ref, so it also works on an element that only appears after loading. A new slot starts a new request.
 */
export function useExposures<T extends HTMLElement>(surface: Surface, slot: string, extra: string[] = []) {
  const why = extra.join(',')
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => { stop.current?.(); stop.current = null }, [])
  return useCallback((root: T | null) => {
    stop.current?.(); stop.current = null
    if (!root || typeof IntersectionObserver === 'undefined') return
    const request = newRequest(), codes = why ? why.split(',') : []
    const watched = new WeakSet<Element>()
    const markOf = new WeakMap<Element, Element>()
    const io = new IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting || en.intersectionRatio < 0.5) continue
        io.unobserve(en.target)
        // An empty box (a rail still loading) is not something seen; look again when its content arrives.
        if (en.boundingClientRect.width < 1 || en.boundingClientRect.height < 1) { watched.delete(en.target); continue }
        const e = readMark(markOf.get(en.target) ?? en.target, request, surface, slot, codes)
        if (e) expose(e)
      }
    }, { threshold: [0.5] })
    // A mark on a box-less wrapper (display: contents) is watched through its first child that has a box.
    const scan = () => {
      const marks = [...(root.matches('[data-rec]') ? [root] : []), ...root.querySelectorAll('[data-rec]')]
      for (const m of marks) {
        let target: Element | null = m
        if (getComputedStyle(m).display === 'contents') { target = m.firstElementChild; if (target) markOf.set(target, m) }
        if (target && !watched.has(target)) { watched.add(target); io.observe(target) }
      }
    }
    scan()
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(scan)
    mo?.observe(root, { childList: true, subtree: true })
    // A tap on a marked card (or anything inside it) is an open: recorded for that card and for the area's own mark.
    const onClick = (ev: MouseEvent) => {
      const t = ev.target instanceof Element ? ev.target : null
      if (!t || !t.closest('a')) return                       // links open things; hide and follow buttons are not opens
      for (const m of new Set([t.closest('[data-rec]'), root.matches('[data-rec]') ? root : null])) {
        if (!m || !root.contains(m)) continue
        const e = readMark(m, request, surface, slot, codes)
        if (e) expose({ ...e, o: true })
      }
    }
    root.addEventListener('click', onClick, true)
    stop.current = () => { io.disconnect(); mo?.disconnect(); root.removeEventListener('click', onClick, true) }
  }, [surface, slot, why])
}
