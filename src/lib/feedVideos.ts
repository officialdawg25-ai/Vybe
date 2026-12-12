/**
 * The feed's videos, in the order they are on the page, so the post-video viewer can move up and down through them
 * without leaving it. Each post with its own videos (not reels: those open in Reels) registers its media box and a way
 * to read its current videos and controls; the viewer reads them live, so a like or save made in the viewer shows at
 * once on both. Only posts that are on screen in the page (not in a hidden tab) take part.
 */
import type { ViewerTalk } from '../components/PostVideoViewer'
import type { Item } from '../components/PostMedia'

export interface FeedVideo { id: string; node: HTMLElement; get: () => { items: Item[]; talk: ViewerTalk } }

const entries = new Map<string, FeedVideo>()
const listeners = new Set<() => void>()

export function registerFeedVideo(e: FeedVideo): () => void {
  entries.set(e.id, e)
  return () => { if (entries.get(e.id) === e) entries.delete(e.id) }
}
/** A registered post's state changed (liked, saved, counts): the viewer re-reads it. */
export function feedVideoChanged() { listeners.forEach(f => f()) }
export function onFeedVideos(f: () => void): () => void { listeners.add(f); return () => { listeners.delete(f) } }

/** The feed's videos in page order (top to bottom), only those actually shown. */
export function feedVideos(): FeedVideo[] {
  return [...entries.values()]
    .filter(e => e.node.isConnected && e.node.getClientRects().length > 0)
    .sort((a, b) => (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
}
export function feedVideo(id: string | null | undefined): FeedVideo | undefined { return id ? entries.get(id) : undefined }
