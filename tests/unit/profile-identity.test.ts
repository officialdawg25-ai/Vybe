import { describe, expect, it } from 'vitest'
import { orderInterests } from '../../src/components/profile/Identity'

describe('profile interests line', () => {
  it('puts the ones you share first and keeps every one, ignoring case', () => {
    const r = orderInterests(['Design', 'Food', 'Film'], ['film', 'food'])
    expect(r.words).toEqual(['Food', 'Film', 'Design'])
    expect([...r.shared]).toEqual(['Food', 'Film'])
  })
  it('claims nothing shared when you have listed nothing', () => {
    expect(orderInterests(['Design'], []).shared.size).toBe(0)
  })
})
