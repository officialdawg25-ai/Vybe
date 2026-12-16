import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Android recorder hands the finished file over in pieces: read({ offset }). Apps before shell 5 ignored the offset
// and always sent the first piece again, so a note longer than one piece (about 30 seconds) looped for ever.
const FILE = 'A'.repeat(10) + 'B'.repeat(10) + 'C'.repeat(5)
const PIECE = 10
let honoursOffset = true
const calls: number[] = []
const plugin = {
  start: vi.fn(async () => {}), pause: vi.fn(async () => {}), resume: vi.fn(async () => {}), discard: vi.fn(async () => {}),
  stop: vi.fn(async () => ({ ms: 40_000, bytes: FILE.length, mime: 'audio/mp4' })),
  read: vi.fn(async ({ offset }: { offset: number }) => {
    calls.push(offset)
    if (calls.length > 20) throw new Error('looped')
    const from = honoursOffset ? offset : 0
    const piece = FILE.slice(from, from + PIECE)
    return { data: btoa(piece), done: from + piece.length >= FILE.length }
  }),
}
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => plugin,
}))

const text = async (b: Blob) => new TextDecoder().decode(await b.arrayBuffer())

describe('native voice note hand-over', () => {
  beforeEach(() => { calls.length = 0; plugin.discard.mockClear() })

  it('reads every piece in order when the app follows the offset (shell 5+)', async () => {
    honoursOffset = true
    const { startRecording } = await import('../../src/lib/voiceRec')
    const rec = await startRecording({ maxBytes: 1e9, onLimit: () => {} })
    const clip = await rec.stop()
    expect(calls).toEqual([0, 10, 20])
    expect(await text(clip.blob)).toBe(FILE)
    expect(plugin.discard).toHaveBeenCalled()
  })

  it('stops with a clear message instead of looping when an older app ignores the offset', async () => {
    honoursOffset = false
    const { startRecording } = await import('../../src/lib/voiceRec')
    const rec = await startRecording({ maxBytes: 1e9, onLimit: () => {} })
    await expect(rec.stop()).rejects.toThrow(/too long for this version of the app/)
    expect(calls).toEqual([0, 10])
    expect(plugin.discard).toHaveBeenCalled()
  })
})
