import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/**
 * The viewer's own content controls (migration 73): hide a post, "not interested", mute a person. Read once per visit
 * and kept here, so Reels and Home filter without asking the server for every card. Only the member can read their rows.
 */
export type PrefKind = 'hide_post' | 'not_interested' | 'mute'
export interface Prefs { hidden: Set<string>; less: Set<string>; muted: Set<string> }

let cache: { uid: string; at: number; p: Promise<Prefs> } | null = null
const empty = (): Prefs => ({ hidden: new Set(), less: new Set(), muted: new Set() })

export function feedPrefs(uid: string): Promise<Prefs> {
  if (cache?.uid === uid && Date.now() - cache.at < 5 * 60_000) return cache.p
  const p = (async () => {
    const { data, error } = await supabase.from('feed_prefs').select('kind,target_id').order('created_at', { ascending: false }).limit(1000)
    if (error) { if (isMissingSchema(error)) return empty(); throw error }
    const out = empty()
    for (const r of (data ?? []) as { kind: PrefKind; target_id: string }[]) {
      if (r.kind === 'mute') out.muted.add(r.target_id)
      else { out.hidden.add(r.target_id); if (r.kind === 'not_interested') out.less.add(r.target_id) }
    }
    return out
  })()
  p.catch(() => { cache = null })
  cache = { uid, at: Date.now(), p }
  return p
}

async function change(uid: string, kind: PrefKind, target: string, on: boolean) {
  const { error } = on
    ? await supabase.from('feed_prefs').insert({ kind, target_id: target })
    : await supabase.from('feed_prefs').delete().eq('kind', kind).eq('target_id', target)
  if (error && error.code !== '23505') {
    if (isMissingSchema(error)) throw new Error('This needs the latest VYBE update on the server.')
    throw error
  }
  const p = await feedPrefs(uid).catch(empty)
  const set = kind === 'mute' ? p.muted : p.hidden
  if (on) set.add(target); else set.delete(target)
  if (kind === 'not_interested') { if (on) p.less.add(target); else p.less.delete(target) }
}

export const hidePost = (uid: string, post: string, on = true) => change(uid, 'hide_post', post, on)
export const notInterested = (uid: string, post: string, on = true) => change(uid, 'not_interested', post, on)
export const mutePerson = (uid: string, person: string, on = true) => change(uid, 'mute', person, on)

/** Drop what the viewer hid, and anything from people they muted. */
export const allowed = <T extends { id: string; author: string }>(rows: T[], p: Prefs) => rows.filter(r => !p.hidden.has(r.id) && !p.muted.has(r.author))
