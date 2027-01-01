import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/lib/supabase', () => ({ supabase: {}, supabaseUrl: '', supabaseKey: '', configured: false }))
import { isBlank } from '../../src/lib/blankVideo'
import { videoFate } from '../../src/lib/offlineMode'
import { parseSigned, toDrop } from '../../src/lib/segmentCache'

const jwt = (sub: string, exp: number) => `h${exp}.${btoa(JSON.stringify({ sub, exp })).replace(/=+$/, '')}.sig${exp}`
describe('sound but no picture', () => {
  const ok = { width: 1080, painted: true, decoded: 40, canPaint: true }
  it('a video that draws is left alone', () => {
    expect(isBlank(ok)).toBe(false)
    expect(isBlank({ ...ok, painted: false })).toBe(false)                          // decoded, just not composited (covered)
    expect(isBlank({ width: 720, painted: false, decoded: null, canPaint: false })).toBe(false)     // the browser doesn't say
  })
  it('no picture track, or no frame decoded, is caught', () => {
    expect(isBlank({ width: 0, painted: false, decoded: 0, canPaint: true })).toBe(true)
    expect(isBlank({ ...ok, painted: false, decoded: 0 })).toBe(true)
    expect(isBlank({ ...ok, painted: false, decoded: null })).toBe(true)
  })
})
describe('watched video kept on the phone', () => {
  it('is filed under the video, not the hourly signature, and the signature is not in the key', () => {
    const a = parseSigned(`https://customer-x.cloudflarestream.com/${jwt('vid1', 1)}/video/480/seg_1.mp4?p=1`)!
    const b = parseSigned(`https://customer-x.cloudflarestream.com/${jwt('vid1', 2)}/video/480/seg_1.mp4?p=1`)!
    expect(a.key).toBe(b.key); expect(a.id).toBe('vid1'); expect(a.key).not.toContain(a.token)
    expect(parseSigned(`https://customer-x.cloudflarestream.com/${jwt('vid2', 1)}/video/480/seg_1.mp4?p=1`)!.key).not.toBe(a.key)
  })
  it('anything that is not a signed Stream address is not kept', () => {
    for (const u of ['https://x.test/a/video.m3u8', 'https://x.test/TOKEN.abc.def/manifest/video.m3u8', 'blob:abc']) expect(parseSigned(u)).toBeNull()
  })
  it('drops the longest unwatched first, only as many as needed, never the one playing', () => {
    const ix = { old: { bytes: 40, at: 1 }, mid: { bytes: 40, at: 2 }, now: { bytes: 20, at: 3 } }
    expect(toDrop(ix, 0, 100, 'now')).toEqual([])
    expect(toDrop(ix, 10, 100, 'now')).toEqual(['old'])
    expect(toDrop(ix, 60, 100, 'now')).toEqual(['old', 'mid'])
    expect(toDrop(ix, 10, 100, 'old')).toEqual(['mid'])
  })
})
describe('watched video after signing out', () => {
  const day = 864e5, left = { uid: 'ann', at: 100 * day }
  it('waits for the same person, and for nobody else', () => {
    expect(videoFate(null, 'ann', left.at)).toBe('none'); expect(videoFate(left, null, left.at + day)).toBe('wait')
    expect(videoFate(left, 'ann', left.at + 29 * day)).toBe('claim'); expect(videoFate(left, 'bob', left.at + 1)).toBe('delete')
  })
  it('does not wait longer than 30 days, signed in or not', () => { expect(videoFate(left, null, left.at + 31 * day)).toBe('delete'); expect(videoFate(left, 'ann', left.at + 31 * day)).toBe('delete') })
})
