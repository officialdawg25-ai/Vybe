/**
 * VYBE Velocity: network intelligence. How good the connection is right now, from what this device actually measured, not
 * only from what the browser claims.
 *
 * Signals:
 *  - Resource Timing for requests the app already makes (no extra traffic): API calls give the round trip a member waits
 *    for (network plus server time); larger downloads whose size the browser reports (the app's own files, and media hosts
 *    that allow timing) give throughput. Video players add hls.js's own bandwidth estimate through `noteThroughput`.
 *  - navigator.onLine for offline, and navigator.connection (where it exists: Chrome and Android, not Safari or the
 *    iPhone) only as a fallback until enough has been measured.
 * Each signal is an exponentially weighted average of recent samples, so one slow request does not change the class
 * and a network change (Wi-Fi to mobile) shows within a few requests.
 *
 * Classes: excellent / moderate / weak / offline, or unknown until a few samples exist. The thresholds below are starting
 * points checked in the lab (scripts/velocity-lab.mjs) across the emulated profiles; the field metrics will tell whether
 * they need moving. Everything stays on the device: nothing here is sent anywhere.
 */
export type NetClass = 'excellent' | 'moderate' | 'weak' | 'offline' | 'unknown'

/**
 * Finer five-level tier (Phase 2) for decisions that need more than three steps: how much video quality to start at, what
 * to prefetch, and the field metrics. Offline and unknown as for NetClass.
 *   excellent ≥ 5 Mbps and ≤ 600 ms · good ≥ 2 Mbps and ≤ 900 ms · moderate ≥ 0.8 Mbps and ≤ 1.5 s
 *   poor ≥ 0.15 Mbps and ≤ 3 s · critical below that.
 */
export type NetTier = 'excellent' | 'good' | 'moderate' | 'poor' | 'critical' | 'offline' | 'unknown'
export const TIERS = [
  { tier: 'excellent', mbps: 5, rtt: 600 },
  { tier: 'good', mbps: 2, rtt: 900 },
  { tier: 'moderate', mbps: 0.8, rtt: 1500 },
  { tier: 'poor', mbps: 0.15, rtt: 3000 },
] as const

export interface NetSnapshot {
  cls: NetClass
  /** The five-level tier (see NetTier). */
  tier: NetTier
  /** Recent round-trip time of the app's API calls, ms (EWMA), or null before any. */
  rttMs: number | null
  /** Recent throughput, megabits per second (EWMA), or null before any download could be measured. */
  mbps: number | null
  /** Samples behind each figure. */
  rttN: number
  mbpsN: number
  /** Where the class came from. */
  source: 'measured' | 'browser' | 'none'
}

// Starting thresholds (see the header). A connection is weak if either figure is bad, excellent only if both are good.
export const LIMITS = { weakMbps: 0.8, weakRttMs: 1500, goodMbps: 5, goodRttMs: 600, minRtt: 3, minMbps: 2 }
const ALPHA = 0.3
const MIN_BYTES = 40 * 1024                   // smaller downloads measure latency, not throughput

interface State { rtt: number | null; mbps: number | null; rttN: number; mbpsN: number }
const st: State = { rtt: null, mbps: null, rttN: 0, mbpsN: 0 }
const ewma = (cur: number | null, x: number) => (cur == null ? x : cur + ALPHA * (x - cur))
// API durations include server time, and some calls are heavy, so the round-trip figure is the 25th percentile of the last
// RTT_WINDOW calls: close to what the network itself costs, and not moved by one slow query.
const RTT_WINDOW = 20
const rtts: number[] = []
export const lowPercentile = (xs: number[], p = 0.25) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null }

const subs = new Set<() => void>()
let lastCls: NetClass | null = null
let lastTier: NetTier | null = null
function changed() {
  const { cls: c, tier: t } = snapshot()
  if (c !== lastCls || t !== lastTier) { lastCls = c; lastTier = t; subs.forEach(f => f()) }
}

export function noteRtt(ms: number) {
  if (!(ms > 0) || ms > 60_000) return
  rtts.push(ms); if (rtts.length > RTT_WINDOW) rtts.shift()
  st.rtt = lowPercentile(rtts); st.rttN++; changed()
}
export function noteThroughput(bitsPerSecond: number) {
  if (!(bitsPerSecond > 0) || !Number.isFinite(bitsPerSecond)) return
  st.mbps = ewma(st.mbps, bitsPerSecond / 1e6); st.mbpsN++; changed()
}

/** Pure: the class for a set of figures and browser hints (unit-tested). */
export function classify(s: { rtt: number | null; mbps: number | null; rttN: number; mbpsN: number }, hint: { online: boolean; effectiveType?: string }): Pick<NetSnapshot, 'cls' | 'source'> {
  if (!hint.online) return { cls: 'offline', source: 'browser' }
  const rtt = s.rttN >= LIMITS.minRtt ? s.rtt : null, mbps = s.mbpsN >= LIMITS.minMbps ? s.mbps : null
  if (rtt != null || mbps != null) {
    if ((mbps != null && mbps < LIMITS.weakMbps) || (rtt != null && rtt > LIMITS.weakRttMs)) return { cls: 'weak', source: 'measured' }
    const fast = (mbps == null || mbps >= LIMITS.goodMbps) && (rtt == null || rtt <= LIMITS.goodRttMs)
    return { cls: fast ? 'excellent' : 'moderate', source: 'measured' }
  }
  const et = hint.effectiveType ?? ''
  if (/(^|-)2g$/.test(et)) return { cls: 'weak', source: 'browser' }
  if (et === '3g') return { cls: 'moderate', source: 'browser' }
  if (et === '4g') return { cls: 'excellent', source: 'browser' }
  return { cls: 'unknown', source: 'none' }
}

/** Pure: the five-level tier for a set of figures and browser hints (unit-tested). Each figure must meet a level's bar. */
export function tierOf(s: { rtt: number | null; mbps: number | null; rttN: number; mbpsN: number }, hint: { online: boolean; effectiveType?: string }): NetTier {
  if (!hint.online) return 'offline'
  const rtt = s.rttN >= LIMITS.minRtt ? s.rtt : null, mbps = s.mbpsN >= LIMITS.minMbps ? s.mbps : null
  if (rtt != null || mbps != null) {
    for (const t of TIERS) if ((mbps == null || mbps >= t.mbps) && (rtt == null || rtt <= t.rtt)) return t.tier
    return 'critical'
  }
  // The browser's own label (Chrome and Android only) until enough is measured. Chrome never reports better than "4g".
  const et = hint.effectiveType ?? ''
  return et === 'slow-2g' ? 'critical' : et === '2g' ? 'poor' : et === '3g' ? 'moderate' : et === '4g' ? 'good' : 'unknown'
}

export function snapshot(): NetSnapshot {
  const n = (typeof navigator !== 'undefined' ? navigator : {}) as Navigator & { connection?: { effectiveType?: string } }
  const figures = { rtt: st.rtt, mbps: st.mbps, rttN: st.rttN, mbpsN: st.mbpsN }, hint = { online: n.onLine !== false, effectiveType: n.connection?.effectiveType }
  const { cls, source } = classify(figures, hint)
  return { cls, tier: tierOf(figures, hint), source, rttMs: st.rtt == null ? null : Math.round(st.rtt), mbps: st.mbps == null ? null : Math.round(st.mbps * 100) / 100, rttN: st.rttN, mbpsN: st.mbpsN }
}
export const netClass = () => snapshot().cls
export const netTier = () => snapshot().tier

export function onNetChange(f: () => void) { subs.add(f); return () => { subs.delete(f) } }

/** API calls: Supabase REST, RPC, auth and edge functions. Their duration is what a member waits for. */
const isApi = (u: string) => /\/(rest|functions|auth)\/v1\//.test(u)

/** Reads one Resource Timing entry (exported for tests). */
export function noteEntry(e: { name: string; duration: number; transferSize?: number; responseStart?: number; startTime: number; initiatorType?: string; workerStart?: number }) {
  if (!(e.duration > 0) || (e.workerStart ?? 0) > 0) return           // answered by the service worker: not the network
  // transferSize is what crossed the network: 0 for the browser cache, and for other sites that do not allow timing.
  const bytes = e.transferSize ?? 0
  if (bytes >= MIN_BYTES && e.responseStart && e.responseStart > e.startTime) {
    // Download time only (from the first byte), so latency does not drag the throughput figure down.
    const ms = e.startTime + e.duration - e.responseStart
    if (ms > 20) noteThroughput((bytes * 8) / (ms / 1000))
  }
  if (isApi(e.name) && (e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest' || !e.initiatorType)) noteRtt(e.duration)
}

let started = false
/** Starts listening (once). Cheap: one PerformanceObserver, a few arithmetic operations per request. */
export function startNetworkIntelligence() {
  if (started || typeof window === 'undefined' || typeof PerformanceObserver !== 'function') return
  started = true
  try {
    new PerformanceObserver(list => { for (const e of list.getEntries()) noteEntry(e as PerformanceResourceTiming) }).observe({ type: 'resource', buffered: true })
  } catch { /* old browser: browser hints only */ }
  window.addEventListener('online', changed); window.addEventListener('offline', changed)
  ;(window as unknown as { __vybeNet?: () => NetSnapshot }).__vybeNet = snapshot
}

/** Test helper. */
export const _resetNetwork = () => { rtts.length = 0; st.rtt = null; st.mbps = null; st.rttN = 0; st.mbpsN = 0; lastCls = null; lastTier = null }
