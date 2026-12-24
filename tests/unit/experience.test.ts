import { describe, expect, it } from 'vitest'
import { modeOf, shows, withMode } from '../../src/lib/experience'

const none = { creator: false, organisation: false, booking: false }

describe('account experience', () => {
  it('offers a consumer no creator, professional or organisation tools', () => {
    for (const mode of [null, 'social'] as const) expect(shows(mode, none)).toEqual({ hq: false, industry: false, bookings: false, org: false })
  })
  it('adds what a chosen experience needs', () => {
    expect(shows('share', none)).toMatchObject({ hq: true, industry: true, bookings: false, org: false })
    expect(shows('pro', none)).toMatchObject({ hq: true, bookings: true, org: false })
    expect(shows('org', none)).toMatchObject({ hq: false, org: true, industry: true })
  })
  it('never takes away what someone already has, whatever they chose', () => {
    expect(shows('social', { creator: true, organisation: true, booking: true })).toEqual({ hq: true, industry: true, bookings: true, org: true })
    expect(shows(null, { ...none, booking: true }).bookings).toBe(true)
  })
  it('keeps one choice beside the other onboarding answers, within the limit of eight', () => {
    const a = withMode(['meet_people', 'mode:share'], 'pro')
    expect(a).toEqual(['meet_people', 'mode:pro'])
    expect(modeOf(a)).toBe('pro')
    expect(withMode(Array.from({ length: 8 }, (_, i) => `x${i}`), 'org')).toHaveLength(8)
    expect(modeOf(undefined)).toBeNull()
  })
})
