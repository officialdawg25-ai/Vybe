import { describe, expect, it } from 'vitest'
import { learn, learnedWeights, personalise, takeBatch, ui, view } from '../../src/lib/engagement'

describe('engagement (migration 75)', () => {
  it('batches one view per post (longest watch), merges learning nudges, drops glances and bad names', () => {
    takeBatch()
    view('p1', 1500); view('p1', 4000); view('p1', 2000, true); view('p2', 400)
    learn('rail', 'trending', 1); learn('rail', 'trending', 1); learn('creator', 'Bad Key!', 1); learn('rail', 'reels', 9)
    ui('recaps', 'create_open'); ui('recaps', 'Not Valid')
    const b = takeBatch()
    expect(b).toEqual([
      { t: 'view', p: 'p1', ms: 4000, c: true },
      { t: 'learn', k: 'rail', key: 'trending', d: 2 },
      { t: 'learn', k: 'rail', key: 'reels', d: 3 },
      { t: 'ui', s: 'recaps', a: 'create_open' },
    ])
    expect(takeBatch()).toEqual([])
  })
  it('never sends more than the server takes in one batch', () => {
    for (let i = 0; i < 70; i++) ui('home', 'rail_open_reels')
    expect(takeBatch()).toHaveLength(50)
    expect(takeBatch()).toHaveLength(20)
  })
  it('learned rail weights stay within ×0.25 and ×3 of the base', () => {
    const w = learnedWeights({ reels: 3, people: 2 }, ['reels', 'people', 'live'], { reels: 20, people: -10, live: 2 })
    expect(w).toEqual({ reels: 9, people: 0.5, live: 1.5 })
    expect(learnedWeights({ reels: 3 }, ['reels'], undefined)).toEqual({ reels: 3 })
  })
  it('personalising reorders a page a little, never drops or duplicates', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, author: i === 0 ? 'skip' : i === 5 ? 'fan' : 'x' }))
    const out = personalise(rows, [{ id: 'fan', score: 6, username: null, display_name: null }, { id: 'skip', score: -8, username: null, display_name: null }])
    expect(out.map(r => r.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(out.indexOf(rows[5])).toBeLessThan(5)                  // a favourite moves up
    expect(out.indexOf(rows[0])).toBeGreaterThan(0)               // a skipped creator moves down
    expect(out.indexOf(rows[0])).toBeLessThanOrEqual(3)           // but only a few places
    expect(personalise(rows, [])).toBe(rows)
  })
})
