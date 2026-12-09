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
}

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
