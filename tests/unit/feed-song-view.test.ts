import { describe, expect, it } from 'vitest'
import { SONG_KEEP, SONG_ON, coverage, pickOwner } from '../../src/lib/feedSound'

describe('feed song viewpoint', () => {
  it('measures a photo or video by how much of it is on screen', () => {
    expect(coverage(300, 500, 800)).toBeCloseTo(0.6)
    expect(coverage(0, 500, 800)).toBe(0)
  })
  it('a post taller than the screen counts as fully in view once it fills the screen (polls, quizzes, long captions)', () => {
    // 1600 px tall post on an 800 px screen: the old rule (60% of the post) could never be met.
    expect(coverage(800, 1600, 800)).toBe(1)
    expect(coverage(500, 1600, 800)).toBeCloseTo(0.625)
    expect(500 / 1600).toBeLessThan(SONG_ON)
  })
  it('the most-covered post at the threshold gets the song', () => {
    expect(pickOwner(new Map([['a', 0.62], ['b', 0.9]]), null)).toBe('b')
    expect(pickOwner(new Map([['a', 0.5]]), null)).toBeNull()
  })
  it('the playing song keeps going until its post is clearly leaving', () => {
    expect(pickOwner(new Map([['a', 0.5], ['b', 0.3]]), 'a')).toBe('a')
    expect(pickOwner(new Map([['a', SONG_KEEP - 0.01]]), 'a')).toBeNull()
    // a new post at the threshold takes over even while the old one is still above "keep"
    expect(pickOwner(new Map([['a', 0.5], ['b', 0.7]]), 'a')).toBe('b')
  })
})
