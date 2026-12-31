import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/lib/supabase', () => ({ supabase: {}, supabaseUrl: '', supabaseKey: '', configured: false, brandFileUrl: (p: string) => p }))
import { eventOver, onNow, reallyLive } from '../../src/lib/discover'
import { withPlanEnds, type PromoSlide } from '../../src/lib/promos'

const NOW = Date.parse('2026-12-31T10:00:00Z'), ID = '11111111-2222-4333-8444-555555555555'
const slide = (o = {}) => ({ id: 's', cta_url: `/app/plans/${ID}`, ends_at: null, ...o }) as unknown as PromoSlide
const plan = (o = {}) => ({ id: ID, status: 'active', starts_at: '2026-12-28T18:00:00Z', ends_at: null as string | null, ...o })
describe('a finished event leaves Discover', () => {
  it('28 December is over on the 31st, with or without an end time', () => {
    expect(eventOver(plan(), NOW)).toBe(true)
    expect(eventOver(plan({ ends_at: '2026-12-28T23:00:00Z' }), NOW)).toBe(true)
    expect(eventOver(plan({ starts_at: '2026-12-31T08:00:00Z' }), NOW)).toBe(false)
  })
  it('one still running because of its end date says until when', () => {
    const e = { ...plan({ ends_at: '2027-01-28T18:00:00Z' }), timezone: 'UTC' }
    expect(eventOver(e, NOW)).toBe(false)
    expect(onNow(e, NOW)).toMatch(/^On now, until .*28/)
    expect(onNow({ ...e, starts_at: '2027-01-02T00:00:00Z' }, NOW)).toBeNull()
  })
  it('its banner goes with it, whatever end the campaign has; others stay', () => {
    expect(withPlanEnds([slide({ ends_at: '2027-06-01T00:00:00Z' })], [plan()], NOW)).toEqual([])
    expect(withPlanEnds([slide()], [plan({ starts_at: '2027-01-02T18:00:00Z', status: 'cancelled' })], NOW)).toEqual([])
    expect(withPlanEnds([slide()], [plan({ starts_at: '2027-01-02T18:00:00Z' })], NOW)[0].ends_at).toBe('2027-01-02T22:00:00.000Z')
    expect(withPlanEnds([slide({ ends_at: '2027-01-01T00:00:00Z' })], [plan({ starts_at: '2027-01-02T18:00:00Z' })], NOW)[0].ends_at).toBe('2027-01-01T00:00:00.000Z')
    expect(withPlanEnds([slide({ cta_url: '/app/shop' }), slide()], [], NOW)).toHaveLength(2)
  })
  it('a broadcast nobody closed is not shown as live', () => {
    const s = (started_at: string) => ({ status: 'live' as const, started_at, event: { starts_at: '2026-12-28T18:00:00Z' } })
    expect(reallyLive(s('2026-12-28T18:00:00Z'), NOW)).toBe(false)
    expect(reallyLive(s('2026-12-31T08:00:00Z'), NOW)).toBe(true)
  })
})
