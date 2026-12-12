import { describe, expect, it, vi, beforeEach } from 'vitest'

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }))
import { classify, sortRoots, sortModes, digest, searchComments, invitable, loadDraft, saveDraft, pieces, mentionsIn, mentionAt, insertMention, moments, momentNow, clock, toSeconds, type ConvoComment } from '../../src/lib/conversation'

const c = (id: string, at: string, extra: Partial<ConvoComment> = {}): ConvoComment => ({ id, author: 'u' + id, parent_id: null, body: 'hello ' + id, created_at: at, ...extra })
const rx = (n: number) => Array.from({ length: n }, (_, i) => ({ user_id: 'r' + i }))

describe('classify', () => {
  it('the author’s choice wins over everything else', () => {
    expect(classify({ conversation_kind: 'live', event_id: 'e', body: 'ideas please' })).toMatchObject({ kind: 'live', source: 'creator' })
  })
  it('post details come before wording', () => {
    expect(classify({ event_id: 'e', body: 'any ideas?' })).toMatchObject({ kind: 'plans', source: 'details' })
    expect(classify({ community_id: 'c' })).toMatchObject({ kind: 'community', source: 'details' })
    expect(classify({ organization_id: 'o' })).toMatchObject({ kind: 'business', source: 'details' })
    expect(classify({ ask_ideas: true })).toMatchObject({ kind: 'ideas', source: 'details' })
    expect(classify({ opportunity_id: 'x' })).toMatchObject({ kind: 'ideas', source: 'details' })
  })
  it('wording is only a guess, and plain posts are General', () => {
    expect(classify({ body: 'Going live in 5 with the crew' })).toMatchObject({ kind: 'live', source: 'wording' })
    expect(classify({ body: 'Who’s coming? Saturday' })).toMatchObject({ kind: 'plans', source: 'wording' })   // curly apostrophe too
    expect(classify({ body: "who's coming this saturday" })).toMatchObject({ kind: 'plans', source: 'wording' })
    expect(classify({ body: 'Lovely day' })).toEqual({ kind: 'general', source: 'none', why: '' })
    expect(classify({ conversation_kind: 'nonsense' }).source).not.toBe('creator')
  })
})

describe('sortRoots', () => {
  const list = [c('a', '2026-01-01T10:00:00Z', { rx: rx(1) }), c('b', '2026-01-01T11:00:00Z', { rx: rx(5) }), c('c', '2026-01-01T12:00:00Z', { highlighted_at: '2026-01-02T00:00:00Z' }), c('d', '2026-01-01T13:00:00Z', { is_idea: true })]
  it('Newest is always offered', () => {
    for (const k of ['ideas', 'live', 'plans', 'community', 'business', 'general'] as const) expect(sortModes(k)).toContain('newest')
    expect(sortModes('live')[0]).toBe('newest')
  })
  it('orders by time both ways', () => {
    expect(sortRoots(list, 'newest', 'general').map(x => x.id)).toEqual(['d', 'c', 'b', 'a'])
    expect(sortRoots(list, 'oldest', 'general').map(x => x.id)).toEqual(['a', 'b', 'c', 'd'])
  })
  it('relevant: highlighted, then reactions, then time; ideas first on an ideas post', () => {
    expect(sortRoots(list, 'relevant', 'general').map(x => x.id)).toEqual(['c', 'b', 'a', 'd'])
    expect(sortRoots(list, 'relevant', 'ideas').map(x => x.id)).toEqual(['c', 'd', 'b', 'a'])
  })
  it('top counts reactions only, never replies', () => {
    expect(sortRoots(list, 'top', 'general')[0].id).toBe('b')
  })
  it('does not change its input', () => {
    const before = list.map(x => x.id)
    sortRoots(list, 'newest', 'general')
    expect(list.map(x => x.id)).toEqual(before)
  })
})

describe('digest', () => {
  it('counts only visible comments and needs at least two reactions to name one', () => {
    const d = digest([
      c('a', '2026-01-01T10:00:00Z', { author: 'x', rx: rx(1) }),
      c('b', '2026-01-01T10:01:00Z', { author: 'y', rx: rx(3), is_idea: true }),
      c('c', '2026-01-01T10:02:00Z', { author: 'owner', parent_id: 'a' }),
      c('h', '2026-01-01T10:03:00Z', { author: 'z', hidden_at: '2026-01-02T00:00:00Z', rx: rx(9) }),
    ], 'owner')
    expect(d).toMatchObject({ comments: 3, people: 3, authorReplies: 1, ideas: 1, mostReacted: { id: 'b', count: 3 } })
    expect(digest([c('a', '2026-01-01T10:00:00Z', { rx: rx(1) })], 'o').mostReacted).toBeNull()
  })
})

describe('searchComments', () => {
  it('matches words and names, newest first, and nothing for an empty search', () => {
    const list = [
      { ...c('a', '2026-01-01T10:00:00Z', { body: 'Great venue' }), profiles: { username: 'thabo', display_name: 'Thabo' } },
      { ...c('b', '2026-01-01T11:00:00Z', { body: 'the VENUE is far' }), profiles: { username: 'lee', display_name: null } },
    ]
    expect(searchComments(list, 'venue').map(x => x.id)).toEqual(['b', 'a'])
    expect(searchComments(list, 'thab').map(x => x.id)).toEqual(['a'])
    expect(searchComments(list, '  ')).toEqual([])
  })
})

describe('invitations', () => {
  it('only open states can be picked again', () => {
    expect(['available', 'expired', 'cancelled'].every(s => invitable(s as never))).toBe(true)
    expect(['pending', 'accepted', 'declined', 'participating', 'cannot_see', 'unavailable'].some(s => invitable(s as never))).toBe(false)
  })
})

describe('drafts', () => {
  beforeEach(() => {
    const m = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) })
  })
  it('are kept per account and post, and cleared when empty', () => {
    saveDraft('u1', 'p1', 'half a thought')
    expect(loadDraft('u1', 'p1')).toBe('half a thought')
    expect(loadDraft('u2', 'p1')).toBe('')
    saveDraft('u1', 'p1', '   ')
    expect(loadDraft('u1', 'p1')).toBe('')
    expect(loadDraft(null, 'p1')).toBe('')
  })
})

describe('comment words: mentions and moments', () => {
  it('finds mentions and times, not emails, ratios or longer numbers', () => {
    const p = pieces('Hey @sam_1 look at 0:42 and 1:02:03, mail a@bo.com, ratio 16:9 ok @x 12:345')
    expect(p.filter(x => x.t === 'mention').map(x => x.v)).toEqual(['@sam_1'])
    expect(p.filter(x => x.t === 'time').map(x => x.t === 'time' && x.s)).toEqual([42, 3723])
    expect(p.map(x => x.v).join('')).toBe('Hey @sam_1 look at 0:42 and 1:02:03, mail a@bo.com, ratio 16:9 ok @x 12:345')
  })
  it('a mention at the very start, repeated mentions once, at most 10', () => {
    expect(mentionsIn('@Ana hi @ana and @Bo')).toEqual(['ana', 'bo'])
    expect(mentionsIn(Array.from({ length: 14 }, (_, i) => `@user${i}`).join(' '))).toHaveLength(10)
  })
  it('the @word being typed, and putting a name in its place', () => {
    expect(mentionAt('hi @sa', 6)).toEqual({ start: 3, q: 'sa' })
    expect(mentionAt('mail a@b', 8)).toBeNull()
    expect(mentionAt('hi @', 4)).toEqual({ start: 3, q: '' })
    expect(insertMention('hi @sa there', { start: 3, q: 'sa' }, 'sam')).toEqual({ text: 'hi @sam there', caret: 8 })
  })
  it('clock and seconds', () => {
    expect(clock(65)).toBe('1:05'); expect(clock(3723)).toBe('1:02:03'); expect(toSeconds('1:05')).toBe(65); expect(toSeconds('1:75:00')).toBeNull()
  })
  it('moments group comments by time, within the video, once per comment, ignoring hidden ones', () => {
    const m = moments([{ id: 'a', body: '0:42 wow 0:42' }, { id: 'b', body: 'at 0:42!' }, { id: 'c', body: '9:00' }, { id: 'd', body: '0:10', hidden_at: 'x' }, { id: 'e', body: '0:05' }], 120)
    expect(m).toEqual([{ s: 5, ids: ['e'] }, { s: 42, ids: ['a', 'b'] }])
    expect(momentNow(m, 43)?.s).toBe(42); expect(momentNow(m, 47)).toBeNull()
  })
  it('the author’s answers come first in the default order', () => {
    const list = [c('1', '2026-01-01T00:00:00Z', { rx: rx(9) }), c('2', '2026-01-02T00:00:00Z', { answered_at: '2026-01-03T00:00:00Z' }), c('3', '2026-01-02T00:00:00Z', { highlighted_at: '2026-01-03T00:00:00Z' })]
    expect(sortRoots(list, 'relevant', 'general').map(x => x.id)).toEqual(['2', '3', '1'])
  })
})
