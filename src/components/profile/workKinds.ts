export interface WorkFacts { releases: number; disciplines: string[]; pieces: number }

export function workKinds(f: WorkFacts) {
  return { music: f.releases > 0, photography: f.disciplines.includes('photographer'), art: f.disciplines.includes('visual-artist') || f.disciplines.includes('illustrator') }
}

/** The one button: it says what the person does, or nothing when there is nothing to open. */
export function workLabel(f: WorkFacts, first: string, mine: boolean): string | null {
  const k = workKinds(f), who = mine ? 'your' : `${first}’s`
  const n = Number(k.music) + Number(k.photography) + Number(k.art)
  if (n > 1) return `Explore ${who} work`
  if (k.music) return mine ? 'Your music' : `Listen to ${first}`
  if (k.photography) return `See ${who} photography`
  if (k.art) return `See ${who} art`
  return f.pieces > 0 ? `See ${who} work` : null
}
