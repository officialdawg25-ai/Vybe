import { describe, expect, it } from 'vitest'
import { reelFit } from '../../src/lib/reelFit'

describe('reelFit: reels are never stretched; only near-screen-shaped portrait video fills the frame', () => {
  const phone = [390, 844] as const                     // 9:19.5
  it('9:16 portrait fills a tall phone', () => expect(reelFit(1080, 1920, ...phone)).toBe('cover'))
  it('9:16 portrait fills the desktop column', () => expect(reelFit(720, 1280, 460, 780)).toBe('cover'))
  it('landscape 16:9 is shown whole', () => expect(reelFit(1920, 1080, ...phone)).toBe('contain'))
  it('square is shown whole', () => expect(reelFit(1080, 1080, ...phone)).toBe('contain'))
  it('3:4 portrait on a tall phone is shown whole (filling would cut 38% of it)', () => expect(reelFit(1080, 1440, ...phone)).toBe('contain'))
  it('a phone turned sideways shows a 9:16 clip whole', () => expect(reelFit(1080, 1920, 844, 390)).toBe('contain'))
  it('unknown size keeps the default until metadata arrives', () => expect(reelFit(0, 0, ...phone)).toBe('cover'))
})
