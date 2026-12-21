import { describe, expect, it } from 'vitest'
import { tierOf, classify } from '../../src/lib/velocity/network'
import { hlsTuning, capIndex } from '../../src/lib/velocity/video'
import { pickScreens, mayPrefetch, screenOf, MAX_SCREENS } from '../../src/lib/velocity/prefetch'

const m = (mbps: number | null, rtt: number | null) => ({ mbps, rtt, mbpsN: mbps == null ? 0 : 5, rttN: rtt == null ? 0 : 5 })
const on = { online: true }

describe('five network tiers', () => {
  it('measured figures: each figure must meet the tier', () => {
    expect(tierOf(m(20, 120), on)).toBe('excellent')
    expect(tierOf(m(3, 700), on)).toBe('good')
    expect(tierOf(m(20, 1200), on)).toBe('moderate')       // fast download, slow round trips: held back by the worse figure
    expect(tierOf(m(0.4, 400), on)).toBe('poor')
    expect(tierOf(m(0.05, 400), on)).toBe('critical')
    expect(tierOf(m(null, 4000), on)).toBe('critical')
  })
  it('offline, browser hints before enough is measured, and unknown', () => {
    expect(tierOf(m(20, 100), { online: false })).toBe('offline')
    expect(tierOf({ mbps: 20, rtt: 100, mbpsN: 1, rttN: 1 }, { online: true, effectiveType: '3g' })).toBe('moderate')
    expect(tierOf(m(null, null), { online: true, effectiveType: 'slow-2g' })).toBe('critical')
    expect(tierOf(m(null, null), { online: true, effectiveType: '4g' })).toBe('good')    // Chrome caps at "4g": never "excellent" from a label
    expect(tierOf(m(null, null), on)).toBe('unknown')
  })
  it('agrees with the three-level class used elsewhere', () => {
    for (const f of [m(20, 120), m(3, 700), m(1, 1200), m(0.4, 400), m(0.05, 4000)]) {
      const c = classify(f, on).cls, t = tierOf(f, on)
      if (c === 'weak') expect(['poor', 'critical']).toContain(t)
      if (c === 'excellent') expect(t).toBe('excellent')
    }
  })
})

describe('adaptive video start', () => {
  it('weak links start at the lowest quality with a short buffer and a 360p cap', () => {
    for (const tier of ['poor', 'critical'] as const) {
      const t = hlsTuning({ tier, mbps: 0.3 }, false)
      expect(t.config.startLevel).toBe(0); expect(t.config.maxBufferLength).toBe(10); expect(t.maxHeight).toBe(360)
      expect(t.config.abrEwmaDefaultEstimate).toBe(240_000)
    }
  })
  it('moderate or data saver: start low, 480p cap', () => {
    expect(hlsTuning({ tier: 'moderate', mbps: null }, false)).toMatchObject({ config: { startLevel: 0 }, maxHeight: 480 })
    expect(hlsTuning({ tier: 'excellent', mbps: 30 }, true).maxHeight).toBe(480)
  })
  it('good connections: hls.js chooses, seeded with the measured bandwidth', () => {
    const t = hlsTuning({ tier: 'good', mbps: 4 }, false)
    expect(t.config.startLevel).toBe(-1); expect(t.maxHeight).toBeNull(); expect(t.config.abrEwmaDefaultEstimate).toBe(3_200_000)
    expect(hlsTuning({ tier: 'unknown', mbps: null }, false).config).not.toHaveProperty('abrEwmaDefaultEstimate')
  })
  it('cap index: the tallest level that fits, in any order; none fits → no cap', () => {
    expect(capIndex([{ height: 1080 }, { height: 360 }, { height: 720 }, { height: 480 }], 480)).toBe(3)
    expect(capIndex([{ height: 720 }], 360)).toBe(-1)
    expect(capIndex([{ height: 240 }], null)).toBe(-1)
  })
})

describe('predictive screen loading', () => {
  const all = ['reels', 'messages', 'notifications', 'profile', 'discover', 'friends', 'plans']
  it("prefers this member's most opened screens, then the defaults, never the current one, at most MAX_SCREENS", () => {
    const s = pickScreens({ plans: 9, friends: 4, reels: 1, bogus: 50 }, 'reels', all)
    expect(s[0]).toBe('plans'); expect(s[1]).toBe('friends')
    expect(s).not.toContain('reels'); expect(s).not.toContain('bogus')
    expect(s.length).toBe(MAX_SCREENS)
    expect(pickScreens({}, null, all)).toEqual(['reels', 'messages', 'notifications', 'profile'])
  })
  it('never on data saver, a constrained device, or a poor, critical or offline connection', () => {
    expect(mayPrefetch('good', { saver: false, lowEnd: false })).toBe(true)
    expect(mayPrefetch('unknown', { saver: false, lowEnd: false })).toBe(true)
    for (const t of ['poor', 'critical', 'offline']) expect(mayPrefetch(t, { saver: false, lowEnd: false })).toBe(false)
    expect(mayPrefetch('excellent', { saver: true, lowEnd: false })).toBe(false)
    expect(mayPrefetch('excellent', { saver: false, lowEnd: true })).toBe(false)
  })
  it('stores screen names only, never paths, ids or usernames', () => {
    expect(screenOf('/app/u/someone')).toBe('profile')
    expect(screenOf('/app/messages/3b1f-uuid')).toBe('messages')
    expect(screenOf('/app/post/abc')).toBeNull()
    expect(screenOf('/somewhere')).toBeNull()
  })
})

describe('hls memory ceiling (UES-360: other apps must not be pushed out of memory)', () => {
  it('caps buffered bytes per player, tighter on constrained devices', () => {
    const normal = hlsTuning({ tier: 'excellent', mbps: 30 }, false)
    const small = hlsTuning({ tier: 'excellent', mbps: 30 }, false, true)
    expect(normal.config.maxBufferSize).toBe(30 * 1024 * 1024)
    expect(small.config.maxBufferSize).toBe(12 * 1024 * 1024)
    expect(small.config.backBufferLength).toBeLessThan(normal.config.backBufferLength)
  })
  it('never lets the time limit grow past 30 s (hls.js default is 600 s)', () => {
    for (const tier of ['critical', 'poor', 'moderate', 'good', 'excellent', 'unknown'] as const)
      for (const lowEnd of [false, true]) expect(hlsTuning({ tier, mbps: null }, false, lowEnd).config.maxMaxBufferLength).toBe(30)
  })
})
