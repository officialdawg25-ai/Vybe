import { OFFLINE_KEYS, readJson, writeJson } from './offlineMode'

/**
 * The order a feed is shown in. The server still answers newest first (paging, privacy and reconciling depend on that); this
 * only decides the order on screen, so nobody can predict the next post from the last one, while new posts always lead.
 *
 *  1. New and unseen first: posts from the last FRESH_MS that this reader has not looked at yet open the page, newest first.
 *  2. Everything else is drawn in a weighted random order (Efraimidis–Spirakis): a post is more likely to come early when it
 *     is recent, from a friend, from a creator this reader keeps finishing (what VYBE learned, `my_feed_affinity`), and not
 *     seen yet; less likely when it was already seen or its creator is often skipped. Every post still appears exactly once.
 *  3. A final pass keeps the mix varied: never the same person twice in a row, never three posts of one kind (photo, video,
 *     text, poll, plan) in a row, when another post close by can go in between.
 *
 * "Seen" is a post that was at least a second on screen (engagement.view), remembered on this device for this account only
 * (bounded, removed on sign-out). Pure functions take `now` and `rand`, so they are unit-tested.
 */
export const FRESH_MS = 12 * 3600_000
const HALF_LIFE_MS = 72 * 3600_000
const LOOKAHEAD = 5

export interface ShufflePost {
  id: string
  author: string
  created_at: string
  post_media?: { type: string }[] | null
  poll?: unknown
  event_id?: string | null
}
export interface ShuffleContext {
  now: number
  uid?: string | null
  seen: ReadonlySet<string>
  friends?: ReadonlySet<string>
  /** Learned creator scores (negative: often skipped or hidden; positive: watched to the end). */
  creators?: ReadonlyMap<string, number>
  rand?: () => number
}

const age = (p: ShufflePost, now: number) => Math.max(0, now - Date.parse(p.created_at))
export const isFresh = (p: ShufflePost, c: Pick<ShuffleContext, 'now' | 'seen'>) => age(p, c.now) < FRESH_MS && !c.seen.has(p.id)

/** The kind of a post, for variety. */
export function kindOf(p: ShufflePost): string {
  if (p.poll) return 'poll'
  if (p.event_id) return 'plan'
  const m = p.post_media ?? []
  if (m.some(x => x.type === 'video')) return 'video'
  if (m.length) return 'photo'
  return 'text'
}

/** How strongly a post (not fresh) is pulled towards the top. Always above zero, so any post can come early. */
export function weightOf(p: ShufflePost, c: ShuffleContext): number {
  // Gentle pulls, so the order really is mixed (a strong recency pull just rebuilds newest-first on a feed that spans weeks):
  // a week-old post is about half as likely to come early as one from today, never left at the bottom.
  const recency = 0.45 + 0.55 * Math.pow(0.5, age(p, c.now) / HALF_LIFE_MS)
  const learned = Math.max(-4, Math.min(6, c.creators?.get(p.author) ?? 0))
  const affinity = Math.max(0.6, 1 + learned * 0.08)
  const friend = c.friends?.has(p.author) ? 1.25 : 1
  const seen = c.seen.has(p.id) ? 0.5 : 1
  return recency * affinity * friend * seen
}

/** Reorders so the same person never follows themselves and one kind never runs three in a row, when a post close by fixes it. */
export function spread<T extends ShufflePost>(list: T[], before: T[] = []): T[] {
  const rest = [...list], out: T[] = []
  const tail = () => [...before, ...out]
  const clash = (p: T) => {
    const t = tail(), a = t[t.length - 1], b = t[t.length - 2]
    if (a && a.author === p.author) return 2
    if (a && b && kindOf(a) === kindOf(p) && kindOf(b) === kindOf(p)) return 1
    return 0
  }
  while (rest.length) {
    let pick = 0, best = clash(rest[0])
    for (let i = 1; best > 0 && i < Math.min(rest.length, LOOKAHEAD + 1); i++) { const c = clash(rest[i]); if (c < best) { best = c; pick = i } }
    out.push(rest.splice(pick, 1)[0])
  }
  return out
}

/**
 * The display order for a block of posts (a first page, or a page appended while scrolling). `before` is what is already
 * shown above it, so the block's first post does not repeat the last person on screen.
 */
export function arrange<T extends ShufflePost>(posts: T[], c: ShuffleContext, before: T[] = []): T[] {
  const rand = c.rand ?? Math.random
  const own = (p: T) => Boolean(c.uid) && p.author === c.uid
  // In the server's order, which is newest first.
  const fresh = posts.filter(p => isFresh(p, c) || (own(p) && age(p, c.now) < FRESH_MS))
  const freshIds = new Set(fresh.map(p => p.id))
  const rest = posts.filter(p => !freshIds.has(p.id))
    .map(p => ({ p, key: Math.pow(rand() || 1e-9, 1 / weightOf(p, c)) }))
    .sort((a, b) => b.key - a.key).map(x => x.p)
  // New posts keep their newest-first order (only spread apart when one person posted several in a row).
  const lead = spread(fresh, before)
  return [...lead, ...spread(rest, [...before, ...lead])]
}

/**
 * Keeps the order already on screen and places what is new: posts not shown before go to the top (newest and unseen
 * first), posts that disappeared are dropped. Used when a feed refreshes in the background, so nothing jumps under the reader.
 */
export function mergeOrder<T extends ShufflePost>(order: string[], posts: T[], c: ShuffleContext): T[] {
  const byId = new Map(posts.map(p => [p.id, p]))
  const kept = order.map(id => byId.get(id)).filter((p): p is T => Boolean(p))
  const known = new Set(kept.map(p => p.id))
  const added = posts.filter(p => !known.has(p.id))
  if (!added.length) return kept
  // Added posts newer than everything kept lead; older ones (a refreshed page further down) are shuffled in after them.
  const newest = kept.reduce((m, p) => (p.created_at > m ? p.created_at : m), '')
  const top = added.filter(p => p.created_at > newest)
  const below = added.filter(p => p.created_at <= newest)
  return [...arrange(top, c), ...kept, ...arrange(below, c, kept)]
}

/* ------------------------------------------------------------------ seen on this device */
const SEEN_MAX = 1500
let seen: { uid: string; ids: Map<string, number> } | null = null
let saveTimer: ReturnType<typeof setTimeout> | undefined
function load(uid: string) {
  if (seen?.uid === uid) return seen.ids
  const d = readJson<{ uid?: string; ids?: [string, number][] }>(OFFLINE_KEYS.seen)
  const ids = new Map(d?.uid === uid && Array.isArray(d.ids) ? d.ids.filter(e => Array.isArray(e) && typeof e[0] === 'string') : [])
  seen = { uid, ids }
  return ids
}
/** Posts this account has looked at on this device. */
export const seenPosts = (uid?: string | null): ReadonlySet<string> => (uid ? new Set(load(uid).keys()) : new Set())
/** Called when a post has been on screen for a second or more. */
export function markSeen(uid: string | null | undefined, post: string) {
  if (!uid) return
  const ids = load(uid)
  ids.delete(post); ids.set(post, Date.now())
  while (ids.size > SEEN_MAX) ids.delete(ids.keys().next().value!)
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => writeJson(OFFLINE_KEYS.seen, { uid, ids: [...ids] }), 1500)
}
/** Sign-out: nothing of this account's reading is left behind. */
export const forgetSeen = () => { seen = null; clearTimeout(saveTimer) }
