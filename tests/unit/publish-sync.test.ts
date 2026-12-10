import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_RETRY_MS, afterFailure, isConnectionFailure } from '../../src/lib/publisher'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('publishing when the connection is bad (background sync)', () => {
  it('tells connection failures from problems with the post itself', () => {
    for (const m of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'The connection dropped', 'Load failed', 'Request timed out', 'HTTP 503']) expect(isConnectionFailure(m)).toBe(true)
    for (const m of ['Videos must be 200 MB or smaller.', 'new row violates row-level security policy', 'Post is too long']) expect(isConnectionFailure(m)).toBe(false)
  })
  it('offline: waits and sends when back online; a dropped connection retries twice by itself, then the member decides', () => {
    expect(afterFailure('Failed to fetch', true, 0)).toEqual({ status: 'waiting', retryInMs: null })
    expect(afterFailure('anything', true, 5)).toEqual({ status: 'waiting', retryInMs: null })
    expect(afterFailure('Failed to fetch', false, 0)).toEqual({ status: 'waiting', retryInMs: AUTO_RETRY_MS[0] })
    expect(afterFailure('Failed to fetch', false, 1)).toEqual({ status: 'waiting', retryInMs: AUTO_RETRY_MS[1] })
    expect(afterFailure('Failed to fetch', false, 2)).toEqual({ status: 'failed', retryInMs: null })
    expect(afterFailure('Post is too long', false, 0)).toEqual({ status: 'failed', retryInMs: null })        // never retried blindly
  })
  it('a post whose connection dropped is sent again by itself', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { onLine: true })
    const { publish } = await import('../../src/lib/publisher')
    let calls = 0
    const run = vi.fn(async () => { calls++; if (calls === 1) throw new Error('Failed to fetch'); return null })
    publish('post', 'Hello', null, run)
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(AUTO_RETRY_MS[0])
    expect(run).toHaveBeenCalledTimes(2)                    // retried by itself, and it went through
    await vi.advanceTimersByTimeAsync(AUTO_RETRY_MS[1] * 2)
    expect(run).toHaveBeenCalledTimes(2)                    // nothing more once it succeeded
  })
})
