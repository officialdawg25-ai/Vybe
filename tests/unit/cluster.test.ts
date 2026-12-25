import { describe, expect, it } from 'vitest'
import { groupPins, nextInGroup } from '../../src/lib/cluster'

describe('map pin groups', () => {
  it('groups pins that would overlap and keeps the rest', () => {
    expect(groupPins([{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 0.01, y: 0 }], 0.05)).toEqual([[0, 2], [1]])
    expect(groupPins([], 1)).toEqual([])
  })
  it('walks through a group on repeated taps', () => {
    expect([nextInGroup([0, 2], 5), nextInGroup([0, 2], 0), nextInGroup([0, 2], 2)]).toEqual([0, 2, 0])
  })
})
