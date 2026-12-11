import { supabase } from './supabase'

/** The vybe-intelligence Worker. Only it calls Workers AI; it accounts every request in the database first. */
export const AI_URL = ((import.meta.env.VITE_AI_URL as string | undefined) ?? 'https://vybe-intelligence.officialdawg25.workers.dev').replace(/\/$/, '')

export type WriteAction = 'rewrite' | 'shorten' | 'fix' | 'warmer' | 'clearer'
export type WriteContext = 'post' | 'bio' | 'event' | 'comment' | 'community'

export const WRITE_ACTIONS: { id: WriteAction; label: string }[] = [
  { id: 'fix', label: 'Fix spelling & grammar' },
  { id: 'clearer', label: 'Make it clearer' },
  { id: 'shorten', label: 'Make it shorter' },
  { id: 'warmer', label: 'Make it warmer' },
  { id: 'rewrite', label: 'Rewrite' },
]

export interface AiStatus {
  enabled: boolean
  features: Record<string, { enabled: boolean; cost: number }>
  daily: number; used_today: number; saved: number; saved_cap: number; available: number
  plan_credits?: { per_30_days: number; left: number; neurons_left: number; neurons_per_credit: number }
  resting: boolean; resets_at: string
}

export async function aiStatus(): Promise<AiStatus> {
  const { data, error } = await supabase.rpc('ai_status')
  if (error) throw new Error(error.message)
  return data as AiStatus
}

export class AiRefused extends Error {
  constructor(public code: string, message: string, public available?: number) { super(message) }
}

const idem = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '')

/** Ask for an edit of the member's own draft. Throws AiRefused with a member-facing message when it can't. */
export async function writeHelp(text: string, action: WriteAction, context: WriteContext): Promise<{ text: string; neurons: number | null }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new AiRefused('sign_in', 'Sign in to use writing help.')
  let res: Response
  try {
    res = await fetch(`${AI_URL}/v1/expression`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, action, context, idem: idem() }),
    })
  } catch {
    throw new AiRefused('offline', 'Writing help couldn’t be reached. Check your connection.')
  }
  const body = await res.json().catch(() => ({})) as { text?: string; neurons?: number | null; error?: string; message?: string; available?: number }
  if (!res.ok || !body.text) {
    const msg = body.message ?? (body.error === 'too_long' ? 'That’s too long for writing help (1,500 characters at most).' : 'Writing help couldn’t finish that. Try again.')
    throw new AiRefused(body.error ?? 'error', msg, body.available)
  }
  return { text: body.text, neurons: body.neurons ?? null }
}

/** "≈ N more" uses left, from the feature's worst-case cost (real use is usually lower). */
export function usesLeft(s: AiStatus, feature = 'expression') {
  const cost = s.features[feature]?.cost ?? 0
  return cost > 0 ? Math.floor(s.available / cost) : 0
}

/** Uses left from a Studio plan's AI credits (paid from VYBE's credit bank once free help runs out). */
export function planUsesLeft(s: AiStatus, feature = 'expression') {
  const cost = s.features[feature]?.cost ?? 0
  return cost > 0 && s.plan_credits ? Math.floor(s.plan_credits.neurons_left / cost) : 0
}

// ---------------------------------------------------------------- Phases 3–7: drafting helpers
export type AssistTask = 'recap_story' | 'community_rules' | 'community_welcome' | 'community_digest'
  | 'opportunity_brief' | 'opportunity_cover' | 'artist_bio' | 'artist_release' | 'report_triage' | 'conversation_highlights'
export const TASK_FEATURE: Record<AssistTask, string> = {
  recap_story: 'recap_director', community_rules: 'community_assist', community_welcome: 'community_assist', community_digest: 'community_assist',
  opportunity_brief: 'opportunity_assist', opportunity_cover: 'opportunity_assist', artist_bio: 'artist_assist', artist_release: 'artist_assist',
  report_triage: 'report_triage', conversation_highlights: 'conversation_highlights',
}
/** AI highlights of a conversation: every point cites the comments it comes from (the Worker drops any that don't). */
export interface Highlights { overview: string; points: { text: string; ids: string[] }[] }
export interface RecapDraft { title: string; story_note: string; chapters: string[] }
export interface Triage { label: string; priority: 'low' | 'normal' | 'high' }

async function post<T>(path: string, payload: Record<string, unknown>): Promise<T & { neurons?: number | null }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new AiRefused('sign_in', 'Sign in to use VYBE Intelligence.')
  let res: Response
  try {
    res = await fetch(`${AI_URL}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, idem: idem() }),
    })
  } catch {
    throw new AiRefused('offline', 'VYBE Intelligence couldn’t be reached. Check your connection.')
  }
  const body = await res.json().catch(() => ({})) as T & { error?: string; message?: string; available?: number; neurons?: number | null }
  if (!res.ok) {
    const msg = body.message ?? (body.error === 'too_long' ? 'That’s too long (2,000 characters at most).'
      : body.error === 'empty' ? 'Add a few notes first.' : 'VYBE Intelligence couldn’t finish that. Try again.')
    throw new AiRefused(body.error ?? 'error', msg, body.available)
  }
  return body
}

/** Draft text for a task. Nothing is saved or published: the member reviews and uses (or edits) the draft. */
export async function assist(task: 'recap_story', id: string, notes?: string): Promise<RecapDraft>
export async function assist(task: 'report_triage', id: string): Promise<Triage>
export async function assist(task: 'conversation_highlights', id: string): Promise<Highlights>
export async function assist(task: AssistTask, id?: string | null, notes?: string): Promise<string>
export async function assist(task: AssistTask, id?: string | null, notes?: string): Promise<unknown> {
  const r = await post<{ value: unknown }>('/v1/assist', { task, id: id ?? undefined, notes: notes ?? '' })
  if (r.value == null || r.value === '') throw new AiRefused('model', 'VYBE Intelligence couldn’t finish that. Try again.')
  return r.value
}

/** One batch of Discover matching (admin only; paid from the credit bank). */
export async function embedBatch(): Promise<{ stored: number; left: number; done: number }> {
  return post('/v1/embed', {})
}

/** Ids picked for the member from their own profile's embedding; null when they have none yet (use the usual rules). */
export async function discoverMatches(kind: 'profile' | 'community' | 'opportunity', limit = 12): Promise<{ id: string; score: number }[] | null> {
  const { data, error } = await supabase.rpc('discover_matches', { p_kind: kind, p_limit: limit })
  if (error) return null
  return (data as { id: string; score: number }[] | null) ?? null
}

/**
 * Ask for a new post or comment to be checked now (Trust & Safety). Fire and forget: the database decides whether it is
 * waiting at all, and the Worker's one-minute sweep checks anything this misses. Never blocks or fails a post.
 */
export function screenNow(id: string | null | undefined) {
  if (!id) return
  void (async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) return
      await fetch(`${AI_URL}/v1/screen`, { method: 'POST', keepalive: true, headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    } catch { /* the sweep catches it */ }
  })()
}
