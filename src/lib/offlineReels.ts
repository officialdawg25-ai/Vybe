import type { Post } from './types'
import { currentPolicy } from './dataMode'
import { netTier } from './velocity/network'

/**
 * Reels offline: reels this member has watched (at least half) are kept on this phone, so Reels still has something to play
 * with no connection. Previously watched only: nothing is downloaded that the member did not already choose to watch.
 *
 *  - When: on Wi-Fi (or where the phone does not say, on an excellent or good connection), never on data saver, a
 *    constrained device or a weaker connection. One download at a time, after the reel has played, so it never competes
 *    with what is on screen.
 *  - What: for an adaptive video, the pieces already played (lib/segmentCache) plus any that are missing, so it is never
 *    downloaded twice; otherwise its single file. And the post's details needed to show it. Files over MAX_FILE are skipped.
 *  - How much: at most MAX_ITEMS reels and MAX_BYTES (less when the phone reports little free space); the oldest saved go
 *    first.
 *  - Privacy: kept only in this app's storage on this phone, filed under the signed-in account, readable only by that
 *    account; after signing out it waits on a phone for that same account only (lib/offlineMode, clearOfflineData). A reel the member can no longer see online is removed the next
 *    time Reels loads it and finds it gone (forget).
 * Cache name deliberately does not start with "vybe-": the service worker clears those when it updates.
 */
export const CACHE = 'offline-reels-v1'
export const MAX_ITEMS = 30
export const MAX_BYTES = 300 * 1024 * 1024
export const MAX_FILE = 60 * 1024 * 1024
const WATCHED = 0.5

export interface SavedReel { id: string; savedAt: number; bytes: number; type: string; post: Post; /** An adaptive video, whole in lib/segmentCache under `id`: the address to play it from. */ hls?: { url: string; id: string } }
const fileKey = (uid: string, id: string) => `https://offline.vybe/${uid}/${id}`
const metaKey = (uid: string) => `https://offline.vybe/${uid}/index.json`
const has = () => typeof caches !== 'undefined'

/** Pure: whether this connection and device may save reels (unit-tested). */
export function maySave(o: { tier: string; saver: boolean; lowEnd: boolean; type?: string; online: boolean }): boolean {
  if (!o.online || o.saver || o.lowEnd) return false
  if (o.type === 'wifi' || o.type === 'ethernet') return true
  if (o.type === 'cellular' || o.type === 'bluetooth') return false
  return o.tier === 'excellent' || o.tier === 'good'
}
/** Pure: which saved reels to drop so that one more of `incoming` bytes fits (oldest first). */
export function toEvict(list: Pick<SavedReel, 'id' | 'savedAt' | 'bytes'>[], incoming: number, maxBytes = MAX_BYTES, maxItems = MAX_ITEMS): string[] {
  const keep = [...list].sort((a, b) => b.savedAt - a.savedAt)
  let total = keep.reduce((n, r) => n + r.bytes, 0) + incoming, count = keep.length + 1
  const out: string[] = []
  while (keep.length && (total > maxBytes || count > maxItems)) { const r = keep.pop()!; out.push(r.id); total -= r.bytes; count-- }
  return out
}

async function readIndex(uid: string): Promise<SavedReel[]> {
  if (!has()) return []
  try { const r = await (await caches.open(CACHE)).match(metaKey(uid)); return r ? ((await r.json()) as SavedReel[]) : [] } catch { return [] }
}
async function writeIndex(uid: string, list: SavedReel[]) {
  await (await caches.open(CACHE)).put(metaKey(uid), new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }))
}
async function budget(): Promise<number> {
  try { const e = await navigator.storage?.estimate?.(); if (e?.quota) return Math.min(MAX_BYTES, Math.max(0, (e.quota - (e.usage ?? 0)) * 0.25)) } catch { /* unknown */ }
  return MAX_BYTES
}

let busy = false
const asked = new Set<string>()                     // reels already considered this session
const queue: { uid: string; post: Post; url: () => Promise<string | null>; whole?: () => Promise<{ hls: string; id: string } | null> }[] = []

/** Called by the player as a reel plays: once `fraction` reaches half, the reel is queued for keeping (if allowed). */
export function noteWatched(uid: string | null | undefined, post: Post, fraction: number, url: () => Promise<string | null>, whole?: () => Promise<{ hls: string; id: string } | null>) {
  if (!uid || !has() || fraction < WATCHED || !(post as { is_reel?: boolean }).is_reel) return
  if (asked.has(post.id)) return
  asked.add(post.id)
  queue.push({ uid, post, url, whole }); void drain()
}

async function drain() {
  if (busy) return
  busy = true
  try {
    while (queue.length) {
      const job = queue.shift()!
      const n = navigator as Navigator & { connection?: { type?: string } }
      if (!maySave({ tier: netTier(), ...currentPolicy(), type: n.connection?.type, online: navigator.onLine !== false })) continue
      const list = await readIndex(job.uid)
      if (list.some(r => r.id === job.post.id)) continue
      await save(job, list).catch(() => {})
    }
  } finally { busy = false }
}

async function save(job: (typeof queue)[number], list: SavedReel[]) {
  if (job.whole) {
    const w = await job.whole()
    if (w) await writeIndex(job.uid, [{ id: job.post.id, savedAt: Date.now(), bytes: 0, type: 'hls', post: job.post, hls: { url: w.hls, id: w.id } }, ...list].slice(0, MAX_ITEMS))
    return
  }
  const url = await job.url(); if (!url) return
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' })
  const size = Number(res.headers.get('content-length') || 0)
  if (!res.ok || size > MAX_FILE) return
  const blob = await res.blob()
  if (!blob.size || blob.size > MAX_FILE || !/^video\//.test(blob.type || res.headers.get('content-type') || '')) return
  const cap = await budget()
  if (blob.size > cap) return
  const c = await caches.open(CACHE)
  const drop = toEvict(list, blob.size, cap)
  for (const id of drop) await c.delete(fileKey(job.uid, id))
  await c.put(fileKey(job.uid, job.post.id), new Response(blob, { headers: { 'content-type': blob.type || 'video/mp4' } }))
  const next = [{ id: job.post.id, savedAt: Date.now(), bytes: blob.size, type: blob.type || 'video/mp4', post: job.post }, ...list.filter(r => !drop.includes(r.id))]
  await writeIndex(job.uid, next)
}

/** This account's saved reels, newest first. */
export const savedReels = async (uid: string) => {
  const { keptFull } = await import('./segmentCache')
  return (await readIndex(uid)).filter(r => !r.hls || keptFull(r.hls.id)).sort((a, b) => b.savedAt - a.savedAt)
}
/** A playable address for a saved reel (release it with URL.revokeObjectURL when done), or null. */
export async function savedReelUrl(uid: string, id: string): Promise<string | null> {
  if (!has()) return null
  const r = await (await caches.open(CACHE)).match(fileKey(uid, id))
  return r ? URL.createObjectURL(await r.blob()) : null
}
/** Removes one saved reel (deleted, hidden or no longer visible to this account). */
export async function forget(uid: string, id: string) {
  if (!has()) return
  const list = await readIndex(uid); if (!list.some(r => r.id === id)) return
  const gone = list.find(r => r.id === id)!
  if (gone.hls) await (await import('./segmentCache')).dropVideo(gone.hls.id); else await (await caches.open(CACHE)).delete(fileKey(uid, id))
  await writeIndex(uid, list.filter(r => r.id !== id))
}
/** Drops saved reels this account can no longer see (deleted, hidden, removed by moderation, visibility changed): asks the
 *  server, under the usual row security, which of the saved ids it still returns. Once per app session, when online. */
let pruned = false
export async function pruneSaved(uid: string, stillVisible: (ids: string[]) => Promise<string[]>) {
  if (pruned || !has() || navigator.onLine === false) return
  pruned = true
  const list = await readIndex(uid); if (!list.length) return
  const ok = new Set(await stillVisible(list.map(r => r.id)))
  for (const r of list) if (!ok.has(r.id)) await forget(uid, r.id)
}

/** Sign-out: every saved reel of every account on this device. */
export function clearOfflineReels() { if (has()) for (const c of [CACHE, 'reel-segments-v1']) void caches.delete(c).catch(() => {}) }
export const _queue = () => queue
export const _reset = () => { queue.length = 0; asked.clear(); busy = false; pruned = false }
