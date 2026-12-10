import { supabase } from './supabase'

/** VYBE INDUSTRY (migration 46). All rules live in the database; these helpers only call it. */

export const OPP_KINDS = [['gig', 'Gig'], ['collaboration', 'Collaboration'], ['casting', 'Casting'], ['commission', 'Commission'], ['job', 'Job'], ['open_call', 'Open call']] as const
export type OppKind = (typeof OPP_KINDS)[number][0]
export const COMPENSATION = [['paid', 'Paid'], ['unpaid', 'Unpaid'], ['revenue_share', 'Revenue share'], ['negotiable', 'Negotiable']] as const
export type Compensation = (typeof COMPENSATION)[number][0]
export const INDUSTRY_ROLES = [['label', 'Label'], ['management', 'Management'], ['promoter', 'Promoter'], ['venue', 'Venue'], ['agency', 'Agency'], ['brand', 'Brand'], ['publisher', 'Publisher'], ['studio', 'Studio'], ['media', 'Media'], ['festival', 'Festival']] as const
export const APP_STATUS: Record<string, string> = { submitted: 'Submitted', shortlisted: 'Shortlisted', declined: 'Declined', accepted: 'Accepted', withdrawn: 'Withdrawn' }
export const label = <T extends readonly (readonly [string, string])[]>(list: T, k: string) => list.find(x => x[0] === k)?.[1] ?? k

export interface DirectoryEntry { id: string; username: string; display_name: string; avatar_path: string | null; verified_until: string | null; location: string | null; headline: string; open_to: string[]; disciplines: string[] }
export interface Opportunity {
  id: string; organization_id: string; kind: OppKind; title: string; description: string; disciplines: string[]; city: string; remote: boolean
  compensation: Compensation; compensation_note: string; deadline: string | null; status: 'open' | 'closed'; created_at: string
  organizations?: { name: string; slug: string; avatar_path: string | null } | null
}
export interface Application { id: string; opportunity_id: string; applicant: string; message: string; portfolio_items: string[]; status: string; created_at: string; updated_at: string }

const must = <T,>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data }

export const directory = async (f: { discipline?: string; city?: string; open_to?: string; q?: string }, offset = 0) =>
  must(await supabase.rpc('industry_directory', { p_discipline: f.discipline || null, p_city: f.city || null, p_open_to: f.open_to || null, p_q: f.q || null, p_limit: 30, p_offset: offset })) as DirectoryEntry[]

const OPP = 'id,organization_id,kind,title,description,disciplines,city,remote,compensation,compensation_note,deadline,status,created_at,organizations:organization_id(name,slug,avatar_path)'
export const openOpportunities = async (discipline?: string) => {
  let q = supabase.from('opportunities').select(OPP).eq('status', 'open').order('created_at', { ascending: false }).limit(50)
  if (discipline) q = q.contains('disciplines', [discipline])
  return (must(await q) as unknown as Opportunity[]).filter(o => !o.deadline || Date.parse(o.deadline) > Date.now())
}
export const orgOpportunities = async (orgId: string) =>
  must(await supabase.from('opportunities').select(OPP).eq('organization_id', orgId).order('created_at', { ascending: false })) as unknown as Opportunity[]
export type NewOpportunity = Pick<Opportunity, 'kind' | 'title' | 'description' | 'disciplines' | 'city' | 'remote' | 'compensation' | 'compensation_note' | 'deadline'>
export const postOpportunity = async (orgId: string, uid: string, o: NewOpportunity) =>
  must(await supabase.from('opportunities').insert({ organization_id: orgId, created_by: uid, ...o, title: o.title.trim(), description: o.description.trim(), city: o.city.trim(), compensation_note: o.compensation_note.trim() }))
export const setOpportunityStatus = async (id: string, status: 'open' | 'closed') => must(await supabase.from('opportunities').update({ status }).eq('id', id))

export const myApplications = async (uid: string) => {
  const apps = must(await supabase.from('opportunity_applications').select('id,opportunity_id,applicant,message,portfolio_items,status,created_at,updated_at').eq('applicant', uid).order('created_at', { ascending: false })) as Application[]
  const ids = apps.map(a => a.opportunity_id)
  const opps = ids.length ? (must(await supabase.from('opportunities').select(OPP).in('id', ids)) as unknown as Opportunity[]) : []
  return apps.map(a => ({ ...a, opportunity: opps.find(o => o.id === a.opportunity_id) ?? null }))
}
export const applicationsFor = async (oppId: string) => {
  const apps = must(await supabase.from('opportunity_applications').select('id,opportunity_id,applicant,message,portfolio_items,status,created_at,updated_at').eq('opportunity_id', oppId).neq('status', 'withdrawn').order('created_at')) as Application[]
  const ids = [...new Set(apps.map(a => a.applicant))]
  const people = ids.length ? (must(await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', ids)) as { id: string; username: string; display_name: string; avatar_path: string | null }[]) : []
  const itemIds = apps.flatMap(a => a.portfolio_items)
  const items = itemIds.length ? (must(await supabase.from('portfolio_items').select('id,kind,title,url,post_id,media_path').in('id', itemIds)) as { id: string; kind: string; title: string; url: string | null; post_id: string | null; media_path: string | null }[]) : []
  return apps.map(a => ({ ...a, person: people.find(p => p.id === a.applicant) ?? null, items: items.filter(i => a.portfolio_items.includes(i.id)) }))
}
export const apply = async (oppId: string, message: string, items: string[]) => must(await supabase.rpc('opportunity_apply', { p_opportunity: oppId, p_message: message.trim(), p_items: items }))
export const withdraw = async (appId: string) => must(await supabase.rpc('opportunity_withdraw', { p_application: appId }))
export const review = async (appId: string, status: 'shortlisted' | 'declined' | 'accepted') => must(await supabase.rpc('opportunity_review', { p_application: appId, p_status: status }))

export const getIndustryRoles = async (orgId: string) => ((must(await supabase.from('organizations').select('industry_roles').eq('id', orgId).single()) as { industry_roles: string[] }).industry_roles ?? [])
export const setIndustryRoles = async (orgId: string, roles: string[]) => must(await supabase.from('organizations').update({ industry_roles: roles }).eq('id', orgId))
