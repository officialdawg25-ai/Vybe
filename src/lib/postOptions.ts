/**
 * The post options sheet's own organisation. Its quick actions are ordered by what this member uses most on this device
 * (a count per action name, kept only on the device, nothing about the posts), so the ones they reach for come first.
 * Which actions and sections appear depends on the post itself: its song, its plan, whether it is theirs, a sponsored post.
 */
const KEY = 'vybe:post-options-use'

export type DockId = 'save' | 'share' | 'copy' | 'comments' | 'open' | 'listen' | 'plan' | 'ripple'

function read(): Record<string, number> {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v as Record<string, number> : {} } catch { return {} }
}
export function noteUse(id: DockId) {
  try { const v = read(); v[id] = Math.min(10_000, (v[id] ?? 0) + 1); localStorage.setItem(KEY, JSON.stringify(v)) } catch { /* storage full or blocked */ }
}
export const dockUse = read

/** Pure: the actions most used first; ties keep the given order, so a new member sees the default order. */
export function orderDock<T extends { id: DockId }>(items: T[], use: Record<string, number>): T[] {
  return items.map((t, i) => ({ t, i, n: use[t.id] ?? 0 })).sort((a, b) => b.n - a.n || a.i - b.i).map(x => x.t)
}

/** Pure: short facts about the post for the sheet's header, from the post itself (nothing inferred). */
export function postFacts(p: { media: number; video: boolean; song?: string | null; plan?: string | null; poll: boolean; place?: string | null; reel: boolean }): string[] {
  const out: string[] = []
  if (p.reel) out.push('Reel')
  else if (p.media) out.push(p.video ? (p.media > 1 ? `${p.media} photos & videos` : 'Video') : p.media > 1 ? `${p.media} photos` : 'Photo')
  if (p.song) out.push(`♪ ${p.song}`)
  if (p.poll) out.push('Poll')
  if (p.plan) out.push(`Plan: ${p.plan}`)
  if (p.place) out.push(p.place)
  return out
}
