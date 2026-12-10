import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pollProblem, pollRow, reactionOf, timeLeft, REACTIONS , goalText, goalProblem, friendsText } from '../../src/lib/postExtras'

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
    // The allowed kinds come from the newest migration that sets reactions_kind_check (migration 83).
    const sql = readFileSync('supabase/migrations/20270109000083_reactions_in_context.sql', 'utf8')
    const allowed = [...(sql.match(/kind in\s*\(([^)]*)\)/i)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map(m => m[1])
    expect(allowed.length).toBeGreaterThan(11)
    expect(REACTIONS.map(r => r[0]).sort()).toEqual([...allowed].sort())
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

describe('migration 80: goals and friends activity', () => {
  it('a goal reads as progress, then as reached, never past its target', () => {
    expect(goalText({ metric: 'votes', target: 50, count: 12 })).toBe('12 of 50 votes')
    expect(goalText({ metric: 'ideas', target: 10, count: 14 })).toBe('10 of 10 people with ideas')
    expect(goalText({ metric: 'reactions', target: 100, count: 100, reached_at: '2027-01-01T00:00:00Z' })).toBe('Goal reached: 100 reactions')
  })
  it('a goal is checked like the server checks it', () => {
    const has = { ideas: false, poll: false, ripples: true }
    expect(goalProblem(null, has)).toBeNull()
    expect(goalProblem({ metric: 'reactions', target: 2 }, has)).toMatch(/3 to 100,000/)
    expect(goalProblem({ metric: 'reactions', target: 2.5 }, has)).toMatch(/whole number/)
    expect(goalProblem({ metric: 'votes', target: 10 }, has)).toMatch(/needs a poll/)
    expect(goalProblem({ metric: 'ideas', target: 10 }, has)).toMatch(/ask for ideas/)
    expect(goalProblem({ metric: 'ideas', target: 10 }, { ...has, ideas: true })).toBeNull()
  })
  it('friends activity names one or two friends, then counts the rest', () => {
    const p = (n: string, did: 'reacted' | 'idea' | 'rippled') => ({ id: n, username: n, display_name: n[0].toUpperCase() + n.slice(1), avatar_path: null, did })
    expect(friendsText({ people: [p('thandi', 'reacted')], total: 1 })).toBe('Thandi reacted')
    expect(friendsText({ people: [p('thandi', 'idea')], total: 1 })).toBe('Thandi added an idea')
    expect(friendsText({ people: [p('thandi', 'reacted'), p('sipho', 'reacted')], total: 2 })).toBe('Thandi and Sipho reacted')
    expect(friendsText({ people: [p('thandi', 'rippled'), p('sipho', 'reacted')], total: 2 })).toBe('Thandi and Sipho were here')
    expect(friendsText({ people: [p('thandi', 'reacted'), p('sipho', 'reacted'), p('lerato', 'idea')], total: 5 })).toBe('Thandi and 4 other friends were here')
    expect(friendsText({ people: [], total: 0 })).toBe('')
  })
})
