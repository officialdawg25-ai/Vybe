import { supabase } from './supabase'

/** The five kinds of plan. Stored in events.plan_kind (migration 84); existing plans are "experience". */
export type PlanKind = 'spontaneous' | 'experience' | 'open_invite' | 'mission' | 'gathering'
export const PLAN_KINDS: { id: PlanKind; label: string; text: string }[] = [
  { id: 'spontaneous', label: 'Spontaneous VYBE', text: 'Something now or soon, with whoever is free' },
  { id: 'experience', label: 'Experience', text: 'A planned outing, show or trip' },
  { id: 'open_invite', label: 'Open invite', text: 'Anyone who fits is welcome to join' },
  { id: 'mission', label: 'Mission', text: 'A goal you reach together, like a hike or a clean-up' },
  { id: 'gathering', label: 'Community gathering', text: 'For a community or club' },
]
export const kindLabel = (k?: string | null) => PLAN_KINDS.find(x => x.id === k)?.label ?? 'Experience'

/** The lifecycle, worked out on the server from real records for the viewer (plan_stage). Never a percentage. */
export const STAGES = ['discover', 'interest', 'coordinate', 'commit', 'prepare', 'experience', 'remember', 'continue'] as const
export type Stage = typeof STAGES[number] | 'cancelled'
export const STAGE_TEXT: Record<Stage, [string, string]> = {
  discover: ['Discover', 'Have a look and say if you’re in.'],
  interest: ['Interested', 'Say you’re going to help plan it.'],
  coordinate: ['Coordinate', 'Decisions are open. Add your vote.'],
  commit: ['Committed', 'You’re in. Nothing is waiting on you.'],
  prepare: ['Prepare', 'It’s soon. Check your tasks and what to bring.'],
  experience: ['Happening', 'Enjoy it.'],
  remember: ['Remember', 'Add your photos and moments to the shared memory.'],
  continue: ['Continue', 'The memory is out. Plan the next one?'],
  cancelled: ['Cancelled', 'This plan was cancelled.'],
}

export type PulseOption = { id: string; label: string; votes: number }
export type PulseDecision = { id: string; question: string; closes_at: string | null; closed_at: string | null; chosen: string | null; mine: boolean; my_vote: string | null; voters: number; options: PulseOption[] }
export type PulsePerson = { id: string; username: string; display_name: string | null; avatar_path: string | null }
export type PulseTask = { id: string; title: string; due_at: string | null; done_at: string | null; mine: boolean; assignee: PulsePerson | null }
export type PulseCost = { id: string; label: string; amount_cents: number; per: 'total' | 'person'; mine: boolean }
export type Pulse = {
  role: 'host' | 'going' | 'maybe' | 'invited' | null; stage: Stage | null; enabled: boolean; can_edit?: boolean; going?: number
  decisions?: PulseDecision[]; tasks?: PulseTask[]; costs?: PulseCost[]
  cost_total_cents?: number; cost_per_person_cents?: number; estimate_each_cents?: number | null
}

const call = async <T>(fn: string, args: Record<string, unknown>) => {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}
export const loadPulse = (event: string) => call<Pulse>('plan_pulse', { p_event: event })
export const addDecision = (event: string, question: string, options: string[], closesAt: string | null) =>
  call<string>('plan_decision_add', { p_event: event, p_question: question, p_options: options, p_closes_at: closesAt })
export const vote = (decision: string, option: string | null) => call<null>('plan_vote', { p_decision: decision, p_option: option })
export const closeDecision = (decision: string, option: string | null = null) => call<string | null>('plan_decision_close', { p_decision: decision, p_option: option })
export const addTask = (event: string, title: string, dueAt: string | null, assignee: string | null = null) =>
  call<string>('plan_task_add', { p_event: event, p_title: title, p_due_at: dueAt, p_assignee: assignee })
export const setTask = (task: string, action: 'claim' | 'unclaim' | 'done' | 'undo' | 'delete') => call<null>('plan_task_set', { p_task: task, p_action: action })
export const addCost = (event: string, label: string, cents: number, per: 'total' | 'person') =>
  call<string>('plan_cost_add', { p_event: event, p_label: label, p_amount_cents: cents, p_per: per })
export const deleteCost = (cost: string) => call<null>('plan_cost_delete', { p_cost: cost })

/** VYBE NEXT: ranked on the server by rules (no AI). Each item expires by itself. */
export type NextKind = 'vote' | 'task' | 'prepare' | 'invite' | 'poll' | 'recap' | 'continue'
export type NextItem = { key: string; kind: NextKind; title: string; context: string | null; href: string; at: string | null }
export const loadNext = async (limit = 5): Promise<NextItem[]> => {
  const { data, error } = await supabase.rpc('vybe_next', { p_limit: limit })
  if (error) throw error
  return Array.isArray(data) ? (data as NextItem[]) : []
}
export const dismissNext = (key: string, snoozeHours: number | null) => call<null>('next_dismiss', { p_key: key, p_snooze_hours: snoozeHours })
export const NEXT_VERB: Record<NextKind, string> = {
  vote: 'Vote', task: 'Your task', prepare: 'Coming up', invite: 'You’re invited', poll: 'Poll closing', recap: 'Add to the memory',
  continue: 'Still thinking about it?',
}

/** Rand amounts for cost notes. */
export const rands = (cents: number) => `R${(cents / 100).toLocaleString('en-ZA', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
/** "in 3 hours", "tomorrow", "in 5 days": the plain deadline text. */
export function until(iso: string | null, now = Date.now()): string {
  if (!iso) return ''
  const ms = new Date(iso).getTime() - now
  if (ms <= 0) return 'now'
  const h = ms / 36e5
  if (h < 1) return `in ${Math.max(1, Math.round(ms / 6e4))} min`
  if (h < 24) return `in ${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}`
  const d = Math.round(h / 24)
  return d === 1 ? 'tomorrow' : `in ${d} days`
}
