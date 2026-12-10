import { describe, expect, it } from 'vitest'
import { banditWeights, placementOdds, rerank } from '../../src/lib/recs'

type T = { id: string; owner?: string; at?: string }
const keys = (l: T[]) => l.map(t => t.id)
const spec = { key: (t: T) => `post:${t.id}`, owner: (t: T) => t.owner, created: (t: T) => t.at }
const NOW = Date.parse('2026-12-10T12:00:00Z')
const old = '2026-11-01T00:00:00Z', fresh = '2026-12-09T12:00:00Z'

describe('shared re-rank (migration 98)', () => {
  it('moves cards seen often without opening to the end, keeping order, never dropping any', () => {
    const l = ['a', 'b', 'c', 'd'].map(id => ({ id }))
    expect(keys(rerank(l, { key: spec.key }, new Set(['post:a', 'post:c']), NOW))).toEqual(['b', 'd', 'a', 'c'])
    expect(keys(rerank(l, { key: spec.key }, new Set(), NOW))).toEqual(['a', 'b', 'c', 'd'])
  })
  it('keeps the same owner from appearing twice in a row when another fits within three places', () => {
    const l = [{ id: '1', owner: 'x' }, { id: '2', owner: 'x' }, { id: '3', owner: 'x' }, { id: '4', owner: 'y' }]
    expect(keys(rerank(l, { key: spec.key, owner: spec.owner }, new Set(), NOW))).toEqual(['1', '4', '2', '3'])
    const all = [{ id: '1', owner: 'x' }, { id: '2', owner: 'x' }]
    expect(keys(rerank(all, { key: spec.key, owner: spec.owner }, new Set(), NOW))).toEqual(['1', '2'])           // nothing else fits
  })
  it('gives one thing from the last 72 hours a place in the first three', () => {
    const l = [{ id: 'a', at: old }, { id: 'b', at: old }, { id: 'c', at: old }, { id: 'd', at: old }, { id: 'e', at: fresh }]
    expect(keys(rerank(l, { key: spec.key, created: spec.created }, new Set(), NOW))).toEqual(['a', 'b', 'e', 'c', 'd'])
    const already = [{ id: 'a', at: fresh }, { id: 'b', at: old }, { id: 'c', at: old }, { id: 'd', at: fresh }]
    expect(keys(rerank(already, { key: spec.key, created: spec.created }, new Set(), NOW))).toEqual(['a', 'b', 'c', 'd'])
    expect(keys(rerank(l, spec, new Set(['post:e']), NOW))).toEqual(['a', 'b', 'c', 'd', 'e'])                   // a stale new thing is not promoted
  })
})

describe('Home rail experiment (version 2)', () => {
  it('weights rail kinds by their real action rate with an exploration bonus, clamped to 0.5–2', () => {
    const w = banditWeights({ reels: 3, plans: 2 }, ['reels', 'plans', 'recaps'], { reels: { shown: 1000, acted: 300 }, plans: { shown: 1000, acted: 30 } })
    expect(w.reels!).toBeGreaterThan(3)
    expect(w.plans!).toBeLessThan(2)
    expect(w.plans!).toBeGreaterThanOrEqual(1)                                  // never below half
    expect(w.recaps).toBe(1)                                                    // too few shows: unchanged
    expect(banditWeights({ reels: 3 }, ['reels'], null)).toEqual({ reels: 3 })
  })
  it('records the chance each rail had of its place in the weighted draw', () => {
    const o = placementOdds(['a', 'b', 'c'], { a: 2, b: 1, c: 1 })
    expect(o.a).toBeCloseTo(0.5); expect(o.b).toBeCloseTo(0.5); expect(o.c).toBeCloseTo(1)
  })
})
