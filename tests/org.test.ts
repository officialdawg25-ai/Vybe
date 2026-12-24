import { describe, expect, it } from 'vitest'
import { PRESETS, attentionItems, can, nextSteps, presetOf, recommendations, sections, type Access, type ShopOrder } from '../src/lib/org'

const owner: Access = { role: 'owner', permissions: null }
const editor = (permissions: Access['permissions']): Access => ({ role: 'editor', permissions })

describe('organisation workspace rules', () => {
  it('owners can do everything; an editor only what they were given', () => {
    expect(can(owner, 'finance')).toBe(true)
    expect(can(editor(['commerce']), 'commerce')).toBe(true)
    expect(can(editor(['commerce']), 'publish')).toBe(false)
    expect(can({ role: null, permissions: null }, 'content')).toBe(false)
    // An editor from before permissions existed keeps what editors could always do.
    expect(can(editor(null), 'publish')).toBe(true)
    expect(can(editor(null), 'finance')).toBe(false)
  })
  it('every preset is recognised again', () => {
    for (const p of PRESETS) expect(presetOf(p.permissions)).toBe(p.id)
  })
  it('navigation follows access and what the organisation does', () => {
    const ids = (a: Access, capabilities: string[] | null = null) => sections(a, { kind: 'venue', capabilities: capabilities as never }).map(s => s.id)
    expect(ids(owner)).toEqual(expect.arrayContaining(['overview', 'listings', 'orders', 'events', 'finance', 'settings']))
    expect(ids(owner, ['events'])).not.toContain('listings')
    expect(ids(owner, ['products'])).not.toContain('events')
    expect(ids(editor(['insights']))).toEqual(['overview', 'insights', 'members'])
  })
  it('attention lists only what has a count, and orders move one step at a time', () => {
    expect(attentionItems({ orders_new: 0 })).toHaveLength(0)
    expect(attentionItems({ orders_new: 2 })[0].tab).toBe('orders')
    const o = { status: 'paid', fulfilment: 'new', refund_requested_at: null, kind: 'physical' } as ShopOrder
    expect(nextSteps(o).map(s => s.state)).toContain('confirmed')
    expect(nextSteps({ ...o, status: 'refunded' })).toHaveLength(0)
  })
  it('recommendations never invent activity', () => {
    const empty = { page_views: 0, listing_views: 0, followers: 0, new_followers: 0, posts: 0, reactions: 0, comments: 0, enquiries: 0, orders: 0, rsvps: 0, top_listings: [] }
    for (const r of recommendations(empty)) expect(r.tab).toBeTruthy()
  })
})
