import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/supabase', () => ({ supabase: {}, configured: false, supabaseUrl: '', supabaseKey: '' }))
const { reasonLine, personName } = await import('../../src/lib/friends')
const { sentWhen, friendsSince } = await import('../../src/pages/Friends')

const NOW = Date.parse('2026-12-09T12:00:00Z'), day = 86400e3, at = (d: number) => new Date(NOW - d * day).toISOString()

describe('friends: what each person card says', () => {
  it('the reason is the strongest true one, and nothing when there is none', () => {
    expect(reasonLine({ mutual: 3, community: { name: 'Night Riders' }, shared: ['Music'] })).toBe('3 mutual friends')
    expect(reasonLine({ mutual: 1, community: null, shared: [] })).toBe('1 mutual friend')
    expect(reasonLine({ mutual: 0, community: { name: 'Night Riders' }, shared: ['Music'] })).toBe('Also in Night Riders')
    expect(reasonLine({ mutual: null, community: null, shared: ['Music', 'Art', 'Film'] })).toBe('Also into Music & Art')
    expect(reasonLine({ mutual: 0, community: null, shared: [] })).toBeNull()
    expect(reasonLine({ mutual: 0, community: null, shared: [], joined: new Date(Date.now() - 5 * 86400e3).toISOString() })).toBe('New to VYBE')
    expect(reasonLine({ mutual: 0, community: null, shared: [], joined: new Date(Date.now() - 90 * 86400e3).toISOString() })).toBeNull()
  })
  it('names fall back to the username', () => {
    expect(personName({ display_name: '', username: 'neo' })).toBe('neo')
    expect(personName({ display_name: 'Neo', username: 'neo' })).toBe('Neo')
  })
  it('when a request was sent, in plain words', () => {
    expect(sentWhen(at(0), NOW)).toBe('today')
    expect(sentWhen(at(1), NOW)).toBe('yesterday')
    expect(sentWhen(at(4), NOW)).toBe('4 days ago')
    expect(sentWhen(at(8), NOW)).toBe('1 week ago')
    expect(sentWhen(at(20), NOW)).toBe('2 weeks ago')
    expect(sentWhen(at(60), NOW)).toMatch(/^in Oct 2026$/)
  })
  it('how long you have been friends', () => {
    expect(friendsSince(null, NOW)).toBe('Friends')
    expect(friendsSince(at(2), NOW)).toBe('New friend')
    expect(friendsSince(at(40), NOW)).toMatch(/^Friends since Oct 2026$/)
  })
})
