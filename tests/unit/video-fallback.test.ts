import { describe, expect, it, vi, beforeEach } from 'vitest'
vi.mock('../../src/lib/supabase', () => ({ supabase: {}, supabaseUrl: '', supabaseKey: '' }))
const callFunction = vi.fn()
vi.mock('../../src/lib/functions', () => ({ callFunction: (...a: unknown[]) => callFunction(...a) }))
const uploadToR2 = vi.fn(async () => 'me/r2-11111111-2222-4333-8444-555555555555.mp4')
vi.mock('../../src/lib/media', () => ({ uploadToR2: (...a: unknown[]) => uploadToR2(...(a as [])) }))
import { _resetStream, uploadToStream } from '../../src/lib/stream'

const file = new File([new Uint8Array(1000)], 'clip.mp4', { type: 'video/mp4' })
describe('video posting does not depend on Cloudflare Stream alone', () => {
  beforeEach(() => { _resetStream(); callFunction.mockReset(); uploadToR2.mockClear() })
  it('when Stream refuses the upload slot, the video goes to R2 at once, and later videos skip Stream', async () => {
    callFunction.mockRejectedValue(new Error('Video uploads are unavailable right now. Try again shortly.'))
    expect(await uploadToStream(file)).toEqual({ path: 'me/r2-11111111-2222-4333-8444-555555555555.mp4', type: 'video' })
    expect(callFunction).toHaveBeenCalledTimes(1)                      // no retries against a refusing Stream
    expect(uploadToR2).toHaveBeenCalledWith('', file, {}, 'video')
    await uploadToStream(file)
    expect(callFunction).toHaveBeenCalledTimes(1)
    expect(uploadToR2).toHaveBeenCalledTimes(2)
  })
  it('a real problem with the video (too large) is reported, not hidden by the fallback', async () => {
    callFunction.mockRejectedValue(new Error('Videos must be 200 MB or smaller.'))
    await expect(uploadToStream(file)).rejects.toThrow(/200 MB/)
    expect(uploadToR2).not.toHaveBeenCalled()
  })
})
