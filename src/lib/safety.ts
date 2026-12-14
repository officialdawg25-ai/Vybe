// Trust & Safety (migration 76). Every rule is enforced by the database; these are thin, typed calls.
import { supabase } from './supabase'

export type ModState = 'pending' | 'published' | 'limited' | 'removed'
export type ItemAction = 'publish' | 'limit' | 'remove' | 'restore' | 'dismiss' | 'escalate'
export type AccountAction = 'warn' | 'limit_posting' | 'suspend'

/** Reason codes a moderator picks from; the member sees the label. */
export const REASONS: Record<string, string> = {
  spam: 'Spam or fake engagement',
  scam: 'Scam or fraud',
  harassment: 'Bullying or harassment',
  hate: 'Hate or discrimination',
  violence: 'Violence or threats',
  sexual: 'Sexual content',
  child_safety: 'Child safety',
  self_harm: 'Self-harm or suicide',
  dangerous: 'Dangerous goods or acts',
  privacy: 'Sharing private information',
  impersonation: 'Impersonation',
  intellectual_property: 'Someone else’s work',
  misinformation: 'Harmful false information',
  other: 'Other',
  // set by the system
  automatic_check: 'Flagged by the automatic check',
  many_reports: 'Many people reported this',
  reported: 'Removed after a report',
  check_passed: 'Passed the check',
  appeal_upheld: 'Restored after your appeal',
}
export const reasonLabel = (code: string) => REASONS[code] ?? code.replace(/_/g, ' ')
export const MOD_REASONS = Object.keys(REASONS).slice(0, 14)

export const ACTION_LABEL: Record<string, string> = {
  remove: 'Removed', limit: 'Limited', restore: 'Restored', publish: 'Published', dismiss: 'No action', escalate: 'Escalated',
  warn: 'Warning', limit_posting: 'Posting paused', suspend: 'Account suspended', lift: 'Restriction lifted',
}

export interface CaseRow {
  id: string; entity_type: string; entity_id: string; status: 'open' | 'closed'; priority: 'low' | 'normal' | 'high' | 'critical'
  reason: 'scan_flag' | 'scan_failed' | 'report' | 'appeal' | 'staff'; reports: number; legal_hold: boolean; created_at: string
  user: { id: string; username: string | null; display_name: string | null; restriction: string | null; past: number } | null
  content: { text: string | null; state?: ModState; media_path?: string | null; media_type?: string | null; media?: { path: string; type: string }[]; post_id?: string; audio_path?: string | null; video_path?: string | null } | null
  signals: { source: string; model: string; verdict: string; categories: string[]; at: string }[]
  report_reasons: string[]
  history: { action: string; reason: string; note: string; auto: boolean; at: string }[]
}
export interface AppealRow {
  appeal: string; body: string; created_at: string; decision: string; action: string; reason: string; note: string; decided_at: string
  decided_by_me: boolean; entity_type: string; entity_id: string
  user: { id: string; username: string | null; display_name: string | null }
  content: CaseRow['content']
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

export const modQueue = (tab: 'open' | 'closed' | 'held') => rpc<CaseRow[]>('mod_queue', { p_tab: tab, p_limit: 100 })
export const appealQueue = () => rpc<AppealRow[]>('mod_queue', { p_tab: 'appeals', p_limit: 100 })
export const modDecide = (c: string, action: ItemAction, reason: string, note: string, account?: AccountAction | null, days?: number | null, hold?: boolean | null) =>
  rpc<{ decision: string; restriction: string | null }>('mod_decide', { p_case: c, p_action: action, p_reason: reason, p_note: note, p_account: account ?? null, p_days: days ?? null, p_hold: hold ?? null })
export const appealDecide = (a: string, overturn: boolean, response: string) => rpc<void>('mod_appeal_decide', { p_appeal: a, p_overturn: overturn, p_response: response })
export const liftRestriction = (r: string, note: string) => rpc<void>('mod_lift', { p_restriction: r, p_note: note })

export interface SafetySettings {
  screen_new: boolean; legal_contact: string; report_limit: number; max_attempts: number; media_block: number; media_review: number; updated_at: string
  /** Migration 79: screening past the free daily Neurons may use banked credits (undefined before that update). */
  bank_overflow?: boolean; bank_overflow_max?: number
}
export async function safetySettings(): Promise<SafetySettings | null> {
  const { data, error } = await supabase.from('safety_settings').select('*').maybeSingle()
  if (error) throw error
  return data as SafetySettings | null
}
/** What screening has drawn from the credit bank (staff only; null before update 85). */
export interface SafetyBank { balance: number; today: number; last_30_days: number; free_daily: number }
export async function safetyBank(): Promise<SafetyBank | null> {
  const { data, error } = await supabase.rpc('safety_bank')
  if (error) return null
  return data as SafetyBank | null
}
export const setSafetySettings = (p: Partial<SafetySettings>) => rpc<void>('safety_settings_set', { p })

// ---------------------------------------------------------------- members
export interface MyItem {
  decision: string; entity_type: string; entity_id: string; action: string; reason: string; note: string; auto: boolean; at: string
  excerpt: string; state: ModState | null; can_appeal: boolean; appeal: { status: 'open' | 'upheld' | 'overturned'; response: string; at: string } | null
}
export interface MySafety {
  restriction: 'suspend' | 'limit_posting' | null
  restrictions: { id: string; kind: 'warning' | 'limit_posting' | 'suspend'; reason: string; note: string; ends_at: string | null; lifted: boolean; at: string }[]
  items: MyItem[]
  pending: number
}
/** Null when the server does not answer with a status (so the section shows nothing rather than breaking Settings). */
export const mySafety = async (): Promise<MySafety | null> => {
  const d = await rpc<Partial<MySafety> | null>('my_safety')
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null
  return { restriction: d.restriction ?? null, restrictions: Array.isArray(d.restrictions) ? d.restrictions : [], items: Array.isArray(d.items) ? d.items : [], pending: typeof d.pending === 'number' ? d.pending : 0 }
}
export const appeal = (decision: string, body: string) => rpc<string>('mod_appeal', { p_decision: decision, p_body: body })

/** What the author sees on their own post or comment while it isn't fully public. */
export function stateNote(s: ModState | null | undefined): { label: string; tone: 'info' | 'warn' | 'danger' } | null {
  if (s === 'pending') return { label: 'Checking — only you can see this for now', tone: 'info' }
  if (s === 'limited') return { label: 'Limited — not shown in Home, Reels or Discover', tone: 'warn' }
  if (s === 'removed') return { label: 'Removed — only you can see this. Tap to see why or appeal', tone: 'danger' }
  return null
}
