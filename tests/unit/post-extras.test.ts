import { describe, expect, it } from 'vitest'
import { pollProblem, pollRow, reactionOf, timeLeft, REACTIONS } from '../../src/lib/postExtras'

const base = { kind: 'poll' as const, question: 'Which one?', options: ['A', 'B'], closes_at: '' }
describe('post extras (migration 78)', () => {
  it('checks a poll the way the server does', () => {
    expect(pollProblem(null)).toBeNull()
    expect(pollProblem(base)).toBeNull()
    expect(pollProblem({ ...base, question: 'Q' })).toMatch(/question/)
    expect(pollProblem({ ...base, options: ['A', '  '] })).toMatch(/two answers/)
    expect(pollProblem({ ...base, options: ['A', 'a'] })).toMatch(/same/)
    expect(pollProblem({ ...base, options: ['A', 'x'.repeat(81)] })).toMatch(/80/)
  })
  it('drops blank answers and trims what is saved', () => {
    expect(pollRow({ ...base, question: ' Which? ', options: [' A ', '', 'B'], closes_at: 'z' })).toEqual({ kind: 'poll', question: 'Which?', options: ['A', 'B'], closes_at: 'z' })
  })
  it('names every reaction the database allows, and only those', () => {
    expect(REACTIONS.map(r => r[0])).toEqual(['like', 'love', 'laugh', 'wow', 'inspired', 'relatable', 'respect', 'curious', 'support', 'mind_blown', 'made_my_day'])
    expect(reactionOf('angry')).toBeNull()
  })
  it('says how long a poll has left', () => {
    const now = Date.parse('2026-12-09T10:00:00Z')
    expect(timeLeft('2026-12-09T09:00:00Z', now)).toBe('Closed')
    expect(timeLeft('2026-12-09T10:30:00Z', now)).toBe('30 min left')
    expect(timeLeft('2026-12-10T10:00:00Z', now)).toBe('24 h left')
    expect(timeLeft('2026-12-16T10:00:00Z', now)).toBe('7 days left')
  })
})
