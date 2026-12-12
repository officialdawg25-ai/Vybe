import { describe, expect, it } from 'vitest'
import { groupNotifications, whoDid } from '../../src/lib/notifGroups'

const n = (id: string, type: string, entity: string | null, at: string, actor: string | null, read = false) =>
  ({ id, type, entity_type: entity ? 'post' : null, entity_id: entity, read_at: read ? at : null, created_at: at, actor: actor ? { id: actor } : null })

describe('grouped notifications', () => {
  it('gathers the same kind on the same post within a day, newest first, people once', () => {
    const g = groupNotifications([
      n('1', 'comment', 'p1', '2026-12-10T10:00:00Z', 'a', true), n('2', 'reaction', 'p1', '2026-12-10T09:00:00Z', 'b'),
      n('3', 'comment', 'p1', '2026-12-10T08:00:00Z', 'b', true), n('4', 'comment', 'p1', '2026-12-10T07:00:00Z', 'a', false),
      n('5', 'comment', 'p2', '2026-12-10T06:00:00Z', 'c'), n('6', 'comment', 'p1', '2026-12-08T06:00:00Z', 'd'),
    ])
    expect(g.map(x => x.items.map(i => i.id))).toEqual([['1', '3', '4'], ['2'], ['5'], ['6']])
    expect(g[0].actors.map(a => a.id)).toEqual(['a', 'b'])
    expect(g[0].unread).toBe(true)
  })
  it('never groups kinds that are about one thing each', () => {
    const g = groupNotifications([n('1', 'friend_request', null, '2026-12-10T10:00:00Z', 'a'), n('2', 'security', 'x', '2026-12-10T09:00:00Z', null), n('3', 'security', 'x', '2026-12-10T08:00:00Z', null)])
    expect(g).toHaveLength(3)
  })
  it('names people plainly', () => {
    expect(whoDid(['Ana'])).toBe('Ana'); expect(whoDid(['Ana', 'Bo'])).toBe('Ana and Bo'); expect(whoDid(['Ana', 'Bo', 'C'])).toBe('Ana, Bo and 1 other'); expect(whoDid(['A', 'B', 'C', 'D'])).toBe('A, B and 2 others')
  })
})
