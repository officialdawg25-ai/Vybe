/**
 * Groups notifications that say the same thing about the same thing ("Ana, Bo and 3 others commented on your post"),
 * on this device only: nothing changes on the server, each notification stays as it was, and opening a group marks every
 * notification in it as read. Only kinds where many people do the same thing are grouped, only within a day of each
 * other, and the counts are of the real notifications in the group. Pure, so the same list always groups the same way.
 */
export const GROUPED = new Set(['reaction', 'comment', 'comment_reply', 'comment_mention', 'memory_reaction', 'memory_reply', 'rsvp', 'community_join', 'org_follow', 'post_ripple'])
const DAY = 24 * 3600 * 1000

export interface Groupable { id: string; type: string; entity_type: string | null; entity_id: string | null; read_at: string | null; created_at: string; actor: { id: string } | null }
export interface Group<T extends Groupable> { key: string; items: T[]; actors: NonNullable<T['actor']>[]; unread: boolean }

/** The list in its order (newest first), with groupable notifications gathered under the newest of them. */
export function groupNotifications<T extends Groupable>(list: T[]): Group<T>[] {
  const out: Group<T>[] = []
  const open = new Map<string, Group<T>>()
  for (const n of list) {
    const k = GROUPED.has(n.type) && n.entity_id ? `${n.type}:${n.entity_type ?? ''}:${n.entity_id}` : null
    const g = k ? open.get(k) : undefined
    if (g && Date.parse(g.items[0].created_at) - Date.parse(n.created_at) < DAY) {
      g.items.push(n)
      if (n.actor && !g.actors.some(a => a.id === n.actor!.id)) g.actors.push(n.actor as NonNullable<T['actor']>)
      if (!n.read_at) g.unread = true
      continue
    }
    const ng: Group<T> = { key: n.id, items: [n], actors: n.actor ? [n.actor as NonNullable<T['actor']>] : [], unread: !n.read_at }
    out.push(ng)
    if (k) open.set(k, ng)
  }
  return out
}

/** "Ana", "Ana and Bo", "Ana, Bo and 3 others". */
export function whoDid(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'Someone'
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  const rest = names.length - 2
  return `${names[0]}, ${names[1]} and ${rest} ${rest === 1 ? 'other' : 'others'}`
}
