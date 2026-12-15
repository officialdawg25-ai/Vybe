import { describe, expect, it } from 'vitest'
import { countdown, launchSteps, nextStep, salesByDay } from '../../src/lib/eventConsole'

const facts = { status: 'active', cover: true, description: true, ticketTypes: 2, paidTypes: 1, salesReview: 'approved', externalTickets: false, lineup: 1 }
describe('organiser console', () => {
  it('everything done: no next step', () => { expect(nextStep(launchSteps(facts))).toBeNull() })
  it('tickets come first, then the paid review', () => {
    expect(nextStep(launchSteps({ ...facts, ticketTypes: 0, paidTypes: 0, cover: false }))?.id).toBe('tickets')
    expect(nextStep(launchSteps({ ...facts, salesReview: 'pending', cover: false }))?.id).toBe('review')
  })
  it('no paid tickets: no review step; external tickets count as tickets', () => {
    const s = launchSteps({ ...facts, paidTypes: 0, ticketTypes: 0, externalTickets: true })
    expect(s.some(x => x.id === 'review')).toBe(false)
    expect(s.find(x => x.id === 'tickets')?.done).toBe(true)
  })
  it('the optional line-up is suggested only once the rest is done', () => {
    expect(nextStep(launchSteps({ ...facts, lineup: 0, description: false }))?.id).toBe('story')
    expect(nextStep(launchSteps({ ...facts, lineup: 0 }))?.id).toBe('lineup')
  })
  it('draft: publish is a step', () => { expect(nextStep(launchSteps({ ...facts, status: 'draft' }))?.id).toBe('publish') })
  it('countdown', () => {
    const now = Date.parse('2026-12-15T10:00:00')
    expect(countdown('2026-12-24T18:00:00', null, now)).toBe('9 days to go')
    expect(countdown('2026-12-16T18:00:00', null, now)).toBe('Tomorrow')
    expect(countdown('2026-12-15T18:00:00', null, now)).toBe('Today')
    expect(countdown('2026-12-15T09:00:00', null, now)).toBe('Happening now')
    expect(countdown('2026-12-14T09:00:00', '2026-12-14T12:00:00', now)).toBe('Ended')
  })
  it('sales by day sums paid orders into the right day', () => {
    const now = Date.parse('2026-12-15T10:00:00')
    const d = salesByDay([{ subtotal_cents: 100, created_at: '2026-12-15T08:00:00' }, { subtotal_cents: '50', created_at: '2026-12-15T09:00:00' }, { subtotal_cents: 70, created_at: '2026-12-13T09:00:00' }, { subtotal_cents: 9, created_at: '2026-11-01T09:00:00' }], 14, now)
    expect(d).toHaveLength(14); expect(d[13]).toBe(150); expect(d[11]).toBe(70); expect(d.reduce((a, b) => a + b)).toBe(220)
  })
})
