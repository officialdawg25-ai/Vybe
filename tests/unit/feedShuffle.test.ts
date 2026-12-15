import { describe, expect, it } from 'vitest'
import { FRESH_MS, arrange, kindOf, mergeOrder, spread, weightOf } from '../../src/lib/feedShuffle'

const NOW = Date.parse('2026-12-15T12:00:00Z')
const at = (h: number) => new Date(NOW - h * 3600_000).toISOString()
const post = (id: string, author: string, hoursAgo: number, media?: string) => ({ id, author, created_at: at(hoursAgo), post_media: media ? [{ type: media }] : [] })
const seeded = (s = 7) => () => { s = (s * 16807) % 2147483647; return s / 2147483647 }

describe('feed shuffle', () => {
  const posts = [post('n1', 'a', 1), post('n2', 'b', 3), ...Array.from({ length: 20 }, (_, i) => post(`o${i}`, `u${i % 6}`, 20 + i * 5, i % 3 ? 'image' : undefined))]

  it('puts new, unseen posts first, newest first', () => {
    const out = arrange(posts, { now: NOW, seen: new Set(), rand: seeded() })
    expect(out.slice(0, 2).map(p => p.id)).toEqual(['n1', 'n2'])
    expect(out).toHaveLength(posts.length)
    expect(new Set(out.map(p => p.id)).size).toBe(posts.length)
  })
  it('a new post already seen is shuffled with the rest', () => {
    const out = arrange(posts, { now: NOW, seen: new Set(['n1']), rand: seeded() })
    expect(out[0].id).toBe('n2')
  })
  it('the order changes from visit to visit, but every post is kept', () => {
    const a = arrange(posts, { now: NOW, seen: new Set(), rand: seeded(3) }).map(p => p.id)
    const b = arrange(posts, { now: NOW, seen: new Set(), rand: seeded(99) }).map(p => p.id)
    expect(a.slice(2)).not.toEqual(b.slice(2))
    expect([...a].sort()).toEqual([...b].sort())
  })
  it('never shows the same person twice in a row when another post can go between', () => {
    for (let s = 1; s < 30; s++) {
      const out = arrange(posts, { now: NOW, seen: new Set(), rand: seeded(s) })
      for (let i = 1; i < out.length; i++) expect(out[i].author === out[i - 1].author && out[i].created_at > at(FRESH_MS / 3600_000)).toBe(false)
    }
  })
  it('weights: recent, friends and learned creators rise; seen posts sink', () => {
    const c = { now: NOW, seen: new Set<string>() }
    const p = post('x', 'z', 30)
    const base = weightOf(p, c)
    expect(weightOf(post('y', 'z', 300), c)).toBeLessThan(base)
    expect(weightOf(p, { ...c, friends: new Set(['z']) })).toBeGreaterThan(base)
    expect(weightOf(p, { ...c, creators: new Map([['z', 5]]) })).toBeGreaterThan(base)
    expect(weightOf(p, { ...c, creators: new Map([['z', -4]]) })).toBeLessThan(base)
    expect(weightOf(p, { ...c, seen: new Set(['x']) })).toBeLessThan(base)
    expect(weightOf(post('old', 'z', 10_000), { ...c, seen: new Set(['old']), creators: new Map([['z', -9]]) })).toBeGreaterThan(0)
  })
  it('spread separates one person’s run', () => {
    const out = spread([post('1', 'a', 1), post('2', 'a', 2), post('3', 'b', 3)])
    expect(out.map(p => p.author)).toEqual(['a', 'b', 'a'])
  })
  it('kinds', () => {
    expect(kindOf(post('1', 'a', 1, 'video'))).toBe('video')
    expect(kindOf(post('1', 'a', 1, 'image'))).toBe('photo')
    expect(kindOf({ ...post('1', 'a', 1), event_id: 'e' })).toBe('plan')
    expect(kindOf(post('1', 'a', 1))).toBe('text')
  })
  it('mergeOrder keeps what is on screen, puts newer posts on top and older ones after', () => {
    const shown = [post('b', 'x', 5), post('a', 'y', 6)]
    const out = mergeOrder(['b', 'a'], [post('new', 'z', 0.5), ...shown, post('older', 'w', 50)], { now: NOW, seen: new Set() })
    expect(out.map(p => p.id)).toEqual(['new', 'b', 'a', 'older'])
    expect(mergeOrder(['b', 'a'], [shown[1]], { now: NOW, seen: new Set() }).map(p => p.id)).toEqual(['a'])
  })
})

describe('feed shuffle is a real mix on a feed that spans weeks', () => {
  it('older posts are not simply listed newest first', () => {
    const many = Array.from({ length: 15 }, (_, i) => post(`w${i}`, `u${i}`, 24 * (i + 1)))      // one a day for two weeks
    let chrono = 0, early = 0
    for (let s = 1; s <= 200; s++) {
      const out = arrange(many, { now: NOW, seen: new Set(), rand: seeded(s) }).map(p => p.id)
      if (out.join() === many.map(p => p.id).join()) chrono++
      if (out.slice(0, 5).some(id => Number(id.slice(1)) >= 10)) early++                              // a post 11+ days old in the top 5
    }
    expect(chrono).toBe(0)
    expect(early).toBeGreaterThan(40)
  })
})
