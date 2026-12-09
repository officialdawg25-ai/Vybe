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
