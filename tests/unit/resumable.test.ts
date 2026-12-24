import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/supabase', () => ({ supabase: {}, supabaseUrl: 'https://x.supabase.co', supabaseKey: 'k' }))
import { uploadInParts, uploadVideoResumable } from '../../src/lib/resumable'
import * as kit from '../../src/lib/upload'
import type { Req, Reply } from '../../src/lib/upload'
const { UploadError } = kit

const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
beforeEach(() => store.clear())
const reply = (status: number, headers: Record<string, string> = {}): Reply => ({ status, header: n => headers[n] ?? null, text: '' })
const MB = 1024 * 1024
const file = (mb: number, name = 'a.zip') => new File([new Uint8Array(mb * MB)], name, { type: 'application/zip', lastModified: 1 })
const pause = async () => {}

/** A tiny R2: remembers which parts arrived, as the real one does. */
function r2(dropAt: number[] = []) {
  const got = new Set<number>(), sent: number[] = []
  let puts = 0
  const call = vi.fn(async (_f: string, b: any) => {
    if (b.action === 'multipart-start') return { path: 'u/r2-x.zip', uploadId: 'upload-1', partSize: 8 * MB }
    if (b.action === 'multipart-parts') return { done: [...got], urls: Object.fromEntries([1, 2, 3].filter(n => !got.has(n)).map(n => [n, `https://r2/${n}`])) }
    return { path: b.path }
  })
  const send = async (r: Req): Promise<Reply> => {
    if (dropAt.includes(++puts)) throw new UploadError('network', 'The connection dropped.')
    const n = Number(r.url.split('/').pop()); got.add(n); sent.push(n); return reply(200)
  }
  return { call: call as never, send, sent, calls: call }
}

describe('uploads in parts', () => {
  it('after a dropped connection only the missing parts are sent', async () => {
    const s = r2([2])
    expect(await uploadInParts(file(20), 'application/zip', 'file', 'x.zip', kit, {}, { call: s.call, send: s.send, pause })).toBe('u/r2-x.zip')
    expect(s.sent).toEqual([1, 2, 3])
    expect(s.calls.mock.calls.filter(c => c[1].action === 'multipart-start')).toHaveLength(1)
    expect(s.calls.mock.calls.at(-1)![1].action).toBe('confirm')
    expect(store.size).toBe(0)
  })
  it('choosing the same file again carries on where it stopped', async () => {
    const s = r2([2, 3, 4, 5, 6, 7, 8, 9])
    await expect(uploadInParts(file(20), 'application/zip', 'file', 'x.zip', kit, {}, { call: s.call, send: s.send, pause })).rejects.toThrow(/dropped|dropping/)
    expect(store.size).toBe(1)
    await uploadInParts(file(20), 'application/zip', 'file', 'x.zip', kit, {}, { call: s.call, send: s.send, pause })
    expect(s.sent).toEqual([1, 2, 3])
    expect(s.calls.mock.calls.filter(c => c[1].action === 'multipart-start')).toHaveLength(1)
  })
  it('falls back to one piece when no part ever gets through', async () => {
    const s = r2([1, 2, 3])
    expect(await uploadInParts(file(20), 'application/zip', 'file', 'x.zip', kit, {}, { call: s.call, send: s.send, pause })).toBeNull()
    expect(store.size).toBe(0)
  })
  it('an older server without multipart sends it in one piece', async () => {
    const call = (async () => { throw new Error('Unknown action') }) as never
    expect(await uploadInParts(file(11), 'application/zip', 'file', 'x.zip', kit, {}, { call, pause })).toBeNull()
  })
})

describe('resumable video', () => {
  const call = (tus: boolean) => (async (_f: string, b: any) => (b.action === 'upload-url' ? { uploadURL: 'https://upload.videodelivery.net/tus/1', path: 'u/stream-1', tus } : { path: b.path })) as never
  it('asks Stream where it got to and sends only the rest', async () => {
    let have = 0, dropped = false
    const offsets: number[] = []
    const send = async (r: Req): Promise<Reply> => {
      if (r.method === 'HEAD') return reply(200, { 'upload-offset': String(have) })
      offsets.push(Number(r.headers['upload-offset']))
      if (have === 5 * MB && !dropped) { dropped = true; throw new UploadError('network', 'The connection dropped.') }
      have += r.body!.size; return reply(204, { 'upload-offset': String(have) })
    }
    expect(await uploadVideoResumable(file(21, 'v.mp4'), 30, kit, {}, { call: call(true), send, pause })).toBe('u/stream-1')
    expect(offsets.map(o => o / MB)).toEqual([0, 5, 5, 10, 15, 20])
  })
  it('falls back to the ordinary upload when tus is not offered or is refused', async () => {
    expect(await uploadVideoResumable(file(21, 'v.mp4'), 30, kit, {}, { call: call(false), pause })).toBeNull()
    const send = async (): Promise<Reply> => reply(403)
    expect(await uploadVideoResumable(file(21, 'w.mp4'), 30, kit, {}, { call: call(true), send, pause })).toBeNull()
  })
})
