import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/media', () => ({ signedFileUrl: async (p: string) => `https://r2.example/${p}`, uploadToR2: async () => '' }))
vi.mock('../../src/lib/e2ee', () => ({ decryptBlob: async (b: ArrayBuffer) => new Blob([b]), decryptEnvelope: vi.fn(), encryptBlob: vi.fn(), encryptEnvelope: vi.fn(), securityCode: vi.fn() }))
vi.mock('../../src/lib/chatKeys', () => ({}))
vi.mock('../../src/lib/groupKeys', () => ({}))

describe('decrypted attachment cache', () => {
  let n = 0
  const revoked: string[] = []
  beforeEach(() => {
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(8)))
    URL.createObjectURL = () => `blob:${++n}`
    URL.revokeObjectURL = (u: string) => { revoked.push(u) }
  })
  afterEach(() => vi.unstubAllGlobals())

  it('releases the least recently opened file once past the limit, and reuses cached ones', async () => {
    const { openAttachment, ATTACHMENT_CACHE_LIMIT } = await import('../../src/lib/secureChat')
    const first = await openAttachment('f0', 'k', 'iv', 'image/jpeg')
    for (let i = 1; i < ATTACHMENT_CACHE_LIMIT; i++) await openAttachment(`f${i}`, 'k', 'iv', 'image/jpeg')
    expect(await openAttachment('f0', 'k', 'iv', 'image/jpeg')).toBe(first)     // cache hit, and now most recent
    await openAttachment('new', 'k', 'iv', 'image/jpeg')                         // limit + 1 entries
    await Promise.resolve()
    expect(revoked).toHaveLength(1)
    expect(revoked[0]).not.toBe(first)                                           // f1 went, not the re-opened f0
    expect(revoked[0]).toBe('blob:2')
  })
})
