import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { noteMedia } from './mediaHealth'

/**
 * Sound but no picture. A phone that cannot decode a video's format (iPhone HEVC on many Android phones), or has run out of
 * video decoders, plays the sound and draws nothing, and reports no error. So the player checks: once a video has really
 * played for a second and a half, at least one frame must have been decoded. If none has, `onBlank` runs once for that
 * video element and the caller moves to another version of the video.
 */
const PLAYED_S = 1.5

/** Pure: whether what was measured means "no picture". Null figures: this browser does not say. */
export const isBlank = (m: { width: number; painted: boolean; decoded: number | null; canPaint: boolean }) =>
  m.width === 0 || (!m.painted && (m.decoded != null ? m.decoded === 0 : m.canPaint))

type Framed = HTMLVideoElement & { requestVideoFrameCallback?: (f: () => void) => number; cancelVideoFrameCallback?: (id: number) => void }
export function useBlankGuard(video: HTMLVideoElement | null, on: boolean, onBlank: () => void) {
  const cb = useRef(onBlank); cb.current = onBlank
  useEffect(() => {
    const v = video as Framed | null
    if (!v || !on) return
    let painted = false, played = 0, last = v.currentTime
    const canPaint = typeof v.requestVideoFrameCallback === 'function'
    const id = canPaint ? v.requestVideoFrameCallback!(() => { painted = true }) : 0
    const t = window.setInterval(() => {
      const d = v.currentTime - last; last = v.currentTime
      if (v.paused || v.seeking || document.hidden || d <= 0 || d > 1.5) return
      played += d
      if (played < PLAYED_S) return
      window.clearInterval(t)
      const decoded = v.getVideoPlaybackQuality?.().totalVideoFrames ?? null
      if (isBlank({ width: v.videoWidth, painted, decoded, canPaint })) { noteMedia('play_video', false, 'playback'); cb.current() }
    }, 400)
    return () => { window.clearInterval(t); if (id) v.cancelVideoFrameCallback?.(id) }
  }, [video, on])
}

/* A phone that failed to draw once is short of decoders: for the rest of the visit only the reel on screen holds a player. */
let short = false
const subs = new Set<() => void>()
export const useShortOfDecoders = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => short)

/**
 * The order in which other versions are tried, for one file:
 *   adaptive stream → the same stream at 480p or less (a lighter decoder) → its single MP4
 *   stored file     → its converted stream, when there is one → its smaller copy → say plainly this phone can't show it
 * `light` and `small` feed the player; `next` is what useBlankGuard calls.
 */
export function useBlankFix(path: string | null | undefined) {
  const [s, set] = useState<{ path: typeof path; light: boolean; small: boolean }>({ path, light: false, small: false })
  const cur = s.path === path ? s : { path, light: false, small: false }
  const next = async (o: { hls: boolean; fail: () => void; rescue: () => Promise<boolean>; hasCopy: boolean; giveUp: () => void }) => {
    if (!short) { short = true; subs.forEach(f => f()) }
    if (o.hls) { if (!cur.light) set({ ...cur, light: true }); else o.fail(); return }
    if (await o.rescue()) return
    if (o.hasCopy && !cur.small) set({ ...cur, small: true }); else o.giveUp()
  }
  return { light: cur.light, small: cur.small, next }
}
/** Tests only. */
export const _resetBlank = () => { short = false }
