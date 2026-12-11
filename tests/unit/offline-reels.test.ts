import { beforeEach, describe, expect, it, vi } from 'vitest'
import { maySave, toEvict, MAX_BYTES, MAX_ITEMS } from '../../src/lib/offlineReels'

describe('Reels offline: when a reel may be kept', () => {
  const base = { tier: 'good', saver: false, lowEnd: false, online: true }
  it('Wi-Fi yes; mobile data no; otherwise only on an excellent or good measured connection', () => {
    expect(maySave({ ...base, tier: 'poor', type: 'wifi' })).toBe(true)
    expect(maySave({ ...base, tier: 'excellent', type: 'cellular' })).toBe(false)
    expect(maySave({ ...base, tier: 'excellent' })).toBe(true)
    expect(maySave({ ...base, tier: 'moderate' })).toBe(false)
  })
  it('never on data saver, a constrained device or offline', () => {
    expect(maySave({ ...base, type: 'wifi', saver: true })).toBe(false)
    expect(maySave({ ...base, type: 'wifi', lowEnd: true })).toBe(false)
    expect(maySave({ ...base, type: 'wifi', online: false })).toBe(false)
  })
})

describe('Reels offline: staying within the budget', () => {
  const MB = 1024 * 1024
  it('drops the oldest until the new reel fits by size', () => {
    const list = [{ id: 'new', savedAt: 3, bytes: 100 * MB }, { id: 'mid', savedAt: 2, bytes: 100 * MB }, { id: 'old', savedAt: 1, bytes: 90 * MB }]
    expect(toEvict(list, 50 * MB)).toEqual(['old'])
    expect(toEvict(list, 10 * MB)).toEqual([])
    expect(toEvict(list, 50 * MB, 150 * MB)).toEqual(['old', 'mid'])
  })
  it('and by count', () => {
    const list = Array.from({ length: MAX_ITEMS }, (_, i) => ({ id: String(i), savedAt: i, bytes: 1 }))
    expect(toEvict(list, 1)).toEqual(['0'])
    expect(MAX_BYTES).toBe(300 * MB)
  })
})

describe('Reels offline: saved per account, removed when no longer visible', () => {
  class FakeCache { m = new Map<string, Response>(); async match(k: string) { return this.m.get(k)?.clone() } async put(k: string, r: Response) { this.m.set(k, new Response(await r.blob(), r)) } async delete(k: string) { return this.m.delete(k) } }
  let store: Map<string, FakeCache>
  beforeEach(() => {
    store = new Map()
    vi.stubGlobal('caches', { open: async (n: string) => { if (!store.has(n)) store.set(n, new FakeCache()); return store.get(n)! }, delete: async (n: string) => store.delete(n) })
    vi.stubGlobal('navigator', { onLine: true, connection: { type: 'wifi' }, storage: { estimate: async () => ({ quota: 10_000 * 1024 * 1024, usage: 0 }) } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob([new Uint8Array(1000)], { type: 'video/mp4' }), { headers: { 'content-type': 'video/mp4', 'content-length': '1000' } })))
  })
  it('keeps a reel watched past half, only once, under the account that watched it; others see nothing; sign-out clears all', async () => {
    const m = await import('../../src/lib/offlineReels'); m._reset()
    const post = { id: 'p1', is_reel: true, body: 'hi' } as never
    const url = vi.fn(async () => 'https://example/v.mp4')
    m.noteWatched('alice', post, 0.3, url)
    m.noteWatched('alice', post, 0.6, url); m.noteWatched('alice', post, 0.9, url)
    await vi.waitFor(async () => expect((await m.savedReels('alice')).map(r => r.id)).toEqual(['p1']))
    expect(url).toHaveBeenCalledTimes(1)
    expect(await m.savedReels('bob')).toEqual([])
    expect(await m.savedReelUrl('bob', 'p1')).toBeNull()
    m.noteWatched('alice', { id: 'p2', is_reel: false } as never, 1, url)                 // feed videos are not reels: not kept
    await m.pruneSaved('alice', async () => [])                                            // no longer visible to alice
    expect(await m.savedReels('alice')).toEqual([])
    m.clearOfflineReels(); expect(store.size).toBe(0)
  })
})
