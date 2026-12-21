import type { NetSnapshot } from './network'

/**
 * Adaptive video start (Phase 2): how hls.js begins a stream on this connection. hls.js adapts by itself once it has
 * measured a few segments; what it cannot know is where to start, so a weak link used to begin at a quality it could not
 * sustain (the 3g reel stalls in the field). Here the first quality, the buffer and the first bandwidth guess come from the
 * connection the app has already measured (no extra traffic).
 *  - critical / poor: start at the lowest quality, never above 360p, short buffer (little data spent on what may be skipped).
 *  - moderate: start low, at most 480p until hls.js measures more.
 *  - good / excellent / unknown: hls.js decides, seeded with the measured bandwidth when there is one.
 */
export interface HlsTuning {
  /** hls.js config fields. */
  config: { startLevel: number; maxBufferLength: number; backBufferLength: number; maxMaxBufferLength: number; maxBufferSize: number; abrEwmaDefaultEstimate?: number; capLevelToPlayerSize: boolean }
  /** Highest picture height allowed at first (null: no cap). Applied when the playlist's levels are known. */
  maxHeight: number | null
}

/**
 * Memory ceiling per player. hls.js otherwise allows 60 MB of buffered video per player and lets the time limit grow to
 * 600 s after stalls; Reels keep the current reel and its neighbours mounted, so on a 2–3 GB phone that is enough for
 * Android to start closing the member's other apps to free memory. lowEnd (data mode's constrained-device flag): 12 MB.
 */
export const HLS_MAX_BUFFER_BYTES = { normal: 30 * 1024 * 1024, lowEnd: 12 * 1024 * 1024 }
export function hlsTuning(net: Pick<NetSnapshot, 'tier' | 'mbps'>, saver: boolean, lowEnd = false): HlsTuning {
  const seed = net.mbps != null && net.mbps > 0 ? { abrEwmaDefaultEstimate: Math.round(net.mbps * 1e6 * 0.8) } : {}  // a little under, to start safe
  const base = { capLevelToPlayerSize: true, backBufferLength: lowEnd ? 5 : 10, maxMaxBufferLength: 30, maxBufferSize: lowEnd ? HLS_MAX_BUFFER_BYTES.lowEnd : HLS_MAX_BUFFER_BYTES.normal, ...seed }
  if (net.tier === 'critical' || net.tier === 'poor') return { config: { ...base, startLevel: 0, maxBufferLength: 10 }, maxHeight: 360 }
  if (net.tier === 'moderate' || saver) return { config: { ...base, startLevel: 0, maxBufferLength: 15 }, maxHeight: 480 }
  return { config: { ...base, startLevel: -1, maxBufferLength: 20 }, maxHeight: null }
}

/** The index of the highest level not taller than maxHeight, or -1 (no cap) when none fits or there is no cap. */
export function capIndex(levels: { height?: number }[], maxHeight: number | null): number {
  if (maxHeight == null) return -1
  let best = -1, bestH = -1
  levels.forEach((l, i) => { const h = l.height || 0; if (h > 0 && h <= maxHeight && h > bestH) { best = i; bestH = h } })
  return best
}
