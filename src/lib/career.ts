import { supabase } from './supabase'
import { notYet, type Visibility } from './creator'

/** Career highlights, recommendations and trust counts (migration 111). Reads return null until it is applied. */
export type HighlightKind = 'experience' | 'education' | 'certification' | 'award' | 'press' | 'skill'
export const HIGHLIGHTS: { kind: HighlightKind; label: string; plural: string; title: string; org: string; hint: string }[] = [
  { kind: 'experience', label: 'Experience', plural: 'Experience', title: 'Position or residency', org: 'Company or venue', hint: 'Jobs, residencies, tours' },
  { kind: 'education', label: 'Education', plural: 'Education', title: 'Course or qualification', org: 'School or mentor', hint: 'Where you learnt your craft' },
  { kind: 'certification', label: 'Certificate', plural: 'Certificates', title: 'Certificate or licence', org: 'Issued by', hint: 'Licences and accreditations' },
  { kind: 'award', label: 'Award', plural: 'Awards', title: 'Award or nomination', org: 'Given by', hint: 'Wins and nominations' },
  { kind: 'press', label: 'Press', plural: 'Press', title: 'Headline or feature', org: 'Publication or station', hint: 'Interviews, reviews, airplay' },
  { kind: 'skill', label: 'Skill', plural: 'Skills and tools', title: 'Skill, instrument or tool', org: '', hint: 'What you’re good at' },
]
export interface Highlight { id: string; kind: HighlightKind; title: string; organisation: string; year_from: number | null; year_to: number | null; description: string; url: string | null; visibility: Visibility }
export interface Recommendation {
  id: string; subject: string; author: string; relationship: string; body: string; status: 'requested' | 'pending' | 'published' | 'hidden'
  person: { id: string; username: string; display_name: string; avatar_path: string | null } | null
}
export interface Trust { member_since: string | null; completed_bookings: number; confirmed_credits: number; published_releases: number; recommendations: number; stages_held: number }

const fail = (error: { code?: string; message: string }) => new Error(notYet(error) ? 'That needs database update 119.' : error.message)

export async function listHighlights(uid: string): Promise<Highlight[] | null> {
  const { data, error } = await supabase.from('creator_highlights').select('id,kind,title,organisation,year_from,year_to,description,url,visibility').eq('user_id', uid).order('year_from', { ascending: false, nullsFirst: false })
  if (error) { if (notYet(error)) return null; throw new Error(error.message) }
  return (data ?? []) as Highlight[]
}
export async function addHighlight(uid: string, h: Omit<Highlight, 'id'>) {
  const { error } = await supabase.from('creator_highlights').insert({ user_id: uid, ...h })
  if (error) throw fail(error)
}
export async function removeHighlight(id: string) {
  const { error } = await supabase.from('creator_highlights').delete().eq('id', id)
  if (error) throw fail(error)
}

export async function listRecommendations(subject: string): Promise<Recommendation[] | null> {
  const { data, error } = await supabase.from('creator_recommendations').select('id,subject,author,relationship,body,status').eq('subject', subject).order('updated_at', { ascending: false })
  if (error) { if (notYet(error)) return null; throw new Error(error.message) }
  const rows = (data ?? []) as Omit<Recommendation, 'person'>[]
  if (!rows.length) return []
  const people = await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', rows.map(r => r.author))
  const by = new Map(((people.data ?? []) as NonNullable<Recommendation['person']>[]).map(p => [p.id, p]))
  return rows.map(r => ({ ...r, person: by.get(r.author) ?? null }))
}
export async function requestRecommendation(author: string) {
  const { error } = await supabase.rpc('recommendation_request', { p_author: author })
  if (error) throw fail(error)
}
export async function writeRecommendation(subject: string, relationship: string, body: string) {
  const { error } = await supabase.rpc('recommendation_write', { p_subject: subject, p_relationship: relationship, p_body: body })
  if (error) throw fail(error)
}
export async function decideRecommendation(id: string, publish: boolean) {
  const { error } = await supabase.rpc('recommendation_decide', { p_id: id, p_publish: publish })
  if (error) throw fail(error)
}
export async function removeRecommendation(id: string) {
  const { error } = await supabase.from('creator_recommendations').delete().eq('id', id)
  if (error) throw fail(error)
}

export async function creatorTrust(uid: string): Promise<Trust | null> {
  const { data, error } = await supabase.rpc('creator_trust', { p_user: uid })
  return error ? null : ((data ?? null) as Trust | null)
}

export const years = (h: Pick<Highlight, 'year_from' | 'year_to'>) => h.year_from ? (h.year_to && h.year_to !== h.year_from ? `${h.year_from}–${h.year_to}` : String(h.year_from)) : h.year_to ? String(h.year_to) : ''
