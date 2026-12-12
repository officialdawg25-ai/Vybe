import { useEffect, useRef, useState } from 'react'

/**
 * A post's or reel's song is a separate audio file; the video is the clock. The song never runs on its own:
 *  - it starts only when the video is really playing (the 'playing' event, i.e. frames are moving), never while the video
 *    is still loading, buffering or blocked;
 *  - pause, buffering ('waiting'), an error, 'emptied' or the end of the video pause it at once, and so does a video whose
 *    clock stops moving without saying so (checked every 200 ms);
 *  - after a seek or a loop it jumps to the matching moment of the song;
 *  - while both play, drift is corrected: small offsets by nudging the song's speed (±5 %, inaudible with pitch kept),
 *    larger ones by seeking. Target: under 100 ms of steady offset.
 * Song position = where the creator's chosen moment starts + video time since the trim start (divided by the creator's
 * video speed, because the song was laid at real time), wrapped inside the song's clip so a looping video loops the song
 * with it. If the viewer changes the speed (menu, press-and-hold 2×) the song's own rate follows: video rate ÷ creator speed.
 */
export interface SongClock { start: number; clip: number; trimStart?: number; speed?: number; duration?: number }
export const DRIFT_SEEK_S = 0.25
export const DRIFT_NUDGE_S = 0.04
export const STALL_MS = 400

export function songTimeFor(videoT: number, c: SongClock): number {
  const off = Math.max(0, videoT - (c.trimStart ?? 0)) / (c.speed && c.speed > 0 ? c.speed : 1)
  const room = c.duration && Number.isFinite(c.duration) ? Math.max(0.5, c.duration - c.start) : Infinity
  const clip = Math.min(c.clip > 0 ? c.clip : Infinity, room)
  return c.start + (Number.isFinite(clip) ? off % clip : off)
}

export interface SongBinding { detach: () => void; refresh: () => void }

/** Ties `audio` to `video` as described above. `canPlay` says whether sound is wanted at all (not muted, still current). */
export function bindSong(video: HTMLVideoElement, audio: HTMLAudioElement, clock: () => SongClock, opts: { canPlay: () => boolean; onBlocked?: (blocked: boolean) => void }): SongBinding {
  const expected = () => songTimeFor(video.currentTime, { ...clock(), duration: audio.duration })
  const align = () => { const e = expected(); if (Math.abs(audio.currentTime - e) > 0.03) { try { audio.currentTime = e } catch { /* not seekable yet */ } } }
  const videoRunning = () => !video.paused && !video.ended && video.readyState >= 3 && !video.seeking
  const base = () => { const c = clock().speed; return Math.min(4, Math.max(0.25, (video.playbackRate || 1) / (c && c > 0 ? c : 1))) }
  const start = () => {
    if (!opts.canPlay() || !videoRunning()) { audio.pause(); return }
    align(); audio.playbackRate = base()
    void audio.play().then(() => opts.onBlocked?.(false), () => opts.onBlocked?.(true))
  }
  const stop = () => { if (!audio.paused) audio.pause() }
  const onTime = () => {
    if (audio.paused || !videoRunning()) return
    const d = audio.currentTime - expected()
    if (Math.abs(d) > DRIFT_SEEK_S) align()
    else if (Math.abs(d) > DRIFT_NUDGE_S) audio.playbackRate = base() * (d > 0 ? 0.95 : 1.05)
    else if (audio.playbackRate !== base()) audio.playbackRate = base()
  }
  const onRate = () => { align(); audio.playbackRate = base() }
  const onSeeked = () => { align(); if (videoRunning()) start() }
  const on: [string, () => void][] = [['playing', start], ['pause', stop], ['waiting', stop], ['seeking', stop], ['seeked', onSeeked], ['error', stop], ['emptied', stop], ['ended', stop], ['timeupdate', onTime], ['ratechange', onRate]]
  for (const [e, f] of on) video.addEventListener(e, f)
  // Watchdog: a video can freeze without firing 'waiting' (and then fires no 'timeupdate' either), so every 200 ms check
  // that its clock still moves; if not, hold the song until it does. Also runs the drift check on that tick.
  let lastT = video.currentTime, lastMove = performance.now(), held = false
  const dog = window.setInterval(() => {
    const now = performance.now()
    if (video.currentTime !== lastT) {
      lastT = video.currentTime; lastMove = now
      if (held) { held = false; start() } else onTime()
    } else if (!audio.paused && !video.paused && now - lastMove > STALL_MS) { held = true; stop() }
  }, 200)
  if (videoRunning()) start(); else stop()
  return {
    detach: () => { window.clearInterval(dog); for (const [e, f] of on) video.removeEventListener(e, f); stop() },
    refresh: () => (videoRunning() ? start() : stop()),
  }
}

/* ---------------------------------------------------------------- page-wide: nothing plays in a hidden tab */
const extra = new Set<HTMLMediaElement>()
/** Audio elements that are not in the page (songs) register here so leaving the tab silences them too. */
export const trackAudio = (a: HTMLMediaElement) => { extra.add(a); return () => { extra.delete(a) } }
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return
    document.querySelectorAll('video, audio').forEach(m => (m as HTMLMediaElement).pause())
    extra.forEach(m => m.pause())
  })
}

/**
 * A reel's song as a hook: one audio element per song (released when the reel stops being current), bound to the video
 * element passed in. `enabled` = this reel is the current one; `muted` = the viewer's sound switch.
 */
export function useVideoSong(video: HTMLVideoElement | null, src: string | null, o: { enabled: boolean; muted: boolean; volume?: number; start_ms: number; clip_ms: number; trim_start_ms?: number; speed?: number }) {
  const [blocked, setBlocked] = useState(false)
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const opt = useRef(o); opt.current = o
  const binding = useRef<SongBinding | null>(null)
  useEffect(() => {
    if (!src || !o.enabled) return
    const a = new Audio(); a.preload = 'auto'; a.src = src
    const untrack = trackAudio(a)
    setAudio(a)
    return () => { a.pause(); untrack(); a.removeAttribute('src'); a.load(); setAudio(null) }
  }, [src, o.enabled])
  useEffect(() => {
    if (!video || !audio) return
    const b = bindSong(video, audio, () => ({ start: opt.current.start_ms / 1000, clip: opt.current.clip_ms / 1000, trimStart: (opt.current.trim_start_ms ?? 0) / 1000, speed: opt.current.speed ?? 1 }),
      { canPlay: () => opt.current.enabled && !opt.current.muted, onBlocked: setBlocked })
    binding.current = b
    return () => { b.detach(); binding.current = null }
  }, [video, audio])
  useEffect(() => { if (audio) { audio.muted = o.muted; audio.volume = Math.max(0, Math.min(1, o.volume ?? 1)) } binding.current?.refresh() }, [audio, o.muted, o.volume])
  return { blocked, audio, unblock: () => binding.current?.refresh() }
}

/* ---------------------------------------------------------------- quiet while recording */
let holds = 0
const heldByUs = new Set<HTMLMediaElement>()
/** Media that is the reason for the hold (the member's own recording, a voice or video note they are listening to). */
const exempt = (m: HTMLMediaElement) => m.dataset.ownRecording !== undefined || m.dataset.foreground !== undefined
const shush = (e: Event) => { const m = e.target as HTMLMediaElement; if (holds > 0 && !exempt(m)) { if (!m.paused) heldByUs.add(m); m.pause() } }
const playing = (m: HTMLMediaElement) => !m.paused && !m.ended
const allMedia = () => [...document.querySelectorAll<HTMLMediaElement>('video, audio'), ...extra]

/**
 * Silences the app while the member records a voice note: everything playing is paused (a post's or reel's song stops with
 * its video), and anything that tries to start meanwhile (a feed video scrolling into view, autoplay) is paused straight
 * away. The returned function ends the hold and resumes exactly what was playing before, if it is still on the page and
 * nothing else has started it. Holds nest; media marked data-own-recording (the member's own preview) is left alone.
 */
export function holdMedia(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (holds++ === 0) {
    heldByUs.clear()
    document.addEventListener('play', shush, true)
    for (const m of allMedia()) if (playing(m) && !exempt(m)) { heldByUs.add(m); m.pause() }
    extra.forEach(m => m.addEventListener('play', shush))
  }
  let done = false
  return () => {
    if (done) return; done = true
    if (--holds > 0) return
    document.removeEventListener('play', shush, true)
    extra.forEach(m => m.removeEventListener('play', shush))
    const back = [...heldByUs]; heldByUs.clear()
    // Videos first: a song follows its video by itself (bindSong), so it is only played directly when it has no video.
    for (const m of back) if (m.tagName === 'VIDEO' && m.isConnected && m.paused) void m.play().catch(() => {})
    // Songs outside the page (trackAudio) are bound to a video and resume through it.
    for (const m of back) if (m.tagName !== 'VIDEO' && m.isConnected && m.paused) void m.play().catch(() => {})
  }
}
export const _mediaHeld = () => holds > 0

/**
 * Listening to a voice note or a video note: while it plays, everything else in the app is paused (a feed or reel video,
 * a post's song, another note), and when it ends, is paused or goes away, exactly what was playing before carries on.
 * Mark the element with data-foreground="" and pass it here (call again with null to let go).
 */
export function foregroundMedia(el: HTMLMediaElement | null): () => void {
  if (!el) return () => {}
  let release: (() => void) | null = null
  const let_go = () => { release?.(); release = null }
  const onPlay = () => {
    // Only one note at a time: another note that is playing stops (its own pause handler lets its hold go).
    document.querySelectorAll<HTMLMediaElement>('[data-foreground]').forEach(m => { if (m !== el && !m.paused && !m.muted) m.pause() })
    if (!release) release = holdMedia()
  }
  el.addEventListener('play', onPlay); el.addEventListener('pause', let_go); el.addEventListener('ended', let_go)
  if (!el.paused) onPlay()
  return () => { el.removeEventListener('play', onPlay); el.removeEventListener('pause', let_go); el.removeEventListener('ended', let_go); let_go() }
}
