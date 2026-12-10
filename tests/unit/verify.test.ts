import { describe, expect, it } from 'vitest'
import { SCOPES, sharedFacts } from '../../src/lib/verify'

describe('trust facts', () => {
  it('states what two people share as plain facts, never a score', () => {
    const f = sharedFacts({ friends: true, mutual_friends: 1, communities: 3, plans: 2 }, 'Thandi')
    expect(f).toEqual(['You and Thandi are friends', '1 mutual friend', 'You both went to 2 plans', '3 communities in common'])
    expect(f.join(' ')).not.toMatch(/score|%|rank/i)
  })
  it('leaves out what is not shared', () => {
    expect(sharedFacts({ friends: false, mutual_friends: 0, communities: 0, plans: 0 }, 'Thandi')).toEqual([])
    expect(sharedFacts(undefined, 'Thandi')).toEqual([])
  })
  it('offers personal ID only as blocked until an identity provider is connected', () => {
    const id = SCOPES.find(s => s.id === 'personal_id')
    expect(id?.blocked).toBeTruthy()
  })
})
