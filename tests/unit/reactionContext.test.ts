import { describe, expect, it } from 'vitest'
import { reactionContext } from '../../src/lib/reactionContext'

describe('reactions that fit the post', () => {
  it('leads with what the post is', () => {
    expect(reactionContext({ body: 'New single out now', song: true }).lead).toBe('vibing')
    expect(reactionContext({ body: 'Saturday', media: ['image'] }).lead).toBe('beautiful')
    expect(reactionContext({ body: 'watch this', reel: true }).lead).toBe('fire')
    expect(reactionContext({ body: 'We are booking an opener', opportunity: true }).lead).toBe('count_me_in')
    expect(reactionContext({ body: 'Name our event', ideas: true }).lead).toBe('inspired')
    expect(reactionContext({ body: 'my entry', challenge: true }).lead).toBe('fire')
    expect(reactionContext({ body: 'Just thinking out loud' }).lead).toBe('love')
  })
  it('and then with what it says', () => {
    expect(reactionContext({ body: 'I graduated today 🎓', media: ['image'] }).lead).toBe('congrats')
    expect(reactionContext({ body: 'lol this cat 😂', media: ['video'] }).lead).toBe('laugh')
    expect(reactionContext({ body: 'Anyone know a good mechanic in Soweto?' }).lead).toBe('curious')
    expect(reactionContext({ body: 'Golden hour at the beach', media: ['image'] }).lead).toBe('beautiful')
  })
  it('never offers laughing or fire on a post about loss, even a video or song', () => {
    for (const p of [{ body: 'RIP to my grandmother, rest in peace', media: ['video' as const] }, { body: 'Miss you so much 💔', song: true }, { body: 'funeral is on Saturday. lol I can’t believe it' }]) {
      const c = reactionContext(p)
      expect(c.mood).toBe('grief')
      expect(c.lead).toBe('hugs')
      expect(c.offer).not.toContain('laugh')
      expect(c.offer).not.toContain('fire')
    }
  })
  it('offers five distinct reactions', () => {
    const c = reactionContext({ body: 'We won the final! 🏆', challenge: true })
    expect(c.offer.length).toBe(5)
    expect(new Set(c.offer).size).toBe(5)
  })
})
