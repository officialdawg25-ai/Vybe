import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }))
const { STATES, MODES, VISIBILITY, ROLE_LABEL, canContribute, contributorLine, playlist, priceText, thumbPath } = await import('../../src/lib/recaps')

const sql = readFileSync(new URL('../../supabase/migrations/20261217000059_recaps.sql', import.meta.url), 'utf8')
const listIn = (re: RegExp) => [...(sql.match(re)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map(m => m[1])
const p = (n: string) => ({ id: n, username: n.toLowerCase(), display_name: n, avatar_path: null })

describe('recaps: the app and the database agree', () => {
  it('states, modes, visibility and roles are exactly the database ones, in lifecycle order', () => {
    expect(STATES.map(s => s.id)).toEqual(listIn(/state text not null default 'upcoming' check \(state in \(([^)]*)\)/))
    expect(MODES.map(m => m.id).sort()).toEqual(listIn(/mode text not null default 'async' check \(mode in \(([^)]*)\)/).sort())
    expect(VISIBILITY.map(v => v.id).sort()).toEqual(listIn(/visibility text not null default 'participants' check \(visibility in \(([^)]*)\)/).sort())
    expect(Object.keys(ROLE_LABEL).sort()).toEqual(listIn(/role text not null default 'contributor' check \(role in \(([^)]*)\)/).sort())
  })
  it('only the free Studio tier is seeded on sale, and prices come from data', () => {
    const seeded = [...sql.matchAll(/\('(studio_[a-z]+)', '[^']+', '[^']*', 'studio', (null|\d+), (true|false)/g)].map(m => [m[1], m[2], m[3]])
    expect(seeded).toEqual([['studio_participant', '0', 'true'], ['studio_starter', '4900', 'false'], ['studio_plus', '9900', 'false'], ['studio_pro', '19900', 'false'], ['studio_organiser', 'null', 'false']])
  })
})

describe('recaps: helpers', () => {
  it('contributor line shows up to three names, then how many more', () => {
    expect(contributorLine([p('Alex'), p('Sam'), p('Jordan')], 100)).toBe('Alex · Sam · Jordan · +97')
    expect(contributorLine([p('Alex')], 1)).toBe('Alex')
    expect(contributorLine([p('Alex'), p('Sam')], 2)).toBe('Alex · Sam')
    expect(contributorLine([], 0)).toBe('')
  })
  it('who can add, and when', () => {
    expect(canContribute('happening', 'contributor')).toBe(true)
    expect(canContribute('collecting', 'contributor')).toBe(true)
    expect(canContribute('upcoming', 'creator')).toBe(false)
    expect(canContribute('production', 'contributor')).toBe(false)
    expect(canContribute('production', 'producer')).toBe(true)
    expect(canContribute('collecting', 'viewer')).toBe(false)
    expect(canContribute('published', 'creator')).toBe(false)
    expect(canContribute('happening', null)).toBe(false)
  })
  it('thumbnails: Stream videos use their poster, pictures themselves', () => {
    const uid = '11111111-1111-1111-1111-111111111111'
    expect(thumbPath({ kind: 'video', media_path: `${uid}/stream-${'a'.repeat(32)}` })).toBe(`${uid}/stream-${'a'.repeat(32)}.jpg`)
    expect(thumbPath({ kind: 'image', media_path: `${uid}/r2-x.jpg` })).toBe(`${uid}/r2-x.jpg`)
    expect(thumbPath({ kind: 'video', media_path: `${uid}/old.mp4` })).toBe(`${uid}/old.mp4`)
  })
  it('the player marks where each chapter starts', () => {
    const it0 = (id: string, ch: string | null) => ({ asset_id: id, media_path: 'x', kind: 'image' as const, chapter_id: ch, caption: '', captured_at: '', contributor: p('A') })
    const list = playlist({ recap_id: 'r', version: 1, created_at: '', cover_path: null, versions: [1],
      chapters: [{ id: 'c1', title: 'Arrivals', position: 0 }, { id: 'c2', title: 'Dance floor', position: 1 }],
      items: [it0('1', 'c1'), it0('2', 'c1'), it0('3', 'c2'), it0('4', null)] })
    expect(list.map(l => [l.chapter, l.firstOfChapter])).toEqual([['Arrivals', true], ['Arrivals', false], ['Dance floor', true], [null, false]])
  })
  it('prices read as prepaid 30-day periods', () => {
    expect(priceText(0)).toBe('Included')
    expect(priceText(4900)).toBe('R49 / 30 days')
    expect(priceText(3999)).toBe('R39.99 / 30 days')
    expect(priceText(null)).toBe('Priced with you')
  })
})

describe('recaps: live source and Reels (migration 60)', async () => {
  const { reelable, VIA_LABEL } = await import('../../src/lib/recaps')
  const m60 = readFileSync(new URL('../../supabase/migrations/20261218000060_recaps_live_reels.sql', import.meta.url), 'utf8')
  const uid = '0d0e0f00-1111-4222-8333-444455556666'
  it('only your own Stream videos can become reels, matching the database rule', () => {
    expect(reelable({ mine: true, kind: 'video', media_path: `${uid}/stream-0123456789abcdef0123456789abcdef` })).toBe(true)
    expect(reelable({ mine: false, kind: 'video', media_path: `${uid}/stream-0123456789abcdef0123456789abcdef` })).toBe(false)
    expect(reelable({ mine: true, kind: 'image', media_path: `${uid}/a.jpg` })).toBe(false)
    expect(reelable({ mine: true, kind: 'video', media_path: `${uid}/clip.webm` })).toBe(false)
    expect(m60).toContain(`'^[0-9a-f-]{36}/stream-[0-9a-f]{32}$'`)
  })
  it('every way of joining has a label, including the live', () => {
    const via = [...(m60.match(/check \(via in \(([^)]*)\)\)/)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map(m => m[1])
    expect(via).toContain('live')
    expect(via.filter(v => !VIA_LABEL[v])).toEqual([])
  })
})
