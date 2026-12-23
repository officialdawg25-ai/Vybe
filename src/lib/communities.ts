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

/** Communities under their first topic (the category their owner chose first). Biggest category first, those without one last. */
export function byCategory<T extends { topics: string[] }>(list: T[]): { category: string; rows: T[] }[] {
  const map = new Map<string, T[]>()
  for (const c of list) { const k = c.topics?.[0] || MORE_CATEGORY; const rows = map.get(k); if (rows) rows.push(c); else map.set(k, [c]) }
  return [...map].map(([category, rows]) => ({ category, rows }))
    .sort((a, b) => Number(a.category === MORE_CATEGORY) - Number(b.category === MORE_CATEGORY) || b.rows.length - a.rows.length || a.category.localeCompare(b.category))
}
export const MORE_CATEGORY = 'More communities'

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
    case 'poll.created': return 'started a poll'
    case 'poll.closed': return `closed the poll “${d.question}”`
    case 'poll.deleted': return `removed the poll “${d.question}”`
    case 'challenge.created': return `set the challenge “${d.title}”`
    case 'challenge.deleted': return `removed the challenge “${d.title}”`
    case 'challenge.winner': return 'picked a challenge winner'
    case 'challenge.winner_removed': return 'took back a challenge win'
    case 'project.created': return `started the project “${d.title}”`
    case 'project.deleted': return `removed the project “${d.title}”`
    case 'resource.added': return `added “${d.title}” to resources`
    case 'resource.removed': return `removed “${d.title}” from resources`
    case 'showcase.added': return 'added a post to the showcase'
    case 'showcase.removed': return 'took a post out of the showcase'
    case 'mission.created': return `set the mission “${d.title}”`
    case 'mission.archived': return `ended the mission “${d.title}”`
    case 'mission.confirmed': return `confirmed ${who('user')}’s mission`
    case 'mission.declined': return `declined ${who('user')}’s mission claim`
    case 'plan.created': return `created the plan “${d.name}”`
    case 'plan.updated': return `changed the plan “${d.name}”`
    case 'plan.gifted': return `gave ${who('user')} a plan`
    case 'plan.revoked': return `took a plan back from ${who('user')}`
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

/* ---------------------------------------------------------------- Phase 4 (migration 69, update 73)
 * Polls, challenges, projects, resources, the showcase and the calendar. Reads are functions too, so who voted in a poll is
 * never sent to anyone (only counts and the caller's own choice). Every list returns null to people who aren't members. */

export interface Poll {
  id: string; question: string; options: string[]; multi: boolean; closes_at: string | null; closed: boolean; created_at: string
  by: Person; mine: boolean; counts: number[]; voters: number; my_votes: number[]
}
export interface Challenge {
  id: string; title: string; description: string; starts_at: string; ends_at: string; state: 'soon' | 'open' | 'ended'
  by: Person; can_judge: boolean; can_delete: boolean; entries: number; my_entry: string | null
  list: { post_id: string; winner: boolean; by: Person; body: string }[]
}
export type ProjectStatus = 'planning' | 'active' | 'done'
export interface Task { id: string; title: string; due_at: string | null; done: boolean; assignee: Person | null; mine: boolean }
export interface Project {
  id: string; title: string; description: string; status: ProjectStatus; due_at: string | null; created_at: string
  my_role: 'lead' | 'member' | null; can_edit: boolean; people: (Person & { lead: boolean })[]; tasks: Task[]
}
export interface Resource { id: string; title: string; description: string; url: string; category: string; pinned: boolean; created_at: string; by: Person; can_remove: boolean }
export interface Library { can_add: boolean; can_pin: boolean; items: Resource[] }
export interface Showcase { can_curate: boolean; items: { post_id: string; note: string; created_at: string }[] }
export type CalendarKind = 'event' | 'challenge_start' | 'challenge_end' | 'poll_closes' | 'project_due' | 'task_due'
export interface CalendarItem { kind: CalendarKind; id: string; title: string; at: string; place?: string | null; project?: string }

export const polls = (community: string) => rpc<Poll[] | null>('community_polls_list', { p_community: community })
export const createPoll = (community: string, p: { question: string; options: string[]; multi?: boolean; closesAt?: string | null }) =>
  rpc<string>('poll_create', { p_community: community, p_question: p.question, p_options: p.options, p_multi: p.multi ?? false, p_closes_at: p.closesAt ?? null })
export const vote = (poll: string, options: number[]) => rpc<void>('poll_vote', { p_poll: poll, p_options: options })
export const closePoll = (poll: string, remove = false) => rpc<void>('poll_close', { p_poll: poll, p_delete: remove })

export const challenges = (community: string) => rpc<Challenge[] | null>('community_challenges_list', { p_community: community })
export const createChallenge = (community: string, c: { title: string; description?: string; startsAt?: string | null; endsAt: string }) =>
  rpc<string>('challenge_create', { p_community: community, p_title: c.title, p_description: c.description ?? '', p_starts_at: c.startsAt ?? null, p_ends_at: c.endsAt })
export const enterChallenge = (challenge: string, post: string | null, enter = true) => rpc<void>('challenge_enter', { p_challenge: challenge, p_post: post, p_enter: enter })
export const setWinner = (challenge: string, post: string, on: boolean) => rpc<void>('challenge_winner', { p_challenge: challenge, p_post: post, p_on: on })
export const deleteChallenge = (challenge: string) => rpc<void>('challenge_delete', { p_challenge: challenge })

export const projects = (community: string) => rpc<Project[] | null>('community_projects_list', { p_community: community })
export const createProject = (community: string, p: { title: string; description?: string; dueAt?: string | null }) =>
  rpc<string>('project_create', { p_community: community, p_title: p.title, p_description: p.description ?? '', p_due_at: p.dueAt ?? null })
export const joinProject = (project: string, on: boolean) => rpc<void>('project_join', { p_project: project, p_join: on })
export const updateProject = (project: string, patch: { title?: string; description?: string; status?: ProjectStatus; due_at?: string | null; lead?: string; delete?: boolean }) =>
  rpc<void>('project_update', { p_project: project, p_patch: patch })
export const saveTask = (project: string, t: { id?: string | null; title?: string | null; assignee?: string | null; dueAt?: string | null; done?: boolean | null; remove?: boolean }) =>
  rpc<string>('task_save', { p_project: project, p_id: t.id ?? null, p_title: t.title ?? null, p_assignee: t.assignee ?? null, p_due_at: t.dueAt ?? null, p_done: t.done ?? null, p_delete: t.remove ?? false })

export const resources = (community: string) => rpc<Library | null>('community_resources_list', { p_community: community })
export const addResource = (community: string, r: { title: string; url: string; category?: string; description?: string }) =>
  rpc<string>('resource_save', { p_community: community, p_title: r.title, p_url: r.url, p_category: r.category ?? 'General', p_description: r.description ?? '' })
export const changeResource = (id: string, o: { pin?: boolean; remove?: boolean }) => rpc<void>('resource_change', { p_resource: id, p_pin: o.pin ?? null, p_delete: o.remove ?? false })

export const showcase = (community: string) => rpc<Showcase | null>('community_showcase_list', { p_community: community })
export const setShowcase = (post: string, on: boolean, note = '') => rpc<void>('showcase_set', { p_post: post, p_on: on, p_note: note })

export const calendar = (community: string, from: Date, to: Date) =>
  rpc<CalendarItem[] | null>('community_calendar', { p_community: community, p_from: from.toISOString(), p_to: to.toISOString() })

/** Poll share per option, as whole percentages of voters (multi-choice polls can add up past 100). */
export const pollShare = (p: Pick<Poll, 'counts' | 'voters'>) => p.counts.map(c => (p.voters ? Math.round((c / p.voters) * 100) : 0))
/** Calendar items grouped by local day (YYYY-MM-DD), in time order. */
export function byDay(items: CalendarItem[]): [string, CalendarItem[]][] {
  const m = new Map<string, CalendarItem[]>()
  for (const i of [...items].sort((a, b) => a.at.localeCompare(b.at))) {
    const d = new Date(i.at); const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    m.set(k, [...(m.get(k) ?? []), i])
  }
  return [...m.entries()]
}
/** True for a well-formed https link (the database refuses anything else). */
export const isHttps = (u: string) => /^https:\/\/[^\s/$.?#][^\s]*$/i.test(u.trim())

/* ---------------------------------------------------------------- Phases 5, 6 and 8 (migration 71, update 75) */

export type MissionKind = 'posts' | 'comments' | 'event_going' | 'challenge_entry' | 'poll_votes' | 'tasks_done' | 'custom'
export const MISSION_KINDS: { id: MissionKind; label: string; unit: string }[] = [
  { id: 'posts', label: 'Post in the community', unit: 'posts' },
  { id: 'comments', label: 'Comment on posts', unit: 'comments' },
  { id: 'event_going', label: 'Go to events', unit: 'events' },
  { id: 'challenge_entry', label: 'Enter challenges', unit: 'entries' },
  { id: 'poll_votes', label: 'Vote in polls', unit: 'polls' },
  { id: 'tasks_done', label: 'Finish project tasks', unit: 'tasks' },
  { id: 'custom', label: 'Something else (a moderator confirms it)', unit: 'confirmed' },
]
export interface Mission {
  id: string; title: string; description: string; kind: MissionKind; target: number; badge: string; starts_at: string; ends_at: string
  state: 'soon' | 'open' | 'ended'; by: Person; can_manage: boolean; mine: number; my_claim: 'pending' | 'approved' | 'declined' | null; completed: number
  claims: { user: Person; note: string; created_at: string }[] | null
}
export interface Missions { can_set: boolean; items: Mission[]; my_badges: string[] }
export const missions = (community: string) => rpc<Missions | null>('community_missions_list', { p_community: community })
export const createMission = (community: string, m: { title: string; kind: MissionKind; target: number; endsAt: string; description?: string; badge?: string; startsAt?: string | null }) =>
  rpc<string>('mission_create', { p_community: community, p_title: m.title, p_kind: m.kind, p_target: m.target, p_ends_at: m.endsAt, p_description: m.description ?? '', p_badge: m.badge ?? '', p_starts_at: m.startsAt ?? null })
export const endMission = (id: string) => rpc<void>('mission_archive', { p_mission: id })
export const claimMission = (id: string, note: string) => rpc<void>('mission_claim', { p_mission: id, p_note: note })
export const reviewMission = (id: string, user: string, approve: boolean) => rpc<void>('mission_review', { p_mission: id, p_user: user, p_approve: approve })

export interface Insights {
  days: number; members: number; joined: number; left: number; pending: number; posts: number; posts_before: number; comments: number; reactions: number; active: number
  daily: { day: string; posts: number; comments: number }[]; hours: { hour: number; posts: number }[]
  top: (Person & { posts: number; comments: number })[]; spaces: { id: string; name: string; posts: number }[]
  events: { upcoming: number; going: number }; together: { poll_votes: number; challenge_entries: number; tasks_done: number }
}
export const insights = (community: string, days = 28) => rpc<Insights | null>('community_insights', { p_community: community, p_days: days })

export type PlanStatus = 'draft' | 'submitted' | 'approved' | 'declined' | 'retired'
export interface CommunityPlan {
  id: string; name: string; description: string; price_cents: number; currency: string; period_days: 30 | 90 | 365; benefits: string[]; status: PlanStatus; on_sale: boolean
  review_note: string | null; spaces: { id: string; name: string }[]; mine: { source: 'gift' | 'payment'; ends_at: string | null } | null
  holders: (Person & { source: 'gift' | 'payment'; ends_at: string | null })[] | null
}
export const communityPlans = (community: string) => rpc<{ can_edit: boolean; items: CommunityPlan[] } | null>('community_plans_list', { p_community: community })
export const savePlan = (community: string, id: string | null, patch: Partial<{ name: string; description: string; price_cents: number; period_days: number; benefits: string[]; space_ids: string[]; status: 'submitted' | 'retired' }>) =>
  rpc<string>('community_plan_save', { p_community: community, p_plan: id, p_patch: patch })
export const giftPlan = (plan: string, user: string, days: number | null) => rpc<void>('community_plan_gift', { p_plan: plan, p_user: user, p_days: days })
export const revokePlan = (plan: string, user: string) => rpc<void>('community_plan_revoke', { p_plan: plan, p_user: user })
export const planQueue = () => rpc<(Pick<CommunityPlan, 'id' | 'name' | 'description' | 'price_cents' | 'currency' | 'period_days' | 'benefits'> & { updated_at: string; community: { id: string; name: string } })[] | null>('community_plans_review_queue')
export const plansForSale = () => rpc<(Pick<CommunityPlan, 'id' | 'name' | 'description' | 'price_cents' | 'currency' | 'period_days' | 'benefits' | 'on_sale'> & { updated_at: string; community: { id: string; name: string } })[] | null>('community_plans_for_sale')
export const setOnSale = (plan: string, on: boolean) => rpc<void>('community_plan_set_on_sale', { p_plan: plan, p_on: on })
export const reviewPlan = (plan: string, approve: boolean, note: string | null) => rpc<void>('community_plan_review', { p_plan: plan, p_approve: approve, p_note: note })

/** "R49 / 30 days" (amounts are whole cents; ZAR shows as R). */
export function planPrice(p: Pick<CommunityPlan, 'price_cents' | 'currency' | 'period_days'>) {
  const amount = (p.price_cents / 100).toLocaleString('en-ZA', { minimumFractionDigits: p.price_cents % 100 ? 2 : 0, maximumFractionDigits: 2 })
  return `${p.currency === 'ZAR' ? 'R' : `${p.currency} `}${amount} / ${p.period_days} days`
}
/** Percentage change from the previous period, or null when there was nothing to compare with. */
export const change = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 100) : null)
