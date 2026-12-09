import { supabase } from './supabase'

/**
 * VYBE Communities (migration 61). Every rule (who joins, who may change a role, who sees a Space or its posts) lives in
 * the database; these helpers only call it. The app hides controls the database would refuse, nothing more.
 */

export type Role = 'owner' | 'admin' | 'manager' | 'moderator' | 'host' | 'contributor' | 'member' | 'guest'
export type Status = 'active' | 'pending' | 'invited' | 'banned'
export type SpaceKind = 'live' | 'discussion' | 'collaboration' | 'learning' | 'event' | 'project'
export type SpaceRole = 'admin' | 'moderator' | 'host' | 'contributor' | 'member'
export type Notify = 'all' | 'highlights' | 'mute'

export const ROLES: { id: Role; label: string; hint: string }[] = [
  { id: 'owner', label: 'Owner', hint: 'Owns the community, its billing and can hand it over' },
  { id: 'admin', label: 'Admin', hint: 'Settings, members, roles and every Space' },
  { id: 'manager', label: 'Manager', hint: 'Runs the Spaces they are put in charge of' },
  { id: 'moderator', label: 'Moderator', hint: 'Approves requests, removes posts and people below them' },
  { id: 'host', label: 'Host', hint: 'Runs events and live sessions' },
  { id: 'contributor', label: 'Contributor', hint: 'Trusted member for resources and projects' },
  { id: 'member', label: 'Member', hint: 'Takes part under the community rules' },
  { id: 'guest', label: 'Guest', hint: 'Only sees the Spaces they are added to' },
]
export const RANK: Record<Role, number> = { owner: 100, admin: 80, manager: 60, moderator: 50, host: 40, contributor: 30, member: 20, guest: 10 }
export const roleLabel = (r: string | null | undefined) => ROLES.find(x => x.id === r)?.label ?? 'Member'
/** Roles the caller may give (strictly below their own; same rule as the database). */
export const assignable = (mine: Role | null | undefined): Role[] => (mine ? ROLES.map(r => r.id).filter(r => r !== 'owner' && RANK[r] < RANK[mine]) : [])

export const SPACE_KINDS: { id: SpaceKind; label: string; hint: string }[] = [
  { id: 'discussion', label: 'Discussion', hint: 'Posts, threaded replies, reactions, pins' },
  { id: 'live', label: 'Live room', hint: 'Talk and video together' },
  { id: 'collaboration', label: 'Collaboration', hint: 'Plan and build things together' },
  { id: 'learning', label: 'Learning', hint: 'Workshops, tutorials, Q&A' },
  { id: 'event', label: 'Events', hint: 'Gatherings, launches and showcases' },
  { id: 'project', label: 'Project', hint: 'A shared goal with people and progress' },
]
export const kindLabel = (k: SpaceKind) => SPACE_KINDS.find(x => x.id === k)?.label ?? k
export const SPACE_ROLES: { id: SpaceRole; label: string }[] = [
  { id: 'admin', label: 'Space admin' }, { id: 'moderator', label: 'Moderator' }, { id: 'host', label: 'Host' }, { id: 'contributor', label: 'Contributor' }, { id: 'member', label: 'Member' },
]

export interface Person { id: string; username: string; display_name: string; avatar_path: string | null }
export const personName = (p?: Person | null) => (p ? p.display_name || p.username : 'Someone')

export interface Card {
  id: string; name: string; description: string; cover_path: string | null; avatar_path: string | null; topics: string[]; visibility: 'public' | 'private'
  created_at: string; organization: { name: string; slug: string; verified: boolean } | null
  members: number; posts_14d: number; upcoming_events: number; my_status: Status | null; my_role: Role | null
}
export interface MyCard extends Card {
  notify: Notify; unread: number
  next_event: { id: string; title: string; starts_at: string } | null
  announcement: { id: string; body: string; created_at: string } | null
}
export interface Perms { role: Role | ''; manage: boolean; roles: boolean; billing: boolean; moderate: boolean; invite: boolean; host: boolean; post: boolean; announce: boolean }
export interface SpaceCard {
  id: string; community_id: string; name: string; description: string; purpose: string; kind: SpaceKind; access: 'open' | 'restricted'; position: number
  participant_limit: number | null; archived: boolean; my_role: SpaceRole | null; unread: number; last_post_at: string | null; people: number | null
  /** Migration 65 (absent before update 69): the open room, and whether the caller may start one. */
  can_host?: boolean; live?: SpaceLive | null
}
export interface SpaceLive { id: string; title: string; status: 'scheduled' | 'live'; started_at: string | null; host: Person }
export interface Home extends Card {
  rules: string; post_policy: 'members' | 'admins'; organization_id: string | null; perms: Perms; notify: Notify | null
  spaces: SpaceCard[]; archived_spaces: number | null
  announcements: { id: string; body: string; created_at: string; space_id: string | null; author: Person }[]
  events: { id: string; title: string; starts_at: string; location: string | null }[]
  recaps: { id: string; short_code: string; title: string; state: string }[]
  requests: number | null; preview: Person[]
}
export interface Space extends SpaceCard {
  community: { id: string; name: string; avatar_path: string | null }; community_role: Role | null
  can_post: boolean; can_moderate: boolean; people: number | null
  members: { user: Person; role: SpaceRole }[]; pinned: string[]
}
export interface Member { user: Person; role: Role; status: Status; joined_at: string; sort_name: string }
export interface Activities {
  events: { id: string; title: string; starts_at: string; location: string | null; community: { id: string; name: string }; my_rsvp: string | null }[]
  recaps: { id: string; short_code: string; title: string; state: string; community: { id: string; name: string } }[]
  invites: (Card & { invited_role: Role })[]
}
export interface AuditRow { id: number; action: string; detail: Record<string, unknown>; created_at: string; actor: { id: string; username: string; display_name: string } | null; subject: { id: string; username: string; display_name: string } | null }

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}

export const explore = (o: { q?: string; topic?: string | null; sort?: 'active' | 'new' | 'members'; limit?: number; offset?: number } = {}) =>
  rpc<Card[]>('communities_explore', { p_q: o.q?.trim() || null, p_topic: o.topic ?? null, p_sort: o.sort ?? 'active', p_limit: o.limit ?? 30, p_offset: o.offset ?? 0 })
export const mine = () => rpc<MyCard[]>('my_communities')
export const activities = () => rpc<Activities>('community_activities')
export const home = (id: string) => rpc<Home | null>('community_home', { p_community: id })
export const join = (id: string) => rpc<'active' | 'pending'>('community_join', { p_community: id })
export const leave = (id: string) => rpc<void>('community_leave', { p_community: id })
export const decide = (id: string, user: string, approve: boolean) => rpc<void>('community_decide', { p_community: id, p_user: user, p_approve: approve })
export const invite = (id: string, user: string, role: Role = 'member') => rpc<void>('community_invite', { p_community: id, p_user: user, p_role: role })
export const setRole = (id: string, user: string, role: Role) => rpc<void>('community_set_role', { p_community: id, p_user: user, p_role: role })
export const remove = (id: string, user: string, ban = false, reason = '') => rpc<void>('community_remove', { p_community: id, p_user: user, p_ban: ban, p_reason: reason })
export const unban = (id: string, user: string) => rpc<void>('community_unban', { p_community: id, p_user: user })
export const transfer = (id: string, user: string) => rpc<void>('community_transfer', { p_community: id, p_user: user })
export const setNotify = (id: string, level: Notify) => rpc<void>('community_set_notify', { p_community: id, p_level: level })
export const members = (id: string, o: { status?: Status; role?: Role | null; after?: Member | null; limit?: number } = {}) =>
  rpc<Member[]>('community_member_list', { p_community: id, p_status: o.status ?? 'active', p_role: o.role ?? null, p_after_name: o.after?.sort_name ?? null, p_after_id: o.after?.user.id ?? null, p_limit: o.limit ?? 50 })
export const audit = (id: string, before: number | null = null) => rpc<AuditRow[]>('community_audit', { p_community: id, p_before: before, p_limit: 50 })

export const createSpace = (community: string, s: { name: string; kind: SpaceKind; description?: string; purpose?: string; access?: 'open' | 'restricted'; limit?: number | null }) =>
  rpc<string>('space_create', { p_community: community, p_name: s.name, p_kind: s.kind, p_description: s.description ?? '', p_purpose: s.purpose ?? '', p_access: s.access ?? 'open', p_limit: s.limit ?? null })
export const updateSpace = (id: string, patch: Partial<Pick<SpaceCard, 'name' | 'description' | 'purpose' | 'kind' | 'access' | 'position' | 'participant_limit'>>) => rpc<void>('space_update', { p_space: id, p_patch: patch })
export const archiveSpace = (id: string, archived: boolean) => rpc<void>('space_archive', { p_space: id, p_archived: archived })
export const deleteSpace = (id: string) => rpc<void>('space_delete', { p_space: id })
export const setSpaceMember = (space: string, user: string, role: SpaceRole | null) => rpc<void>('space_set_member', { p_space: space, p_user: user, p_role: role })
export const markRead = (space: string) => rpc<void>('space_mark_read', { p_space: space })
export const space = (id: string) => rpc<Space | null>('space_get', { p_space: id })
/** Opens (or returns the caller's already-open) live room in a Space; the database checks who may host. */
export const startRoom = (spaceId: string, title: string) => rpc<string>('space_live_start', { p_space: spaceId, p_title: title })
export const pin = (post: string, on: boolean) => rpc<void>('post_pin', { p_post: post, p_on: on })
/** Archived Spaces (admins only see them; row security decides). */
export async function archivedSpaces(community: string): Promise<{ id: string; name: string; kind: SpaceKind; archived_at: string }[]> {
  const { data, error } = await supabase.from('community_spaces').select('id,name,kind,archived_at').eq('community_id', community).not('archived_at', 'is', null).order('archived_at', { ascending: false }).limit(50)
  if (error) throw new Error(error.message)
  return (data ?? []) as { id: string; name: string; kind: SpaceKind; archived_at: string }[]
}

/** What an audit row says, in words. */
export function auditText(r: AuditRow): string {
  const who = (_k: string) => (r.subject ? r.subject.display_name || r.subject.username : 'someone')
  const d = r.detail as Record<string, string>
  switch (r.action) {
    case 'community.role_changed': return `changed ${who('user')} from ${roleLabel(d.from)} to ${roleLabel(d.to)}`
    case 'community.invited': return `invited ${who('user')} as ${roleLabel(d.role)}`
    case 'community.invite_accepted': return `${who('user')} accepted an invite`
    case 'community.request_approved': return `approved ${who('user')}`
    case 'community.request_declined': return `declined ${who('user')}`
    case 'community.removed': return `removed ${who('user')}`
    case 'community.banned': return `removed and banned ${who('user')}`
    case 'community.unbanned': return `lifted the ban on ${who('user')}`
    case 'community.left': return `${who('user')} left`
    case 'community.ownership_transferred': return `handed the community to ${who('to')}`
    case 'community.ownership_recovered': return `VYBE staff made ${who('to')} the owner`
    case 'space.created': return `created the Space “${d.name}”`
    case 'space.updated': return 'changed a Space'
    case 'space.archived': return `archived “${d.name}”`
    case 'space.restored': return `restored “${d.name}”`
    case 'space.deleted': return `deleted the Space “${d.name}”`
    case 'space.member_set': return d.role ? `made ${who('user')} ${d.role} of a Space` : `took ${who('user')} out of a Space`
    case 'post.pinned': return 'pinned a post'
    case 'post.unpinned': return 'unpinned a post'
    default: return r.action
  }
}

/** Join from anywhere (Discover, onboarding, the community page). Before update 65 runs, the old direct insert still works. */
export async function joinCommunity(id: string, uid: string): Promise<'active' | 'pending'> {
  const { data, error } = await supabase.rpc('community_join', { p_community: id })
  if (!error) return data as 'active' | 'pending'
  if (!/community_join|PGRST202|Could not find the function/i.test(`${error.code} ${error.message}`)) throw new Error(error.message)
  const vis = await supabase.from('communities').select('visibility').eq('id', id).maybeSingle()
  const status = vis.data?.visibility === 'private' ? 'pending' : 'active'
  const ins = await supabase.from('community_members').insert({ community_id: id, user_id: uid, role: 'member', status })
  if (ins.error && ins.error.code !== '23505') throw new Error(ins.error.message)
  return status
}
/** A friendly message when the database hasn't had update 65 yet. */
export const needsUpdate = (e: unknown) => /PGRST202|Could not find the function|does not exist/i.test(String((e as Error)?.message ?? e))
  ? 'Communities need the latest database update (update 65).' : String((e as Error)?.message ?? e)
