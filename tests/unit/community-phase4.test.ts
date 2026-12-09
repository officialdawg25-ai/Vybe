import { describe, expect, it } from 'vitest'
import { auditText, byDay, isHttps, pollShare, type AuditRow, type CalendarItem } from '../../src/lib/communities'

describe('Communities Phase 4 helpers', () => {
  it('poll shares are whole percentages of voters, zero with no voters', () => {
    expect(pollShare({ counts: [2, 1, 0], voters: 3 })).toEqual([67, 33, 0])
    expect(pollShare({ counts: [0, 0], voters: 0 })).toEqual([0, 0])
    expect(pollShare({ counts: [3, 2], voters: 3 })).toEqual([100, 67])    // pick-any polls can pass 100 in total
  })

  it('calendar items group by local day, in time order', () => {
    const at = (d: number, h: number) => new Date(2027, 0, d, h).toISOString()
    const items: CalendarItem[] = [
      { kind: 'poll_closes', id: 'p', title: 'Snacks?', at: at(5, 18) },
      { kind: 'event', id: 'e', title: 'Darkroom night', at: at(5, 9) },
      { kind: 'challenge_end', id: 'c', title: 'Blue hour', at: at(3, 23) },
    ]
    const days = byDay(items)
    expect(days.map(([d]) => d)).toEqual(['2027-01-03', '2027-01-05'])
    expect(days[1][1].map(i => i.id)).toEqual(['e', 'p'])
    expect(byDay([])).toEqual([])
  })

  it('only full https links pass, as in the database', () => {
    expect(isHttps('https://example.com/guide')).toBe(true)
    expect(isHttps('  https://example.com ')).toBe(true)
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'https://', 'https:// space.com', 'example.com']) expect(isHttps(bad)).toBe(false)
  })

  it('activity log rows for the new actions read as sentences', () => {
    const row = (action: string, detail: Record<string, unknown>): AuditRow => ({ id: 1, action, detail, created_at: '', actor: null, subject: null })
    expect(auditText(row('challenge.created', { title: 'Blue hour' }))).toBe('set the challenge “Blue hour”')
    expect(auditText(row('poll.closed', { question: 'Snacks?' }))).toBe('closed the poll “Snacks?”')
    expect(auditText(row('resource.added', { title: 'Guide' }))).toBe('added “Guide” to resources')
    expect(auditText(row('showcase.added', {}))).toBe('added a post to the showcase')
  })
})
