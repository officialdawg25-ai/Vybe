import { describe, expect, it } from 'vitest'
import { bpsFromPercent, centsFromRand, pct, priceLabel } from '../../src/lib/commercial'
import { shareSum, fmtDuration, audioExt } from '../../src/lib/music'

describe('commercial display helpers (display only; the server decides the numbers)', () => {
  it('formats basis points as people read them', () => {
    expect([pct(1000), pct(750), pct(500), pct(0), pct(1234), pct(null)]).toEqual(['10%', '7.5%', '5%', '0%', '12.34%', '—'])
  })
  it('parses admin input and refuses anything above 10%', () => {
    expect(bpsFromPercent('7.5')).toBe(750)
    expect(bpsFromPercent('7,5%')).toBe(750)
    expect(bpsFromPercent('10')).toBe(1000)
    expect(bpsFromPercent('10.01')).toBeNull()
    expect(bpsFromPercent('-1')).toBeNull()
    expect(bpsFromPercent('abc')).toBeNull()
  })
  it('parses rand prices', () => {
    expect(centsFromRand('99')).toBe(9900)
    expect(centsFromRand('R 1,299.50')).toBe(129950)
    expect(centsFromRand('1.999')).toBeNull()
    expect(priceLabel({ price_cents: null, billing_interval: 'month' })).toBe('No price set')
    expect(priceLabel({ price_cents: 0, billing_interval: 'month' })).toBe('Free')
    expect(priceLabel({ price_cents: 9900, billing_interval: 'month' })).toMatch(/^R99 \/ month$/)
  })
})

describe('music helpers', () => {
  it('sums shares, formats durations and accepts only supported audio', () => {
    expect(shareSum([{ share_bps: 6000 }, { share_bps: 4000 }])).toBe(10000)
    expect(fmtDuration(201500)).toBe('3:21')
    expect(audioExt(new File([''], 'Song.MP3'))).toBe('mp3')
    expect(audioExt(new File([''], 'clip.mov'))).toBeNull()
  })
})
