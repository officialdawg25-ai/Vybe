import { describe, expect, it } from 'vitest'
import { PLAN_KINDS, STAGES, STAGE_TEXT, kindLabel, rands, until } from '../../src/lib/plans'

describe('plans helpers', () => {
  it('has the five kinds and the eight lifecycle steps, each with words', () => {
    expect(PLAN_KINDS.map(k => k.id)).toEqual(['spontaneous', 'experience', 'open_invite', 'mission', 'gathering'])
    expect(STAGES).toHaveLength(8)
    for (const s of STAGES) expect(STAGE_TEXT[s][1].length).toBeGreaterThan(5)
    expect(kindLabel(null)).toBe('Experience')
  })
  it('writes deadlines in plain words', () => {
    const now = Date.parse('2026-12-10T10:00:00Z')
    expect(until('2026-12-10T10:20:00Z', now)).toBe('in 20 min')
    expect(until('2026-12-10T13:00:00Z', now)).toBe('in 3 hours')
    expect(until('2026-12-11T10:00:00Z', now)).toBe('tomorrow')
    expect(until('2026-12-15T10:00:00Z', now)).toBe('in 5 days')
    expect(until('2026-12-09T10:00:00Z', now)).toBe('now')
  })
  it('shows rand amounts without needless cents', () => {
    expect(rands(9000)).toBe('R90')
    expect(rands(4550)).toMatch(/^R45[.,]50$/)
  })
})
