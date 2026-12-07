import { describe, expect, it } from 'vitest'
import { PULL_TRIGGER, RESUME_REFRESH_MS, resist } from '../../src/lib/pullRefresh'

describe('pull to refresh', () => {
  it('follows half the finger and caps the stretch', () => {
    expect(resist(-20)).toBe(0); expect(resist(0)).toBe(0)
    expect(resist(100)).toBe(50); expect(resist(1000)).toBe(110)
  })
  it('needs a deliberate pull (about 130 px of finger travel) to trigger', () => {
    expect(resist(120) >= PULL_TRIGGER).toBe(false)
    expect(resist(130) >= PULL_TRIGGER).toBe(true)
  })
  it('re-checks after five minutes in the background, not on every app switch', () => expect(RESUME_REFRESH_MS).toBe(300_000))
})
