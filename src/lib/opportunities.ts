import { supabase } from './supabase'
import type { Compensation } from './industry'

/**
 * VYBE OPPORTUNITIES (migrations 46 and 58). One canonical record per opportunity; every rule (who may post, edit, see,
 * apply, review or save) lives in the database. These helpers only call it.
 */

export const CATEGORIES = [
  ['performance', 'Performance & bookings'], ['brand', 'Brand partnerships'], ['collaboration', 'Collaborations'],
  ['jobs', 'Creative & professional jobs'], ['events', 'Event opportunities'], ['funding', 'Funding & business'],
  ['mentorship', 'Mentorship & learning'], ['community', 'Community & volunteering'], ['casting', 'Casting & auditions'], ['sports', 'Sports'],
] as const
export type Category = (typeof CATEGORIES)[number][0]

/** The kinds of opportunity, and which ones fit each category (the first is the default). */
export const KINDS = [
  ['gig', 'Gig'], ['collaboration', 'Collaboration'], ['casting', 'Casting / audition'], ['commission', 'Commission'], ['job', 'Job'],
  ['open_call', 'Open call'], ['partnership', 'Partnership'], ['volunteer', 'Volunteer role'], ['grant', 'Grant / funding'],
  ['program', 'Programme / mentorship'], ['trial', 'Trial / tryout'],
] as const
export type Kind = (typeof KINDS)[number][0]
export const KINDS_FOR: Record<Category, Kind[]> = {
  performance: ['gig', 'open_call'], brand: ['partnership', 'commission'], collaboration: ['collaboration'], jobs: ['job', 'commission'],
  events: ['open_call', 'gig', 'job', 'volunteer'], funding: ['grant', 'program'], mentorship: ['program'], community: ['volunteer', 'open_call'],
  casting: ['casting'], sports: ['trial', 'job'],
}
export const WORK_MODES = [['onsite', 'In person'], ['remote', 'Remote'], ['hybrid', 'Hybrid']] as const
export type WorkMode = (typeof WORK_MODES)[number][0]
export const STATUS_LABEL: Record<string, string> = { draft: 'Draft', open: 'Open', paused: 'Paused', closed: 'Closed', filled: 'Filled', archived: 'Archived' }
export const label = (list: readonly (readonly [string, string])[], k: string) => list.find(x => x[0] === k)?.[1] ?? k

export interface Opp {
  id: string; organization_id: string | null; created_by: string; kind: Kind; category: Category; subcategory: string
  title: string; description: string; requirements: string; disciplines: string[]
  city: string; country_code: string | null; work_mode: WorkMode; remote: boolean
  compensation: Compensation; compensation_note: string; budget_min_cents: number | null; budget_max_cents: number | null; currency: string
  openings: number; deadline: string | null; starts_at: string | null; visibility: 'public' | 'unlisted'
  status: 'draft' | 'open' | 'paused' | 'closed' | 'filled' | 'archived'; created_at: string; published_at: string | null; updated_at: string
  organization: { id: string; name: string; slug: string; avatar_path: string | null; verified: boolean } | null
  publisher: { id: string; username: string; display_name: string; avatar_path: string | null; verified_until: string | null } | null
  saved: boolean; my_application: { id: string; status: string } | null; can_manage: boolean; application_counts: Record<string, number> | null
}

export type Draft = Pick<Opp, 'kind' | 'category' | 'subcategory' | 'title' | 'description' | 'requirements' | 'disciplines' | 'city' | 'country_code' | 'work_mode'
  | 'compensation' | 'compensation_note' | 'budget_min_cents' | 'budget_max_cents' | 'currency' | 'openings' | 'deadline' | 'starts_at' | 'visibility'>

export interface ExploreFilter { category?: string; q?: string; city?: string; work_mode?: string; paid?: boolean }

const must = <T,>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data }

export const explore = async (f: ExploreFilter, before?: string | null) =>
  (must(await supabase.rpc('opportunities_explore', { p_category: f.category || null, p_q: f.q || null, p_city: f.city || null, p_work_mode: f.work_mode || null,
    p_paid: Boolean(f.paid), p_saved: false, p_before: before ?? null, p_limit: 30 })) ?? []) as Opp[]
export const saved = async () => (must(await supabase.rpc('opportunities_explore', { p_saved: true, p_limit: 50 })) ?? []) as Opp[]
export const getOpportunity = async (id: string) => must(await supabase.rpc('opportunity_get', { p_id: id })) as Opp | null
export const mine = async (archived = false) => (must(await supabase.rpc('my_opportunities', { p_archived: archived })) ?? []) as Opp[]

export const save = async (id: string) => must(await supabase.from('opportunity_saves').insert({ opportunity_id: id }))
export const unsave = async (id: string, uid: string) => must(await supabase.from('opportunity_saves').delete().eq('opportunity_id', id).eq('user_id', uid))

const clean = (d: Draft) => ({ ...d, title: d.title.trim(), description: d.description.trim(), requirements: d.requirements.trim(), subcategory: d.subcategory.trim(),
  city: d.city.trim(), compensation_note: d.compensation_note.trim(), currency: d.currency.trim().toUpperCase(),
  ...(d.compensation === 'unpaid' ? { budget_min_cents: null, budget_max_cents: null } : {}) })
/** organizationId null = you publish it yourself. Returns the new id. */
export const create = async (organizationId: string | null, d: Draft, publish: boolean) =>
  (must(await supabase.from('opportunities').insert({ organization_id: organizationId, ...clean(d), status: publish ? 'open' : 'draft' }).select('id').single()) as { id: string }).id
export const update = async (id: string, d: Draft) => must(await supabase.from('opportunities').update(clean(d)).eq('id', id))
export const setStatus = async (id: string, status: Opp['status']) => must(await supabase.from('opportunities').update({ status }).eq('id', id))

/** Organisations where you may publish (owner or admin). */
export const publishAs = async (uid: string) =>
  ((must(await supabase.from('organization_members').select('role, organizations:organization_id(id,name)').eq('user_id', uid).eq('status', 'active').in('role', ['owner', 'admin'])) as unknown as
    { organizations: { id: string; name: string } | null }[]).map(r => r.organizations).filter(Boolean) as { id: string; name: string }[])

/** "R1,500 – R3,000", "From R1,500", "Up to R3,000", or '' (no amount). Minor units → the currency's own format. */
export function budgetText(o: Pick<Opp, 'budget_min_cents' | 'budget_max_cents' | 'currency'>, locale?: string): string {
  const f = (c: number) => {
    try { return new Intl.NumberFormat(locale ?? (o.currency === 'ZAR' ? 'en-ZA' : undefined), { style: 'currency', currency: o.currency, maximumFractionDigits: c % 100 ? 2 : 0 }).format(c / 100) }
    catch { return `${o.currency} ${(c / 100).toFixed(2)}` }
  }
  const lo = o.budget_min_cents, hi = o.budget_max_cents
  if (lo != null && hi != null) return lo === hi ? f(lo) : `${f(lo)} – ${f(hi)}`
  if (lo != null) return `From ${f(lo)}`
  if (hi != null) return `Up to ${f(hi)}`
  return ''
}

/** Whole currency units typed by a person → minor units (null when empty). Throws on nonsense. */
export function toCents(v: string): number | null {
  const s = v.replace(/[\s,]/g, '')
  if (!s) return null
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error('Enter an amount like 1500 or 1500.50')
  return Math.round(Number(s) * 100)
}

export const shareUrl = (id: string) => `${window.location.origin}/app/discover/opportunities/${id}`
export const isLive = (o: Pick<Opp, 'status' | 'deadline'>, now = Date.now()) => o.status === 'open' && (!o.deadline || Date.parse(o.deadline) > now)

/** Where a publish wizard step is incomplete: the message to show, or null when it's fine. */
export function stepProblem(step: number, d: Draft, now = Date.now()): string | null {
  if (step === 0 && !KINDS_FOR[d.category]?.includes(d.kind)) return 'Choose what kind of opportunity this is'
  if (step === 1 && d.title.trim().length < 3) return 'Add a title (at least 3 characters)'
  if (step === 1 && d.description.trim().length < 10) return 'Describe the opportunity (at least a sentence)'
  if (step === 3 && d.work_mode !== 'remote' && !d.city.trim()) return 'Add a city, or choose Remote'
  if (step === 4 && d.compensation !== 'unpaid' && d.budget_min_cents != null && d.budget_max_cents != null && d.budget_max_cents < d.budget_min_cents) return 'The maximum is below the minimum'
  if (step === 4 && !/^[A-Z]{3}$/.test(d.currency.trim().toUpperCase())) return 'Use a three-letter currency code, like ZAR'
  if (step === 5 && d.deadline && Date.parse(d.deadline) < now) return 'The deadline is in the past'
  if (step === 5 && (d.openings < 1 || d.openings > 500)) return 'Openings must be between 1 and 500'
  return null
}
