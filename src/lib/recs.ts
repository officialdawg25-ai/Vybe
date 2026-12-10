import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/**
 * Recommendation settings and the shared, explainable re-rank (migration 98). Nothing here calls an AI model.
 *
 *  - recConfig(): one call for what this person gets: the re-rank (staff first, then everyone, set by admins), the Home
 *    rail experiment group, their personalisation switches, and cards they keep seeing without opening (fatigue).
 *  - rerank(): moves stale cards last, keeps the same owner from appearing twice in a row when another fits nearby, and
 *    gives one thing from the last 72 hours a place in the first three. It never drops anything.
 *  - banditWeights(): for the experiment group only, multiplies Home rail weights by each kind's real action rate across
 *    everyone (an upper confidence bound, clamped to 0.5–2), so better rails come up more often while every kind still
 *    gets shown.
 *  - placementOdds(): the probability each rail had of its place in this visit's order, recorded with what was seen.
 */
export interface RecConfig {
  rerank: boolean
  variant: 'control' | 'bandit'
  personal_home: boolean
  personal_discover: boolean
  fatigue: string[]
  rail_stats: Record<string, { shown: number; acted: number }> | null
}
export const DEFAULT_CONFIG: RecConfig = { rerank: false, variant: 'control', personal_home: true, personal_discover: true, fatigue: [], rail_stats: null }

let cached: { at: number; p: Promise<RecConfig> } | null = null
/** This person's recommendation settings (a few minutes' cache). Falls back to today's behaviour if unavailable. */
export function recConfig(fresh = false): Promise<RecConfig> {
  if (!fresh && cached && Date.now() - cached.at < 5 * 60_000) return cached.p
  const p = (async () => {
    const { data, error } = await supabase.rpc('my_rec_config')
    if (error || !data) return DEFAULT_CONFIG
    return { ...DEFAULT_CONFIG, ...(data as Partial<RecConfig>) }
  })().catch(() => DEFAULT_CONFIG)
  cached = { at: Date.now(), p }
  return p
}
export const forgetConfig = () => { cached = null }

export const RERANK = { fatigueLast: true, ownerLookahead: 3, freshHours: 72, freshSlot: 2 } as const

/**
 * The shared re-rank (ranker "rerank", version 1). Pure, stable, never drops an item.
 * key: "kind:id" as recorded with exposures; owner: who made it (null when not known); created: when it was made.
 */
export function rerank<T>(items: T[], o: { key: (t: T) => string; owner?: (t: T) => string | null | undefined; created?: (t: T) => string | null | undefined },
  fatigue: Set<string>, now = Date.now()): T[] {
  // 1. cards this person keeps seeing without opening go last, in their original order
  const fresh = items.filter(t => !fatigue.has(o.key(t))), stale = items.filter(t => fatigue.has(o.key(t)))
  let out = [...fresh, ...stale]
  // 2. the same owner not twice in a row, if a different one is within the next few places
  if (o.owner) {
    const own = o.owner
    for (let i = 1; i < out.length; i++) {
      const prev = own(out[i - 1])
      if (!prev || own(out[i]) !== prev) continue
      const j = out.findIndex((t, n) => n > i && n <= i + RERANK.ownerLookahead && own(t) !== prev)
      if (j > 0) { const [x] = out.splice(j, 1); out.splice(i, 0, x) }
    }
  }
  // 3. one thing from the last 72 hours gets a place in the first three, if none is there already
  if (o.created) {
    const made = o.created
    const isNew = (t: T) => { const c = made(t); return !!c && now - Date.parse(c) < RERANK.freshHours * 3600_000 }
    if (!out.slice(0, RERANK.freshSlot + 1).some(isNew)) {
      const j = out.findIndex((t, n) => n > RERANK.freshSlot && isNew(t) && !fatigue.has(o.key(t)))
      if (j > 0) { const [x] = out.splice(j, 1); out.splice(RERANK.freshSlot, 0, x) }
    }
  }
  return out
}

/** UCB1 multipliers per rail kind from global counts (kinds with too few shows keep 1). Clamped to 0.5–2. */
export function banditWeights<K extends string>(base: Partial<Record<K, number>>, kinds: K[], stats: RecConfig['rail_stats']): Partial<Record<K, number>> {
  if (!stats) return base
  const rows = kinds.map(k => stats[k]).filter((s): s is { shown: number; acted: number } => !!s && s.shown > 0)
  const total = rows.reduce((a, s) => a + s.shown, 0)
  const mean = total ? rows.reduce((a, s) => a + s.acted, 0) / total : 0
  const out: Partial<Record<K, number>> = {}
  for (const k of kinds) {
    const s = stats[k]
    let m = 1
    if (s && s.shown > 0 && mean > 0) m = Math.min(2, Math.max(0.5, (s.acted / s.shown + Math.sqrt(2 * Math.log(total) / s.shown)) / (mean + Math.sqrt(2 * Math.log(total) / total))))
    out[k] = (base[k] ?? 1) * m
  }
  return out
}

/** The chance each kind had of its place in `order` under the weighted draw (Plackett–Luce, as pickRails draws). */
export function placementOdds<K extends string>(order: K[], weights: Partial<Record<K, number>>): Record<string, number> {
  const w = (k: K) => Math.max(0.1, weights[k] ?? 1)
  let rest = order.reduce((a, k) => a + w(k), 0)
  const out: Record<string, number> = {}
  for (const k of order) { out[k] = Math.min(1, Math.max(1e-6, w(k) / rest)); rest -= w(k) }
  return out
}

// ---------------------------------------------------------------- the person's own controls
const call = async (fn: string, args?: Record<string, unknown>) => {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) { if (isMissingSchema(error)) throw new Error('This needs the latest database update.'); throw new Error(error.message) }
  forgetConfig()
  return data
}
export const setPersonal = (surface: 'home' | 'discover', on: boolean) => call('set_rec_personal', { p_surface: surface, p_on: on })
export const forgetOne = (kind: 'rail' | 'creator', key: string) => call('forget_affinity', { p_kind: kind, p_key: key })
export const resetRecommendations = () => call('reset_my_recommendations') as Promise<{ learned: number; dismissed: number; next: number; seen: number }>

/** Of these plans, the ones with only a few tickets left (real inventory, migration 98). Empty when unknown. */
export async function fewLeft(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const { data, error } = await supabase.rpc('events_few_left', { p_events: ids.slice(0, 40) })
  return new Set(error || !Array.isArray(data) ? [] : (data as string[]))
}
