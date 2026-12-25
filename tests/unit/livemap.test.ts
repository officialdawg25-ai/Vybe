import { describe, expect, it } from 'vitest'
import { freshness, mapsLink, pointLabel } from '../../src/lib/livemap'

describe('how fresh a shared location is', () => {
  const now = Date.parse('2026-12-25T10:00:00Z')
  const at = (min: number) => new Date(now - min * 60_000).toISOString()
  it('a live location is live for two minutes, then marked as possibly out of date', () => {
    expect(freshness({ mode: 'live', captured_at: at(0.2) }, now)).toEqual({ live: true, stale: false, text: 'Live · updated just now' })
    expect(freshness({ mode: 'live', captured_at: at(2) }, now).live).toBe(true)
    expect(freshness({ mode: 'live', captured_at: at(9) }, now)).toEqual({ live: false, stale: true, text: 'Last updated 9 min ago · may have moved' })
    expect(freshness({ mode: 'live', captured_at: at(75) }, now).text).toBe('Last updated 1 h 15 min ago · may have moved')
  })
  it('a one-time location is never called live', () => {
    expect(freshness({ mode: 'once', captured_at: at(0.1) }, now)).toEqual({ live: false, stale: false, text: 'Shared once, just now' })
    expect(freshness({ mode: 'once', captured_at: at(30) }, now)).toMatchObject({ live: false, stale: true, text: 'Shared once, 30 min ago' })
  })
  it('opens Google Maps by link (no paid API) and names meeting points once', () => {
    expect(mapsLink(-33.9205, 18.4207)).toBe('https://www.google.com/maps/search/?api=1&query=-33.920500,18.420700')
    expect(pointLabel({ name: 'Main stage', kind: 'main_stage' })).toBe('Main stage')
    expect(pointLabel({ name: 'Gate 3', kind: 'entrance' })).toBe('Gate 3 · Entrance')
  })
})
