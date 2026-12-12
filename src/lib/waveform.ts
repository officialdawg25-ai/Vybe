/**
 * Real waveforms for voice notes. The recording itself is decoded once (Web Audio) and reduced to a short list of peak
 * levels, kept in memory for this session per file. Nothing is invented: if the file can't be fetched or decoded, or is too
 * long to decode cheaply, there is no waveform and the player shows a plain line instead.
 */
export const WAVE_BARS = 36
/** Longer notes are not decoded on the phone (the whole file would have to be downloaded first). */
export const WAVE_MAX_MS = 6 * 60_000

const cache = new Map<string, number[] | null>()
const pending = new Map<string, Promise<number[] | null>>()

/** Reduce raw samples to `bars` peaks scaled 0..1 (the loudest bar is 1). Pure, so it is unit-tested. */
export function peaksOf(samples: ArrayLike<number>, bars = WAVE_BARS): number[] {
  const n = samples.length
  if (!n || bars < 1) return []
  const out: number[] = []
  const step = n / bars
  for (let b = 0; b < bars; b++) {
    const from = Math.floor(b * step), to = Math.max(from + 1, Math.floor((b + 1) * step))
    // RMS of the slice, which follows speech better than the single loudest sample.
    let sum = 0, count = 0
    for (let i = from; i < to && i < n; i += 4) { const v = samples[i]; sum += v * v; count++ }
    out.push(count ? Math.sqrt(sum / count) : 0)
  }
  const top = Math.max(...out)
  if (!(top > 0.0005)) return []   // silence or nothing decodable: no waveform rather than a flat fake one
  return out.map(v => Math.round(Math.min(1, v / top) * 100) / 100)
}

/** The waveform for one file, decoded at most once per session. `key` is the storage path (or the URL for local blobs). */
export function waveform(key: string, url: string, ms: number): Promise<number[] | null> {
  if (cache.has(key)) return Promise.resolve(cache.get(key) ?? null)
  const inflight = pending.get(key)
  if (inflight) return inflight
  const Ctx = typeof window !== 'undefined' ? (window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext) : undefined
  if (!Ctx || !(ms > 0) || ms > WAVE_MAX_MS) { cache.set(key, null); return Promise.resolve(null) }
  const job = (async () => {
    try {
      const res = await fetch(url)
      if (!res.ok) return null
      const data = await res.arrayBuffer()
      const ctx = new Ctx(1, 8000, 8000)
      const audio = await ctx.decodeAudioData(data)
      const peaks = peaksOf(audio.getChannelData(0))
      return peaks.length ? peaks : null
    } catch { return null }
  })().then(p => { cache.set(key, p); pending.delete(key); return p })
  pending.set(key, job)
  return job
}
