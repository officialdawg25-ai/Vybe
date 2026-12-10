import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }))
import { hitTarget, linkPath, minToTime, pulsePath, pulseText, stateLabel, timeToMin } from '../../src/lib/network'

describe('network helpers', () => {
  it('search hits open the real flow for each kind', () => {
    expect(hitTarget({ kind: 'service', id: 's1', title: 'Mix', subtitle: null, image_path: null, url_key: 'amy', action: 'book', score: 1 })).toEqual({ to: '/app/book/amy?service=s1', label: 'Request to book' })
    expect(hitTarget({ kind: 'opportunity', id: 'o1', title: 'Gig', subtitle: null, image_path: null, url_key: null, action: 'apply', score: 1 }).to).toBe('/app/discover/opportunities/o1')
    expect(linkPath({ kind: 'conversation', id: 'c' })).toBeNull()
  })
  it('times round-trip between minutes and HH:MM', () => {
    expect(minToTime(540)).toBe('09:00'); expect(minToTime(1020)).toBe('17:00'); expect(timeToMin('13:45')).toBe(825)
  })
  it('pulse rows say what happened and go to the real page', () => {
    expect(pulseText({ kind: 'applications', id: 'o', title: 'Gig', at: '', count: 2 })).toBe('2 new applications for Gig')
    expect(pulseText({ kind: 'booking_pay', id: 'b', title: 'Portrait', who: 'Amy', at: '' })).toBe('Amy accepted Portrait. Pay to confirm it.')
    expect(pulseText({ kind: 'application', id: 'o', title: 'Gig', at: '', status: 'declined' })).toBe('Your application for Gig: not taken forward')
    expect(pulsePath({ kind: 'booking_request', id: 'b1', title: '', at: '' })).toBe('/app/bookings/b1')
    expect(stateLabel('awaiting_payment')).toBe('Accepted, waiting for payment')
  })
})
