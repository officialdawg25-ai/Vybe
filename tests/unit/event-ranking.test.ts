import { describe, expect, it } from 'vitest'
import { homeMix, whyText, type RankedEvent } from '../../src/lib/eventRanking'

const ev = (id: string): RankedEvent => ({ id, title: id, starts_at: '2027-01-01T18:00:00Z', timezone: 'UTC', city: null, venue: null, cover_path: null, going: 0, price_from_cents: null,
  hot: false, popular: 0, trending: 0, momentum: 0, friends: 0, follows: false, recommended: 0, why: [] })

describe('event ranking (migration 74)', () => {
  it('says why in plain words', () => {
    expect(whyText({ code: 'friends_going', n: 1 })).toBe('1 friend going')
    expect(whyText({ code: 'friends_going', n: 3 })).toBe('3 friends going')
    expect(whyText({ code: 'trending', n: 12 })).toBe('12 people joined this week')
    expect(whyText({ code: 'follows_host' })).toBe('From someone you follow')
    expect(whyText({ code: 'near', km: 1 })).toBe('Right near you')
    expect(whyText({ code: 'near', km: 7 })).toBe('7 km from you')
    expect(whyText(undefined)).toBeNull()
  })
  it('Home mixes friends first, then trending, then momentum, each event once, never padded', () => {
    const mix = homeMix({ friends: [ev('a')], trending: [ev('b'), ev('a')], momentum: [ev('c'), ev('b')], popular: [ev('z')], recommended: [ev('y')] })
    expect(mix.map(e => e.id)).toEqual(['a', 'b', 'c'])
    expect(homeMix({ friends: [], trending: [], momentum: [], popular: [ev('z')], recommended: [ev('y')] })).toEqual([])
    expect(homeMix({ friends: [ev('1'), ev('2'), ev('3')], trending: [ev('4')], momentum: [], popular: [], recommended: [] }, 2).map(e => e.id)).toEqual(['1', '2'])
  })
})
