import { describe, expect, it } from 'vitest'
import { sealedProgress, untilText } from '../../src/components/profile/Keepsakes'

const now = Date.UTC(2026, 11, 23, 12)
const at = (days: number) => new Date(now + days * 86400e3).toISOString()

describe('time capsule countdown', () => {
  it('uses the coarsest whole unit', () => {
    expect(untilText(at(10 * 365.25 + 1), now)).toBe('in 10 years')
    expect(untilText(at(366), now)).toBe('in 1 year')
    expect(untilText(at(65), now)).toBe('in 2 months')
    expect(untilText(at(3), now)).toBe('in 3 days')
    expect(untilText(new Date(now + 5.5 * 3600e3).toISOString(), now)).toBe('in 5 hours')
    expect(untilText(new Date(now + 60e3).toISOString(), now)).toBe('in 1 hour')
    expect(untilText(at(-1), now)).toBe('now')
  })
  it('progress runs from sealing to opening and stays within 0..1', () => {
    expect(sealedProgress({ created_at: at(-10), release_at: at(10) }, now)).toBeCloseTo(0.5)
    expect(sealedProgress({ created_at: at(-10), release_at: at(-1) }, now)).toBe(1)
    expect(sealedProgress({ created_at: at(1), release_at: at(10) }, now)).toBe(0)
  })
})
