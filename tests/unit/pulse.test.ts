import { describe, expect, it } from 'vitest'
import { PULSE_BARS, PULSE_BASE, momentNear, pulseBars } from '../../src/lib/pulse'
import { peaksOf } from '../../src/lib/waveform'

describe('VYBE Pulse bars', () => {
  it('is a flat baseline when nobody has talked about a time', () => {
    const b = pulseBars([], 60)
    expect(b).toHaveLength(PULSE_BARS)
    expect(new Set(b)).toEqual(new Set([PULSE_BASE]))
  })
  it('is a flat baseline with no duration yet', () => {
    expect(pulseBars([{ s: 3, ids: ['a'] }], 0).every(h => h === PULSE_BASE)).toBe(true)
  })
  it('rises where the conversation is, highest at the most-discussed moment', () => {
    const b = pulseBars([{ s: 10, ids: ['a'] }, { s: 45, ids: ['b', 'c', 'd'] }], 60)
    const top = b.indexOf(Math.max(...b))
    expect(top).toBe(Math.floor((45 / 60) * PULSE_BARS))
    expect(Math.max(...b)).toBe(1)
    expect(b[Math.floor((10 / 60) * PULSE_BARS)]).toBeGreaterThan(PULSE_BASE)
    expect(b[0]).toBeCloseTo(PULSE_BASE, 2)
  })
  it('ignores moments outside the video', () => {
    expect(pulseBars([{ s: 99, ids: ['a'] }], 60).every(h => h === PULSE_BASE)).toBe(true)
  })
  it('finds the nearest moment within reach only', () => {
    const ms = [{ s: 5, ids: ['a'] }, { s: 20, ids: ['b'] }]
    expect(momentNear(ms, 6, 2)?.s).toBe(5)
    expect(momentNear(ms, 12, 2)).toBeNull()
  })
})

describe('voice note waveform peaks', () => {
  it('follows the loudness of the recording, the loudest bar at 1', () => {
    const n = 3600, s = new Float32Array(n)
    for (let i = 0; i < n; i++) s[i] = Math.sin(i) * (i < n / 2 ? 0.1 : 0.8)
    const p = peaksOf(s, 4)
    expect(p).toHaveLength(4)
    expect(p[3]).toBe(1)
    expect(p[0]).toBeLessThan(0.2)
  })
  it('gives no waveform for silence instead of a flat fake one', () => {
    expect(peaksOf(new Float32Array(1000), 10)).toEqual([])
    expect(peaksOf([], 10)).toEqual([])
  })
})
