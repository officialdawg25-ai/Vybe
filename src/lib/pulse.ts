/**
 * VYBE Pulse: the video timeline drawn as a row of bars whose heights are the conversation itself. Each bar's height is how
 * much people talk about that part of the video (comments that name a time, "Moments"), spread a little either side so a
 * moment reads as a swell rather than a spike. No conversation yet: every bar is the same quiet baseline. Nothing is guessed.
 */
export const PULSE_BARS = 56
export const PULSE_BASE = 0.16

export function pulseBars(marks: { s: number; ids: string[] }[], duration: number, bars = PULSE_BARS): number[] {
  const out = new Array<number>(bars).fill(0)
  if (!(duration > 0) || bars < 1) return out.map(() => PULSE_BASE)
  const sigma = Math.max(0.9, bars / 48)
  for (const m of marks) {
    if (!(m.s >= 0) || m.s > duration) continue
    // Centred on the bar that holds the moment, so its own bar is the crest.
    const at = Math.min(bars - 1, Math.floor((m.s / duration) * bars)) + 0.5
    const w = m.ids.length
    for (let b = Math.max(0, Math.floor(at - sigma * 3)); b <= Math.min(bars - 1, Math.ceil(at + sigma * 3)); b++) {
      const d = (b + 0.5 - at) / sigma
      out[b] += w * Math.exp(-0.5 * d * d)
    }
  }
  const top = Math.max(...out)
  if (!(top > 0)) return out.map(() => PULSE_BASE)
  return out.map(v => Math.round((PULSE_BASE + (1 - PULSE_BASE) * (v / top)) * 1000) / 1000)
}

/** The moment (if any) within `near` seconds of `t`: the Lens names it while scrubbing. */
export function momentNear<M extends { s: number }>(marks: M[], t: number, near: number): M | null {
  let best: M | null = null, gap = near
  for (const m of marks) { const g = Math.abs(m.s - t); if (g <= gap) { best = m; gap = g } }
  return best
}

export const PULSE_SPEEDS = [1, 1.25, 1.5, 2, 0.5] as const
