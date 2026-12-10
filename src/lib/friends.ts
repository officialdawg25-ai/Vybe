import { supabase } from './supabase'

export interface Rel { id: string; status: 'pending' | 'accepted'; outgoing: boolean }

/** One query for the whole graph around the user; callers look relations up by other-user id. */
export async function loadRelations(uid: string): Promise<Map<string, Rel>> {
  const { data, error } = await supabase.from('friendships').select('id,requester,addressee,status').limit(1000)
  if (error) throw error
  const m = new Map<string, Rel>()
  for (const r of data ?? []) m.set(r.requester === uid ? r.addressee : r.requester, { id: r.id, status: r.status, outgoing: r.requester === uid })
  return m
}

export const INTERESTS = ['Music', 'Food', 'Fitness', 'Outdoors', 'Art', 'Tech', 'Gaming', 'Travel', 'Film', 'Books', 'Nightlife', 'Wellness', 'Sport', 'Fashion', 'Volunteering']

// ---------------------------------------------------------------- Friends (migration 62): Circle, Connections, Discover
// Lists are paged on the server. Before update 66 is applied the functions are missing; each loader then falls back to the
// original reads (no context lines, no paging), so Friends keeps working in the meantime.

export interface Person { id: string; username: string; display_name: string; avatar_path: string | null; verified_until?: string | null }
export interface Friend extends Person { close: boolean; since: string | null; sort_name?: string }
export interface Overview { friends: number; received: number; sent: number; close: number; circle: Friend[] }
export interface Request { id: string; created_at: string; person: Person; mutual: number | null; community: { id: string; name: string } | null; shared: string[] }
export interface Suggested extends Person { mutual: number; community: { id: string; name: string } | null; shared: string[]; joined?: string | null }

const missing = (e: { code?: string; message?: string } | null) => Boolean(e && (e.code === 'PGRST202' || /Could not find the function|does not exist|schema cache/i.test(e.message ?? '')))
export const personName = (p: Pick<Person, 'display_name' | 'username'>) => p.display_name || p.username
const COLS = 'id,username,display_name,avatar_path,verified_until'

async function rpc<T>(fn: string, args: Record<string, unknown>, legacy: () => Promise<T>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (!error) return data as T
  if (missing(error)) return legacy()
  throw new Error(error.message)
}

async function profilesOf(ids: string[]): Promise<Person[]> {
  const out: Person[] = []
  for (let i = 0; i < ids.length; i += 100) {            // keep each request URL short
    const { data, error } = await supabase.from('profiles').select(COLS).in('id', ids.slice(i, i + 100))
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as Person[]))
  }
  return out
}

async function legacyFriends(uid: string): Promise<Friend[]> {
  const rels = await loadRelations(uid)
  const ids = [...rels.entries()].filter(([, r]) => r.status === 'accepted').map(([id]) => id)
  return (await profilesOf(ids)).map(p => ({ ...p, close: false, since: null, sort_name: personName(p).toLowerCase() }))
    .sort((a, b) => (a.sort_name! < b.sort_name! ? -1 : 1))
}

export const overview = (uid: string) => rpc<Overview>('friends_overview', {}, async () => {
  const rels = await loadRelations(uid)
  const all = [...rels.values()]
  const friends = await legacyFriends(uid)
  return { friends: friends.length, received: all.filter(r => r.status === 'pending' && !r.outgoing).length, sent: all.filter(r => r.status === 'pending' && r.outgoing).length, close: 0, circle: friends.slice(0, 6) }
})

export const friendsList = (uid: string, o: { q?: string; after?: Friend | null; limit?: number } = {}) =>
  rpc<Friend[]>('friends_list', { p_q: o.q?.trim() || null, p_after_name: o.after?.sort_name ?? null, p_after_id: o.after?.id ?? null, p_limit: o.limit ?? 30 }, async () => {
    if (o.after) return []
    const q = o.q?.trim().toLowerCase()
    return (await legacyFriends(uid)).filter(f => !q || f.username.toLowerCase().includes(q) || (f.display_name ?? '').toLowerCase().includes(q))
  })

export const requests = (uid: string, dir: 'received' | 'sent', before: string | null = null) =>
  rpc<Request[]>('friend_requests', { p_dir: dir, p_before: before, p_limit: 30 }, async () => {
    if (before) return []
    const { data, error } = await supabase.from('friendships').select('id,requester,addressee,created_at').eq('status', 'pending').eq(dir === 'received' ? 'addressee' : 'requester', uid).order('created_at', { ascending: false }).limit(100)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as { id: string; requester: string; addressee: string; created_at: string }[]
    const people = new Map((await profilesOf(rows.map(r => (dir === 'received' ? r.requester : r.addressee)))).map(p => [p.id, p]))
    return rows.filter(r => people.has(dir === 'received' ? r.requester : r.addressee))
      .map(r => ({ id: r.id, created_at: r.created_at, person: people.get(dir === 'received' ? r.requester : r.addressee)!, mutual: null, community: null, shared: [] }))
  })

export const suggestions = () => rpc<Suggested[]>('friend_suggestions', { p_limit: 20 }, async () => {
  const { data, error } = await supabase.rpc('people_suggestions', { p_limit: 30 })
  if (error) { if (missing(error)) return []; throw new Error(error.message) }
  return ((data ?? []) as (Person & { friend: boolean; mutual: number; shared: string[] })[]).filter(p => !p.friend).map(p => ({ ...p, community: null }))
})

/** Why someone is shown: the strongest true reason, from the database's own counts. */
export function reasonLine(r: { mutual: number | null; community: { name: string } | null; shared: string[]; joined?: string | null }, now = Date.now()): string | null {
  if (r.mutual && r.mutual > 0) return `${r.mutual} mutual ${r.mutual === 1 ? 'friend' : 'friends'}`
  if (r.community) return `Also in ${r.community.name}`
  if (r.shared.length) return `Also into ${r.shared.slice(0, 2).join(' & ')}`
  if (r.joined && now - new Date(r.joined).getTime() < 30 * 86400e3) return 'New to VYBE'
  return null
}

const fail = (error: { message: string; code?: string } | null, ignore?: string) => { if (error && error.code !== ignore) throw new Error(error.message) }
export const sendRequest = async (uid: string, other: string) => fail((await supabase.from('friendships').insert({ requester: uid, addressee: other })).error, '23505')
export const accept = async (id: string) => fail((await supabase.from('friendships').update({ status: 'accepted' }).eq('id', id)).error)
/** Declining, cancelling and unfriending all delete the row; the database tells them apart (a decline is remembered quietly). */
export const removeRow = async (id: string) => fail((await supabase.from('friendships').delete().eq('id', id)).error)
export const setClose = async (uid: string, friend: string, on: boolean) =>
  fail((on ? await supabase.from('close_friends').insert({ owner: uid, friend }) : await supabase.from('close_friends').delete().eq('owner', uid).eq('friend', friend)).error, '23505')
export async function dismiss(id: string) { const { error } = await supabase.rpc('dismiss_suggestion', { p_kind: 'profile', p_target: id }); if (error && !missing(error)) throw new Error(error.message) }
export const unfriend = async (uid: string, other: string) =>
  fail((await supabase.from('friendships').delete().or(`and(requester.eq.${uid},addressee.eq.${other}),and(requester.eq.${other},addressee.eq.${uid})`)).error)
