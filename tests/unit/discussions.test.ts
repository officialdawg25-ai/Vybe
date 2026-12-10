import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }))
import { discussionWhy } from '../../src/lib/discussions'

describe('discussionWhy', () => {
  it('names friends first, from the real count', () => {
    expect(discussionWhy({ people: 5, comments: 9, friends_in: 1 })).toBe('A friend is in this conversation')
    expect(discussionWhy({ people: 5, comments: 9, friends_in: 3 })).toBe('3 friends are in this conversation')
  })
  it('otherwise gives people and comments', () => {
    expect(discussionWhy({ people: 2, comments: 1, friends_in: 0 })).toBe('2 people talking · 1 comment this week')
    expect(discussionWhy({ people: 4, comments: 9, friends_in: 0 })).toBe('4 people talking · 9 comments this week')
  })
  it('shows no numbers when the author hid counts', () => {
    expect(discussionWhy({ people: null, comments: null, friends_in: 0 })).toBe('Active this week')
  })
})
