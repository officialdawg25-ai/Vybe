import { describe, expect, it } from 'vitest'
import { orderDock, postFacts } from '../../src/lib/postOptions'

describe('post options organisation', () => {
  const items = [{ id: 'save' as const }, { id: 'share' as const }, { id: 'copy' as const }, { id: 'open' as const }]
  it('keeps the default order for a new member', () => {
    expect(orderDock(items, {}).map(i => i.id)).toEqual(['save', 'share', 'copy', 'open'])
  })
  it('puts the actions used most on this device first, ties in default order', () => {
    expect(orderDock(items, { copy: 5, open: 2, share: 2 }).map(i => i.id)).toEqual(['copy', 'share', 'open', 'save'])
  })
  it('describes the post only from what it has', () => {
    expect(postFacts({ media: 0, video: false, poll: false, reel: false })).toEqual([])
    expect(postFacts({ media: 3, video: true, song: 'Tide', plan: 'Rooftop night', poll: true, place: null, reel: false }))
      .toEqual(['3 photos & videos', '♪ Tide', 'Poll', 'Plan: Rooftop night'])
    expect(postFacts({ media: 1, video: true, poll: false, reel: true })).toEqual(['Reel'])
  })
})
