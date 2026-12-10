import { beforeEach, describe, expect, it } from 'vitest'
import { LIMITS, _resetNetwork, classify, lowPercentile, noteEntry, noteRtt, noteThroughput, snapshot } from '../../src/lib/velocity/network'
import { isSlow, resolvePolicy, type Conditions } from '../../src/lib/dataMode'
import { chooseProfile } from '../../src/lib/liveQuality'

const none = { rtt: null, mbps: null, rttN: 0, mbpsN: 0 }
const online = { online: true }

describe('network intelligence: classify (measured signals first, browser hint as fallback)', () => {
  it('offline wins over everything', () => {
    expect(classify({ rtt: 50, mbps: 50, rttN: 9, mbpsN: 9 }, { online: false }).cls).toBe('offline')
  })
  it('with nothing measured it falls back to effectiveType, and unknown without one (Safari, iPhone)', () => {
    expect(classify(none, { online: true, effectiveType: 'slow-2g' })).toEqual({ cls: 'weak', source: 'browser' })
    expect(classify(none, { online: true, effectiveType: '3g' }).cls).toBe('moderate')
    expect(classify(none, { online: true, effectiveType: '4g' }).cls).toBe('excellent')
    expect(classify(none, online)).toEqual({ cls: 'unknown', source: 'none' })
  })
  it('measured figures override the browser hint: a "4g" label on a congested link is weak', () => {
    expect(classify({ rtt: 2400, mbps: null, rttN: 5, mbpsN: 0 }, { online: true, effectiveType: '4g' })).toEqual({ cls: 'weak', source: 'measured' })
    expect(classify({ rtt: 300, mbps: 0.4, rttN: 5, mbpsN: 3 }, { online: true, effectiveType: '4g' }).cls).toBe('weak')
  })
  it('excellent only when every measured figure is good; otherwise moderate', () => {
    expect(classify({ rtt: 200, mbps: 20, rttN: 5, mbpsN: 3 }, online).cls).toBe('excellent')
    expect(classify({ rtt: 900, mbps: 20, rttN: 5, mbpsN: 3 }, online).cls).toBe('moderate')
    expect(classify({ rtt: 200, mbps: 2, rttN: 5, mbpsN: 3 }, online).cls).toBe('moderate')
  })
  it('too few samples are not trusted', () => {
    expect(classify({ rtt: 5000, mbps: null, rttN: LIMITS.minRtt - 1, mbpsN: 0 }, { online: true, effectiveType: '4g' }).source).toBe('browser')
  })
})

describe('network intelligence: samples', () => {
  beforeEach(() => _resetNetwork())
  it('round trip is a low percentile, so one slow query does not make the link weak', () => {
    for (const ms of [400, 420, 380, 9000, 410]) noteRtt(ms)
    expect(snapshot().rttMs).toBeLessThan(500)
    expect(lowPercentile([5, 1, 3, 2, 4])).toBe(2)
    expect(lowPercentile([])).toBeNull()
  })
  it('throughput is an average that follows a change within a few samples', () => {
    noteThroughput(20e6); noteThroughput(20e6)
    expect(snapshot().mbps).toBeCloseTo(20, 0)
    for (let i = 0; i < 4; i++) noteThroughput(0.3e6)
    expect(snapshot().cls).not.toBe('weak')                     // a short dip is not enough
    for (let i = 0; i < 8; i++) noteThroughput(0.3e6)
    expect(snapshot().cls).toBe('weak')                         // a dozen weak downloads in a row are
  })
  it('reads Resource Timing: big downloads give throughput, API calls give round trips, cached or service-worker answers give nothing', () => {
    // 500 KB over 1 s after the first byte = 4 Mbit/s
    noteEntry({ name: 'https://x/img.jpg', startTime: 0, responseStart: 200, duration: 1200, transferSize: 500_000, initiatorType: 'img' })
    expect(snapshot().mbpsN).toBe(1)
    expect(snapshot().mbps).toBeCloseTo(4, 1)
    noteEntry({ name: 'https://x/img2.jpg', startTime: 0, responseStart: 5, duration: 10, transferSize: 0, initiatorType: 'img' })          // browser cache
    noteEntry({ name: 'https://x/img3.jpg', startTime: 0, responseStart: 200, duration: 900, transferSize: 300_000, workerStart: 1 })    // service worker
    expect(snapshot().mbpsN).toBe(1)
    noteEntry({ name: 'https://p.supabase.co/rest/v1/posts?x', startTime: 0, duration: 700, transferSize: 2000, initiatorType: 'fetch' })
    noteEntry({ name: 'https://x/assets/app.js', startTime: 0, duration: 700, transferSize: 2000, initiatorType: 'script' })
    expect(snapshot().rttN).toBe(1)
  })
})

const base: Conditions = { saveData: false, effectiveType: '4g', cores: 8, memoryGb: 8, reducedMotion: false }
describe('policy uses the measured class when there is one', () => {
  it('measured weak turns Auto into saver even where the browser says 4g (or says nothing)', () => {
    expect(isSlow({ ...base, net: 'weak' })).toBe(true)
    expect(resolvePolicy('auto', { ...base, effectiveType: '', net: 'weak' })).toMatchObject({ saver: true, autoplayFeedVideo: false, pageMargin: '300px 0px' })
  })
  it('measured good is believed over a pessimistic 3g label', () => {
    expect(resolvePolicy('auto', { ...base, effectiveType: '3g', net: 'excellent' }).saver).toBe(false)
  })
  it('without a measurement the old behaviour is unchanged', () => {
    expect(resolvePolicy('auto', { ...base, effectiveType: '3g' }).saver).toBe(true)
    expect(resolvePolicy('auto', base).saver).toBe(false)
  })
  it('explicit choices still win: High stays High on a weak link, Saver stays Saver on a fast one', () => {
    expect(resolvePolicy('high', { ...base, net: 'weak' }).saver).toBe(false)
    expect(resolvePolicy('saver', { ...base, net: 'excellent' }).saver).toBe(true)
  })
  it('live video: measured weak asks for the lowest profile, moderate for SD', () => {
    expect(chooseProfile('auto', 'auto', { ...base, net: 'weak' })).toBe('low')
    expect(chooseProfile('auto', 'auto', { ...base, net: 'moderate' })).toBe('sd')
    expect(chooseProfile('auto', 'auto', { ...base, net: 'excellent' })).toBe('fhd')
  })
})

import { failure } from '../../src/lib/publisher'
describe('publish failures are readable', () => {
  it('a database error object shows its message, never "[object Object]"', () => {
    expect(failure({ message: 'The smaller copy has not finished uploading, or is not a image file', code: '23514' })).toMatch(/smaller copy/)
    expect(failure(new Error('The connection dropped.'))).toBe('The connection dropped.')
    expect(failure({})).toBe('Something went wrong')
    expect(failure(undefined)).toBe('Something went wrong')
  })
})
