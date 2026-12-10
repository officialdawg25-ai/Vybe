import { describe, expect, it } from 'vitest'

// Device storage for the Node test run.
if (typeof globalThis.localStorage === 'undefined') { const m = new Map<string, string>(); (globalThis as unknown as { localStorage: Storage }).localStorage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: k => void m.delete(k), clear: () => m.clear(), key: i => [...m.keys()][i] ?? null, get length() { return m.size } } }

const { clearFeeds, readFeed, writeFeed } = await import('../../src/lib/feedCache')
const { OFFLINE_KEYS } = await import('../../src/lib/offlineMode')
const post = (i: number) => ({ id: `p${i}`, created_at: new Date(2026, 0, 1, 0, i).toISOString() }) as never

describe('offline feed snapshot', () => {
  it('keeps only the Home feed on the device, at most 30 posts, and opens it at the top', () => {
    writeFeed('home:u1:all', { posts: Array.from({ length: 50 }, (_, i) => post(i)), done: false, scrollY: 900 })
    writeFeed('community:c1', { posts: [post(1)], done: true, scrollY: 0 })
    const disk = JSON.parse(localStorage.getItem(OFFLINE_KEYS.feed)!)
    expect(Object.keys(disk)).toEqual(['home:u1:all'])
    expect(disk['home:u1:all'].posts).toHaveLength(30)
    clearFeedsMemoryOnly()
    const snap = readFeed('home:u1:all')!
    expect(snap.posts).toHaveLength(30); expect(snap.scrollY).toBe(0); expect(snap.done).toBe(false)
    expect(readFeed('community:c1')).toBeUndefined()
  })
  it('sign-out removes everything kept for offline use', () => {
    localStorage.setItem(OFFLINE_KEYS.urls, '{"a":"b"}')
    clearFeeds()
    expect(localStorage.getItem(OFFLINE_KEYS.feed)).toBeNull()
    expect(localStorage.getItem(OFFLINE_KEYS.urls)).toBeNull()
    expect(readFeed('home:u1:all')).toBeUndefined()
  })
})

/** A fresh app start: memory is empty, the device copy remains. */
function clearFeedsMemoryOnly() {
  const keep = localStorage.getItem(OFFLINE_KEYS.feed)
  clearFeeds()
  if (keep) localStorage.setItem(OFFLINE_KEYS.feed, keep)
}
