import { configured, supabase, supabaseKey, supabaseUrl } from './supabase'

/**
 * Views, learning and screen analytics (migration 75), batched into one request every 20 seconds and when the page is
 * hidden (a keepalive fetch, so the last batch survives the app closing). Signed-out visits send nothing.
 *
 *  - view(post, ms, completed): one per post per visit, the longest watch wins; the server counts a person once a day.
 *  - learn(kind, key, delta): small nudges (rails opened or hidden, creators watched to the end or skipped). The server
 *    ignores them when the member switched learning off.
 *  - ui(screen, action): an anonymous tally, no user, device or content id.
 */
export type Screen = 'home' | 'reels' | 'discover' | 'recaps' | 'friends' | 'trending' | 'opportunities' | 'communities' | 'profile' | 'search' | 'messages'
type Ev = { t: 'view'; p: string; ms: number; c: boolean } | { t: 'learn'; k: 'rail' | 'creator'; key: string; d: number } | { t: 'ui'; s: Screen; a: string }

const views = new Map<string, { ms: number; c: boolean }>()
let queue: Ev[] = []
let token: string | null = null
const FLUSH_MS = 20_000, MAX = 50

export function view(post: string, ms: number, completed = false) {
  if (ms < 1000 && !completed) return
  const cur = views.get(post)
  views.set(post, { ms: Math.max(cur?.ms ?? 0, Math.round(ms)), c: Boolean(cur?.c || completed) })
}
export function learn(kind: 'rail' | 'creator', key: string, delta: number) {
  if (!/^[a-z0-9_-]{1,64}$/.test(key) || !delta) return
  // the latest nudge for the same thing is merged, so a busy session stays one small batch
  const same = queue.find(e => e.t === 'learn' && e.k === kind && e.key === key) as Extract<Ev, { t: 'learn' }> | undefined
  if (same) same.d = Math.max(-3, Math.min(3, same.d + delta)); else queue.push({ t: 'learn', k: kind, key, d: Math.max(-3, Math.min(3, delta)) })
}
export function ui(screen: Screen, action: string) {
  if (/^[a-z][a-z0-9_]{1,47}$/.test(action)) queue.push({ t: 'ui', s: screen, a: action })
}

/** What goes out next (exported for tests). Views first, capped at the server's batch size; the rest waits. */
// Things still on screen when the page is hidden (a post being read, the reel playing) report what they have so far; view()
// keeps the longest time per post, so reporting again later never double counts.
const live = new Set<() => void>()
export function onScreen(report: () => void) { live.add(report); return () => { live.delete(report) } }
export function takeBatch(): Ev[] {
  for (const r of live) { try { r() } catch { /* a stale reporter never blocks the batch */ } }
  const out: Ev[] = []
  for (const [p, v] of views) { if (out.length >= MAX) break; out.push({ t: 'view', p, ms: v.ms, c: v.c }); views.delete(p) }
  const room = MAX - out.length
  out.push(...queue.slice(0, room)); queue = queue.slice(room)
  return out
}

function flush() {
  if (!token) { views.clear(); queue = []; return }
  const batch = takeBatch()
  if (!batch.length) return
  void fetch(`${supabaseUrl}/rest/v1/rpc/record_engagement`, {
    method: 'POST', keepalive: true,
    headers: { apikey: supabaseKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ events: batch }),
  }).catch(() => { /* best effort: a lost batch is a few lost counts */ })
}

if (configured && typeof window !== 'undefined') {
  supabase.auth.onAuthStateChange((_e, s) => { token = s?.access_token ?? null })
  window.setInterval(flush, FLUSH_MS)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush() })
  window.addEventListener('pagehide', flush)
}

// ---------------------------------------------------------------- reading it back
export interface Affinity { off: boolean; rails: Record<string, number>; creators: { id: string; score: number; username: string | null; display_name: string | null }[] }
let mine: { at: number; p: Promise<Affinity | null> } | null = null
/** What VYBE learned about me (cached a few minutes). Null when the server does not have it yet. */
export function myAffinity(fresh = false): Promise<Affinity | null> {
  if (!fresh && mine && Date.now() - mine.at < 5 * 60_000) return mine.p
  const p = (async () => {
    const { data, error } = await supabase.rpc('my_feed_affinity')
    // Only an answer shaped like an affinity is used: anything else reads as "not learned yet".
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null
    const d = data as Partial<Affinity>
    return { off: Boolean(d.off), rails: d.rails && typeof d.rails === 'object' && !Array.isArray(d.rails) ? d.rails : {}, creators: Array.isArray(d.creators) ? d.creators : [] }
  })()
  mine = { at: Date.now(), p }
  return p
}
export async function setLearning(on: boolean) {
  const { error } = await supabase.rpc('set_feed_learning', { p_on: on })
  if (error) throw new Error(error.message)
  mine = null
}
export interface Insights { views: number; completes: number; watch_ms: number; viewers_7d: number }
export async function insights(post: string): Promise<Insights | null> {
  const { data, error } = await supabase.rpc('post_insights', { p_post: post })
  return error ? null : (data as Insights | null)
}

/** Rail weights for this visit: the base weight, nudged by what the reader opened (up to ×3) or hid (down to ×0.25). */
export function learnedWeights<K extends string>(base: Partial<Record<K, number>>, kinds: K[], learned?: Record<string, number>): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {}
  for (const k of kinds) {
    const s = learned?.[k] ?? 0
    out[k] = (base[k] ?? 1) * Math.min(3, Math.max(0.25, 1 + s / 4))
  }
  return out
}

/** A page of reels, gently reordered: creators the viewer keeps skipping go last, ones they finish move up a little.
 *  Never drops anything and never moves a reel more than a few places, so freshness still leads. */
export function personalise<T extends { id: string; author: string }>(rows: T[], creators: Affinity['creators'] = []): T[] {
  if (!creators.length) return rows
  const score = new Map(creators.map(c => [c.id, c.score]))
  return rows.map((r, i) => ({ r, k: i - Math.max(-3, Math.min(3, (score.get(r.author) ?? 0) / 2)) }))
    .sort((a, b) => a.k - b.k).map(x => x.r)
}
