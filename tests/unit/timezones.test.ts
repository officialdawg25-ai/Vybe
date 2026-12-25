import { describe, expect, it } from 'vitest'
import { cityOf, matchZones, offsetOf } from '../../src/lib/timezones'
import { isVybeStream, vybeStreamLink } from '../../src/lib/streamLink'

const zones = ['Africa/Johannesburg', 'Africa/Lagos', 'America/Argentina/Salta']

describe('finding a time zone', () => {
  it('matches city, region and places that share the clock', () => {
    expect(matchZones(zones, 'johann')).toEqual(['Africa/Johannesburg'])
    expect(matchZones(zones, 'cape town')).toEqual(['Africa/Johannesburg'])
    expect(matchZones(zones, 'africa')).toHaveLength(2)
    expect(matchZones(zones, 'zzz')).toEqual([])
  })
  it('names and offsets read plainly', () => {
    expect(cityOf('America/Argentina/Salta')).toBe('Argentina · Salta')
    expect(offsetOf('Africa/Johannesburg')).toBe('GMT+2')
  })
})

describe('an event streamed on VYBE', () => {
  it('is recognised only by its own page link', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(vybeStreamLink(id)).toMatch(/^https:\/\/.+\/app\/plans\/11111111/)
    expect(isVybeStream(vybeStreamLink(id), id)).toBe(true)
    expect(isVybeStream('https://vimeo.com/app/plans/' + id, id)).toBe(false)
    expect(isVybeStream(null, id)).toBe(false)
  })
})
