import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HOME_RAILS_VERSION, expose, readMark, rec, takeExposures } from '../../src/lib/exposures'
import { RAIL_WEIGHTS } from '../../src/components/FeedSuggestions'

const el = (attrs: Record<string, string>) => ({ getAttribute: (k: string) => attrs[k] ?? null }) as unknown as Element
const ID = '6f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f'

describe('recommendation exposures (migration 96)', () => {
  it('marks a card and reads it back, keeping only valid reason codes', () => {
    const a = rec('event', ID, 3, 'event_ranking', ['friends_going', null, 'Bad Code!', 'near'])
    expect(a).toEqual({ 'data-rec': `event:${ID}`, 'data-rec-pos': '3', 'data-rec-rk': 'event_ranking', 'data-rec-why': 'friends_going,near' })
    expect(readMark(el(a), 'req', 'discover', 'trend_all')).toEqual({ r: 'req', s: 'discover', sl: 'trend_all', p: 3, k: 'event', i: ID, rk: 'event_ranking', why: ['friends_going', 'near'] })
    const rail = rec('rail', 'people', 0, 'home_rails', [], HOME_RAILS_VERSION)
    expect(readMark(el(rail), 'req', 'home', 'people')).toEqual({ r: 'req', s: 'home', sl: 'people', p: 0, k: 'rail', i: 'people', rk: 'home_rails', v: 1 })
  })
  it('refuses incomplete or malformed marks', () => {
    expect(readMark(el({}), 'r', 'home', 'people')).toBeNull()
    expect(readMark(el({ 'data-rec': 'post:Has Spaces', 'data-rec-pos': '0', 'data-rec-rk': 'recency' }), 'r', 'home', 'reels')).toBeNull()
    expect(readMark(el({ 'data-rec': `post:${ID}`, 'data-rec-pos': '500', 'data-rec-rk': 'recency' }), 'r', 'home', 'reels')).toBeNull()
    expect(readMark(el({ 'data-rec': `post:${ID}`, 'data-rec-pos': '1', 'data-rec-rk': 'recency' }), 'r', 'home', 'Bad Slot')).toBeNull()
  })
  it('queues each card once per request and sends at most 100 at a time', () => {
    takeExposures()
    const e = { r: 'q1', s: 'home' as const, sl: 'reels', p: 0, k: 'post' as const, i: ID, rk: 'recency' as const }
    expose(e); expose({ ...e, p: 4 }); expose({ ...e, r: 'q2' })
    expect(takeExposures().map(x => x.r)).toEqual(['q1', 'q2'])
    for (let n = 0; n < 150; n++) expose({ ...e, r: `big${n}` })
    expect(takeExposures()).toHaveLength(100)
    expect(takeExposures()).toHaveLength(50)
  })
  it('the Home rail weights match the version recorded in the database (change both, with a new version)', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20270122000096_rec_exposures.sql', import.meta.url), 'utf8')
    const m = sql.match(/\('home_rails', (\d+), '(\{.*?\})'::jsonb/)
    expect(m).not.toBeNull()
    expect(Number(m![1])).toBe(HOME_RAILS_VERSION)
    expect(JSON.parse(m![2]).weights).toEqual(RAIL_WEIGHTS)
  })
})
