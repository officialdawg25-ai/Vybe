import { describe, expect, it } from 'vitest'
import { RAILS_PER_VISIT, pickRails, railSlot, shuffled } from '../../src/lib/feeds'

const KINDS = ['people', 'reels', 'memories', 'plans', 'artists', 'communities', 'live', 'trending', 'recaps', 'opportunities']

describe('Home suggestion rails', () => {
  it('keeps rails well apart: after the 4th post, then every 8 posts', () => {
    const slots = Array.from({ length: 40 }, (_, i) => railSlot(i))
    expect(slots.flatMap((s, i) => (s >= 0 ? [[i, s]] : []))).toEqual([[3, 0], [11, 1], [19, 2], [27, 3], [35, 4]])
  })
  it('orders every kind not hidden, each once, so a slot can fall through to the next kind with content', () => {
    expect(RAILS_PER_VISIT).toBeLessThan(KINDS.length)
    for (let n = 0; n < 50; n++) {
      const picked = pickRails(KINDS, new Set(['reels', 'live']))
      expect(picked).toHaveLength(KINDS.length - 2)
      expect(new Set(picked).size).toBe(picked.length)
      expect(picked).not.toContain('reels')
      expect(picked).not.toContain('live')
    }
    expect(pickRails(KINDS, new Set(KINDS))).toEqual([])
  })
  it('shuffles without losing, duplicating or mutating anything', () => {
    const kinds = [...KINDS]
    const out = shuffled(kinds, () => 0)
    expect([...out].sort()).toEqual([...KINDS].sort())
    expect(out).not.toEqual(KINDS)
    expect(kinds).toEqual(KINDS)
  })
  it('weights make a kind lead more often without ever shutting one out', () => {
    let seed = 7
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    const first: Record<string, number> = {}
    for (let n = 0; n < 4000; n++) { const k = pickRails(KINDS, new Set(), rand, { reels: 3, trending: 3 })[0]; first[k] = (first[k] ?? 0) + 1 }
    expect(first.reels).toBeGreaterThan(2 * first.artists)
    expect(first.trending).toBeGreaterThan(2 * first.communities)
    for (const k of KINDS) expect(first[k]).toBeGreaterThan(0)
    const all = pickRails(KINDS, new Set(['live']), rand, { reels: 3 })
    expect([...all].sort()).toEqual(KINDS.filter(k => k !== 'live').sort())
  })
})
