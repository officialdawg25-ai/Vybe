import { currentPolicy } from './dataMode'
import type { Post } from './types'
import { OFFLINE_KEYS, clearOfflineData, readJson, writeJson } from './offlineMode'
import { forgetOfflineUrls } from './media'
import { forgetSeen } from './feedShuffle'
import { currentVideoQuality, pickContext, pickVideoPath } from './videoQuality'

/**
 * Snapshots of feeds, so going back to Home shows what was there at once (and where you were) while the server is asked for
 * what is new. Every snapshot is keyed by account. Only the Home feed ("home:" keys, its first DISK_KEPT posts) is also kept
 * on the device, so the app opens with posts already seen, including with no connection; it is removed on sign-out
 * (clearFeeds). The server stays authoritative: a snapshot is only shown until its refresh arrives, then reconciled with it.
 */
/** `order`: the shuffled order on screen (lib/feedShuffle), kept in memory only, so coming back finds every post where it was. */
export interface FeedSnapshot { posts: Post[]; done: boolean; scrollY: number; order?: string[] }
const store = new Map<string, FeedSnapshot>()
const MAX_KEPT = 120          // posts kept per feed; older ones are fetched again when scrolled to

const DISK_KEPT = 30
const onDisk = (key: string) => key.startsWith('home:')

export function readFeed(key?: string): FeedSnapshot | undefined {
  if (!key) return undefined
  const hit = store.get(key)
  if (hit || !onDisk(key)) return hit
  // From the device (a fresh app start): shown at the top, never at an old scroll position.
  const disk = readJson<Record<string, { posts: Post[] }>>(OFFLINE_KEYS.feed)?.[key]
  return disk?.posts?.length ? { posts: disk.posts, done: false, scrollY: 0 } : undefined
}
export function writeFeed(key: string | undefined, snap: FeedSnapshot) {
  if (!key) return
  store.set(key, { ...snap, posts: snap.posts.slice(0, MAX_KEPT), done: snap.done && snap.posts.length <= MAX_KEPT })
  // One account's Home feed on the device at a time (the signed-in one).
  if (onDisk(key) && snap.posts.length) writeJson(OFFLINE_KEYS.feed, { [key]: { posts: snap.posts.slice(0, DISK_KEPT) } })
}
export function clearFeeds(uid?: string | null) { store.clear(); clearOfflineData(uid); forgetOfflineUrls(); forgetSeen() }

/**
 * A fresh first page from the server, followed by the older posts we already had that the server says are still visible.
 * Posts that were deleted or hidden since (not in `stillVisible`) are dropped, and nothing older than the fresh page is
 * assumed: if the fresh page is short, it is everything there is.
 */
export function reconcile(fresh: Post[], cached: Post[], stillVisible: ReadonlySet<string>, pageSize: number): Post[] {
  if (fresh.length < pageSize) return fresh
  const ids = new Set(fresh.map(p => p.id))
  const oldest = fresh[fresh.length - 1].created_at
  return [...fresh, ...cached.filter(p => !ids.has(p.id) && p.created_at < oldest && stillVisible.has(p.id))]
}

/** The cached posts whose visibility has to be re-checked before showing them below a fresh page. */
export function olderThanPage(fresh: Post[], cached: Post[], pageSize: number): string[] {
  if (fresh.length < pageSize || !fresh.length) return []
  const ids = new Set(fresh.map(p => p.id)), oldest = fresh[fresh.length - 1].created_at
  return cached.filter(p => !ids.has(p.id) && p.created_at < oldest).map(p => p.id)
}

/** Puts a post the server just confirmed in its place (newest first), once. */
export function withConfirmed(list: Post[], confirmed?: Post | null): Post[] {
  if (!confirmed || list.some(p => p.id === confirmed.id)) return list
  const at = list.findIndex(p => p.created_at <= confirmed.created_at)
  return at < 0 ? [...list, confirmed] : [...list.slice(0, at), confirmed, ...list.slice(at)]
}

/** Appends a page, skipping anything already shown (a post can move between pages when new ones arrive). */
export const appendPage = (cur: Post[], page: Post[]) => [...cur, ...page.filter(n => !cur.some(c => c.id === n.id))]

/**
 * The file a feed shows for one photo or video: a photo's display copy (at most 1080 px wide, made on upload) unless the
 * device is set to High quality or the photo has none (older posts, small photos, GIFs); otherwise the original.
 */
export const shownPath = (m: { path: string; type: string; display_path?: string | null }, original = currentPolicy().originalPhotos) =>
  m.type === 'image' && m.display_path && !original ? m.display_path : m.path

/** Every stored file a page of posts will show first (cover image, gallery, author pictures), for one batched signing call. */
export const pagePaths = (posts: Post[]) => {
  const policy = currentPolicy(), original = policy.originalPhotos, ctx = pickContext(policy, false)
  return posts.flatMap(p => p.post_media?.length
    ? [p.profiles?.avatar_path, ...p.post_media.map(m => (m.type === 'video' ? pickVideoPath(m, currentVideoQuality(), ctx).path : shownPath(m, original)))]
    : [p.media_path, p.profiles?.avatar_path])
}

/** The videos a page of posts holds, for one batched Stream lookup. */
export const videoPaths = (posts: { post_media?: { path: string; type: string }[] | null }[]) => posts.flatMap(p => (p.post_media ?? []).filter(m => m.type === 'video').map(m => m.path))

/** How far ahead to start fetching the next page: less with data saver (chosen in Settings, or the browser's own setting / a slow connection). */
export const prefetchMargin = (): string => currentPolicy().pageMargin
