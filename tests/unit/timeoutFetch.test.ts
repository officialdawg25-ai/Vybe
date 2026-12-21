import { describe, expect, it } from 'vitest'
import { deadlineFor, withDeadline, REST_TIMEOUT_MS, FUNCTION_TIMEOUT_MS } from '../../src/lib/timeoutFetch'

const base = 'https://p.supabase.co'
describe('deadlineFor', () => {
  it('gives database and function calls a deadline', () => {
    expect(deadlineFor(`${base}/rest/v1/posts?select=*`)).toBe(REST_TIMEOUT_MS)
    expect(deadlineFor(`${base}/functions/v1/pay-start`)).toBe(FUNCTION_TIMEOUT_MS)
  })
  it('leaves uploads, auth, long and money-moving functions alone', () => {
    expect(deadlineFor(`${base}/storage/v1/object/media/a.jpg`)).toBeNull()
    expect(deadlineFor(`${base}/auth/v1/token?grant_type=refresh_token`)).toBeNull()
    expect(deadlineFor(`${base}/functions/v1/media-process`)).toBeNull()
    expect(deadlineFor(`${base}/functions/v1/refund-process`)).toBeNull()
  })
})
describe('withDeadline', () => {
  it('aborts a request that never answers', async () => {
    const asked: number[] = []
    const hang: typeof fetch = (_i, init) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal!.reason)))
    const p = withDeadline(hang, ms => { asked.push(ms); return AbortSignal.timeout(5) })(`${base}/rest/v1/posts`)
    expect(await p.then(() => 'resolved', e => (e as Error).name)).toBe('TimeoutError')
    expect(asked).toEqual([REST_TIMEOUT_MS])
  })
  it("still honours the caller's own abort", async () => {
    const hang: typeof fetch = (_i, init) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
    const c = new AbortController()
    const p = withDeadline(hang)(`${base}/rest/v1/posts`, { signal: c.signal })
    c.abort()
    await expect(p).rejects.toThrow('aborted')
  })
  it('passes other requests through untouched', async () => {
    let seen: RequestInit | undefined
    await withDeadline(async (_i, init) => { seen = init; return new Response('') })(`${base}/storage/v1/object/x`, { method: 'PUT' })
    expect(seen?.signal).toBeUndefined()
  })
})
