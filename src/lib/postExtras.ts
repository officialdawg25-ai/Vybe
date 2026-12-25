import { useEffect, useState } from 'react'
import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/**
 * Home innovations (migration 78), read through one server call for every card on screen: polls with their results,
 * ripples ("inspired by"), updates to a post's story, the Time Capsule date and the Reaction Spectrum. The server returns
 * only posts the viewer may see; a poll's counts arrive only once the viewer has voted, it has closed, or it is theirs.
 */
export const POLL_KINDS = {
  poll: { label: 'Poll', hint: 'Ask a question, people pick an answer.' },
  choose: { label: 'VYBE Choose', hint: 'Let people pick what you do next. Voters follow the story.' },
  prediction: { label: 'Prediction', hint: 'People guess, you reveal the outcome when it closes.' },
  quiz: { label: 'Quiz', hint: 'One right answer, shown after someone plays.' },
} as const
export type PollKind = keyof typeof POLL_KINDS
export interface PollDraft { kind: PollKind; question: string; options: string[]; closes_at: string }

export const REACTIONS = [
  ['like', '👍', 'Like'], ['love', '❤️', 'Love'], ['laugh', '😂', 'Haha'], ['wow', '😮', 'Wow'],
  ['inspired', '💡', 'Inspired'], ['relatable', '🙋', 'Relatable'], ['respect', '🙌', 'Respect'], ['curious', '🤔', 'Curious'],
  ['support', '🤝', 'Support'], ['mind_blown', '🤯', 'Mind blown'], ['made_my_day', '☀️', 'Made my day'],
  // migration 83: offered when they fit the post (lib/reactionContext)
  ['fire', '🔥', 'Fire'], ['congrats', '🎉', 'Congrats'], ['beautiful', '😍', 'Beautiful'], ['hugs', '🫂', 'Sending hugs'],
  ['vibing', '🎶', 'Vibing'], ['count_me_in', '✋', 'Count me in'],
] as const
export type ReactionKind = typeof REACTIONS[number][0]
export const reactionOf = (k: string | null | undefined) => REACTIONS.find(r => r[0] === k) ?? null

export interface PollState {
  kind: PollKind; question: string; options: string[]; closes_at: string; closed: boolean; voters: number
  mine?: number; counts?: number[]; answer?: number; ready: boolean
}
export interface Extras {
  reactions?: Partial<Record<ReactionKind, number>>; my_reaction?: ReactionKind
  poll?: PollState
  ripple_of?: { id: string; username: string; display_name: string | null } | { unavailable: true }
  ripples?: number; allow_ripples?: boolean
  follow_up_of?: { id: string; number: number; excerpt: string; available: boolean }
  updates?: number; following?: boolean; release_at?: string
  // migration 80
  ideas?: { open: boolean; count: number; chosen?: string }
  goal?: Goal
  collaborators?: Person[]; my_collab?: 'invited' | 'accepted'
  friends?: { people: (Person & { avatar_path: string | null; did: 'reacted' | 'idea' | 'rippled' })[]; total: number }
  // migration 82
  opportunity?: { id: string; title: string; kind: string; org?: string; deadline?: string; open: boolean; applied: boolean }
  challenge?: { id: string; title: string; community_id: string; ends_at: string; open: boolean; winner: boolean; entries: number }
}
export interface Person { id: string; username: string; display_name: string | null }
export type GoalMetric = 'ideas' | 'votes' | 'ripples' | 'reactions'
export interface Goal { metric: GoalMetric; target: number; count: number; reached_at?: string }
export interface Idea { id: string; body: string; votes: number; mine_voted: boolean; pending: boolean; chosen: boolean; author: Person & { avatar_path: string | null } }

const cache = new Map<string, Extras>()
const subs = new Map<string, Set<(e: Extras | undefined) => void>>()
let queue = new Set<string>(), timer: ReturnType<typeof setTimeout> | null = null, missing = false

const emit = (id: string) => subs.get(id)?.forEach(f => f(cache.get(id)))
export const setExtras = (id: string, e: Extras) => { cache.set(id, e); emit(id) }

async function flush() {
  timer = null
  const ids = [...queue]; queue = new Set()
  for (let i = 0; i < ids.length; i += 60) {
    const part = ids.slice(i, i + 60)
    const { data, error } = await supabase.rpc('post_extras', { p_ids: part })
    if (error) { if (isMissingSchema(error)) missing = true; continue }
    const got = (data ?? {}) as Record<string, Extras>
    part.forEach(id => { cache.set(id, got[id] ?? {}); emit(id) })
  }
}
/** Ask for a post's extras; cards that mount together share one call. */
export function loadExtras(id: string, force = false) {
  if (missing || (!force && cache.has(id))) return
  queue.add(id)
  timer ??= setTimeout(() => void flush(), 30)
}
/** A post was removed or restored: counts on other posts (ripples, follow-ups) are asked for again. */
export function refreshExtras() { for (const id of cache.keys()) loadExtras(id, true) }
export function useExtras(id: string): Extras | undefined {
  const [e, setE] = useState(() => cache.get(id))
  useEffect(() => {
    const set = subs.get(id) ?? new Set(); subs.set(id, set); set.add(setE)
    setE(cache.get(id)); loadExtras(id)
    return () => { set.delete(setE) }
  }, [id])
  return e
}

export async function vote(id: string, option: number) {
  const { data, error } = await supabase.rpc('post_poll_vote', { p_post: id, p_option: option })
  if (error) throw error
  if (data) setExtras(id, data as Extras)
}
export async function setAnswer(id: string, answer: number) {
  const { error } = await supabase.rpc('post_poll_answer', { p_post: id, p_answer: answer })
  if (error) throw error
  loadExtras(id, true)
}
export async function followStory(uid: string, id: string, on: boolean) {
  const { error } = on ? await supabase.from('post_follows').insert({ post_id: id }) : await supabase.from('post_follows').delete().eq('post_id', id).eq('user_id', uid)
  if (error && error.code !== '23505') throw error
  setExtras(id, { ...cache.get(id), following: on })
}
/** Ripples of a post, or the updates to it, that the viewer may see (newest ripples first; updates in order). */
export async function chain(id: string, kind: 'ripples' | 'updates'): Promise<string[]> {
  const { data, error } = await supabase.rpc('post_chain', { p_post: id, p_kind: kind })
  if (error) throw error
  return ((data ?? []) as (string | { post_chain: string })[]).map(r => (typeof r === 'string' ? r : r.post_chain))
}

/** Checks a poll before it is posted, mirroring public.poll_ok. Returns why it can't be posted, or null. */
export function pollProblem(p: PollDraft | null): string | null {
  if (!p) return null
  if (p.question.trim().length < 3) return 'Write the question for your poll.'
  const opts = p.options.map(o => o.trim()).filter(Boolean)
  if (opts.length < 2) return 'A poll needs at least two answers.'
  if (opts.some(o => o.length > 80)) return 'Keep each answer under 80 characters.'
  if (new Set(opts.map(o => o.toLowerCase())).size !== opts.length) return 'Two answers are the same.'
  return null
}
export const pollRow = (p: PollDraft) => ({ kind: p.kind, question: p.question.trim(), options: p.options.map(o => o.trim()).filter(Boolean), closes_at: p.closes_at })

export function timeLeft(iso: string, now = Date.now()) {
  const ms = new Date(iso).getTime() - now
  if (ms <= 0) return 'Closed'
  const m = Math.round(ms / 60000), h = Math.round(ms / 3600000), d = Math.round(ms / 86400000)
  return m < 60 ? `${m} min left` : h < 48 ? `${h} h left` : `${d} days left`
}

// ---------------------------------------------------------------- migration 80: ideas, goals, collaborators, friends
export const GOAL_METRICS: Record<GoalMetric, { one: string; many: string }> = {
  ideas: { one: 'person with an idea', many: 'people with ideas' }, votes: { one: 'vote', many: 'votes' },
  ripples: { one: 'ripple', many: 'ripples' }, reactions: { one: 'reaction', many: 'reactions' },
}
/** "12 of 50 votes" or "Goal reached: 50 votes". Counts come only from the server (real, distinct, published records). */
export function goalText(g: Goal) {
  const unit = g.target === 1 ? GOAL_METRICS[g.metric].one : GOAL_METRICS[g.metric].many
  return g.reached_at ? `Goal reached: ${g.target.toLocaleString()} ${unit}` : `${Math.min(g.count, g.target).toLocaleString()} of ${g.target.toLocaleString()} ${unit}`
}
/** Mirrors public.goal_ok and the rules at posting. */
export function goalProblem(g: { metric: GoalMetric; target: number } | null, has: { ideas: boolean; poll: boolean; ripples: boolean }) {
  if (!g) return null
  if (!Number.isInteger(g.target) || g.target < 3 || g.target > 100000) return 'A goal is a whole number from 3 to 100,000.'
  if (g.metric === 'ideas' && !has.ideas) return 'An ideas goal needs the post to ask for ideas.'
  if (g.metric === 'votes' && !has.poll) return 'A votes goal needs a poll.'
  if (g.metric === 'ripples' && !has.ripples) return 'A ripples goal needs ripples turned on.'
  return null
}
const DID = { reacted: 'reacted', idea: 'added an idea', rippled: 'rippled this' } as const
/** "Thandi reacted", "Thandi and Sipho reacted", "Thandi and 3 other friends …" (only friends who share activity). */
export function friendsText(f: NonNullable<Extras['friends']>) {
  const first = f.people[0]; if (!first) return ''
  const n = (p: Person) => p.display_name || p.username
  const did = DID[first.did]
  if (f.total === 1) return `${n(first)} ${did}`
  if (f.total === 2 && f.people[1]) return `${n(first)} and ${n(f.people[1])} ${f.people.every(p => p.did === first.did) ? did : 'were here'}`
  return `${n(first)} and ${f.total - 1} other friends were here`
}

export async function postIdeas(id: string): Promise<Idea[]> {
  const { data, error } = await supabase.rpc('post_ideas', { p_post: id })
  if (error) throw error
  return (data ?? []) as Idea[]
}
export async function addIdea(uid: string, id: string, body: string) {
  const { error } = await supabase.from('comments').insert({ post_id: id, author: uid, body: body.trim(), is_idea: true })
  if (error) throw error
  loadExtras(id, true)
}
export async function voteIdea(uid: string, comment: string, on: boolean) {
  const { error } = on ? await supabase.from('comment_reactions').insert({ comment_id: comment, user_id: uid }) : await supabase.from('comment_reactions').delete().eq('comment_id', comment).eq('user_id', uid)
  if (error && error.code !== '23505') throw error
}
export async function chooseIdea(id: string, comment: string) {
  const { error } = await supabase.rpc('post_choose_idea', { p_post: id, p_comment: comment })
  if (error) throw error
  loadExtras(id, true)
}
export async function collab(action: 'invite' | 'remove', id: string, user: string): Promise<void>
export async function collab(action: 'accept' | 'decline' | 'leave', id: string): Promise<void>
export async function collab(action: 'invite' | 'remove' | 'accept' | 'decline' | 'leave', id: string, user?: string) {
  const { error } = action === 'invite' ? await supabase.rpc('post_collab_invite', { p_post: id, p_user: user })
    : action === 'remove' ? await supabase.rpc('post_collab_remove', { p_post: id, p_user: user })
    : action === 'leave' ? await supabase.rpc('post_collab_leave', { p_post: id })
    : await supabase.rpc('post_collab_respond', { p_post: id, p_accept: action === 'accept' })
  if (error) throw error
  loadExtras(id, true)
}
/** Who is invited or collaborating (the author sees invitations too; RLS decides). */
export async function collaborators(id: string): Promise<{ user_id: string; status: 'invited' | 'accepted' }[]> {
  const { data, error } = await supabase.from('post_collaborators').select('user_id,status').eq('post_id', id)
  if (error) throw error
  return (data ?? []) as { user_id: string; status: 'invited' | 'accepted' }[]
}
/** Something different (Unexpected Discovery): a few published public posts from outside the reader's circle. */
export async function surprise(limit = 8): Promise<string[]> {
  const { data, error } = await supabase.rpc('discovery_surprise', { p_limit: limit })
  if (error) { if (isMissingSchema(error)) return []; throw error }
  return ((data ?? []) as (string | { discovery_surprise: string })[]).map(r => (typeof r === 'string' ? r : r.discovery_surprise))
}

// ---------------------------------------------------------------- why am I seeing this (migration 82)
export type WhyReason = { kind: 'yours' | 'friend' | 'following' | 'following_org' | 'community' | 'collaborator_friend' | 'you_react' | 'near' | 'popular' | 'discovery'; name?: string; count?: number }
/** Why a post is in the reader's feed, from real relationships only (the server checks the reader can see the post). */
export async function postWhy(id: string): Promise<WhyReason[]> {
  const { data, error } = await supabase.rpc('post_why', { p_post: id })
  if (error) throw new Error(error.message)
  return (data as WhyReason[]) ?? []
}
export function whyText(r: WhyReason): string {
  switch (r.kind) {
    case 'yours': return 'This is your post.'
    case 'friend': return 'You and the author are friends.'
    case 'following': return 'You follow the author.'
    case 'following_org': return `You follow ${r.name ?? 'this page'}.`
    case 'community': return `It was posted in ${r.name ?? 'a community'} you belong to.`
    case 'collaborator_friend': return 'A friend of yours collaborated on it.'
    case 'you_react': return `You have reacted to ${r.count ?? 'several'} of this person’s posts recently.`
    case 'near': return 'The author is in the same city as you.'
    case 'popular': return 'It is popular right now with people who can see it.'
    default: return 'It is a suggestion from outside your circle. VYBE shows a few of these so your feed is not only people you already know.'
  }
}

/** Open opportunities the member may attach to a post: their own, or their organisations' (the server checks again). */
export async function myOpportunities(uid: string): Promise<{ id: string; title: string }[]> {
  const orgs = await supabase.from('organization_members').select('organization_id').eq('user_id', uid).eq('status', 'active')
  const ids = (orgs.data ?? []).map(r => (r as { organization_id: string }).organization_id).filter(x => /^[0-9a-f-]{36}$/.test(x))
  const who = ids.length ? `created_by.eq.${uid},organization_id.in.(${ids.join(',')})` : `created_by.eq.${uid}`
  const { data, error } = await supabase.from('opportunities').select('id, title').eq('status', 'open').in('visibility', ['public', 'unlisted']).or(who).order('created_at', { ascending: false }).limit(30)
  if (error) throw new Error(error.message)
  return (data ?? []) as { id: string; title: string }[]
}
