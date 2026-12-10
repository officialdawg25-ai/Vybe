import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/**
 * The event ranking (migration 74): one set of scores, computed in the database from real RSVPs, ticket buyers,
 * friendships and follows, split five ways. Every card carries the reasons it is there.
 */
export type RailKind = 'trending' | 'popular' | 'momentum' | 'friends' | 'recommended'
export interface Why { code: 'friends_going' | 'follows_host' | 'trending' | 'popular' | 'near' | 'soon'; n?: number; km?: number }
export interface RankedEvent {
  id: string; title: string; starts_at: string; timezone: string; city: string | null; venue: string | null; cover_path: string | null
  going: number; price_from_cents: number | null; hot: boolean; popular: number; trending: number; momentum: number; friends: number; follows: boolean
  recommended: number; why: Why[]
}
export type EventRails = Record<RailKind, RankedEvent[]>
export const RAIL_LABEL: Record<RailKind, string> = { trending: 'Trending', popular: 'Popular', momentum: 'Picking up', friends: 'Friends going', recommended: 'For you' }
const EMPTY: EventRails = { trending: [], popular: [], momentum: [], friends: [], recommended: [] }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
/** The strongest reason, in words. */
export function whyText(w?: Why): string | null {
  if (!w) return null
  switch (w.code) {
    case 'friends_going': return `${plural(w.n ?? 1, 'friend', 'friends')} going`
    case 'follows_host': return 'From someone you follow'
    case 'trending': return `${plural(w.n ?? 0, 'person', 'people')} joined this week`
    case 'popular': return `${w.n} going`
    case 'near': return w.km != null && w.km <= 1 ? 'Right near you' : `${w.km} km from you`
    case 'soon': return 'Coming up soon'
  }
}

/** Null when the database does not have the ranking yet (the caller falls back to what it showed before). */
export async function eventRails(place: { lat: number; lng: number } | null, radiusKm = 60, limit = 10): Promise<EventRails | null> {
  const { data, error } = await supabase.rpc('event_rails', { p_lat: place?.lat ?? null, p_lng: place?.lng ?? null, p_radius_km: radiusKm, p_limit: limit })
  if (error) { if (isMissingSchema(error)) return null; throw new Error(error.message) }
  return { ...EMPTY, ...(data as Partial<EventRails> | null ?? {}) }
}

/** For Home: friends going first, then this week's trend and what is picking up, each event once. */
export function homeMix(r: EventRails, max = 8): RankedEvent[] {
  const seen = new Set<string>(), out: RankedEvent[] = []
  for (const e of [...r.friends, ...r.trending, ...r.momentum]) if (!seen.has(e.id)) { seen.add(e.id); out.push(e) }
  return out.slice(0, max)
}

export const rankingSettings = async () => {
  const { data, error } = await supabase.rpc('event_ranking_settings')
  if (error) throw new Error(error.message)
  return data as Record<string, number>
}
export const saveRankingSettings = async (v: Record<string, number>) => {
  const { data, error } = await supabase.rpc('save_event_ranking_settings', { p: v })
  if (error) throw new Error(error.message)
  return data as Record<string, number>
}
