import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { bindSong, trackAudio, type SongBinding } from './syncAudio'

/**
 * Sound in the feed, Instagram style: one switch for every feed video and every post's song. It starts off (browsers only
 * allow sound after a tap); one tap on any speaker turns it on for the whole feed, and from then on the song of the post
 * you are looking at plays by itself (from the moment its author chose) and stops when you scroll past.
 * When the post shows a video, that video is the song's clock (lib/syncAudio): the song waits for the video's first frames,
 * pauses whenever the video pauses or buffers, and follows its seeks and loops. A photo post's song simply plays.
 */
/**
 * Feed videos and songs play WITH sound by default (there is no speaker button). The member can turn this off in Settings
 * ("Play feed videos with sound", kept on this device). When the browser refuses sound before the first touch, the video
 * starts silent (soundRefused) and its sound comes on with the first tap or key press anywhere.
 */
const PREF = 'vybe:feed-sound'
export const feedSoundPref = () => { try { return localStorage.getItem(PREF) !== 'off' } catch { return true } }
let muted = !feedSoundPref()
let refused = false
const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())
export const setFeedMuted = (m: boolean) => { muted = m; if (m) audio?.pause(); else void resume(); emit() }
/** Settings: sound on or off for feed videos and songs, on this device. */
export function setFeedSoundPref(on: boolean) {
  try { if (on) localStorage.removeItem(PREF); else localStorage.setItem(PREF, 'off') } catch { /* kept for this visit */ }
  refused = false; setFeedMuted(!on)
}
/** A feed video's play() with sound was refused (no touch yet): go silent until the first touch. */
export function soundRefused() { if (!muted) { refused = true; setFeedMuted(true) } }
if (typeof window !== 'undefined') {
  const unblock = () => { if (refused && feedSoundPref()) { refused = false; setFeedMuted(false) } }
  for (const ev of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(ev, unblock, { passive: true, capture: true })
}
export const useFeedMuted = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => muted)

/* ---------------------------------------------------------------- one song at a time */
interface Song { src: () => Promise<string | null>; start: number; clip: number; title?: string | null; artist?: string | null; artwork?: string | null }
const songs = new Map<string, Song>()
const ratios = new Map<string, number>()
let audio: HTMLAudioElement | null = null
let owner: string | null = null          // the post whose song is (or would be, when unmuted) playing
let ready: { id: string; url: string } | null = null
let playing = false
const clocks = new Map<string, HTMLVideoElement>()   // post → the video currently shown on it (its active slide)
let binding: SongBinding | null = null
const setPlaying = (p: boolean) => { if (playing !== p) { playing = p; emit(); session() } }
export const useFeedSongOwner = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => `${owner ?? ''}|${playing ? 1 : 0}`)

const untracks = new WeakMap<HTMLAudioElement, () => void>()
/** A song player. Several exist at once (the one playing, and a few loaded ahead), but only `audio` is ever heard. */
function make() {
  const a = new Audio(); a.preload = 'auto'; untracks.set(a, trackAudio(a))
  a.addEventListener('timeupdate', () => {
    if (a !== audio) return
    const s = owner ? songs.get(owner) : null; if (!s || binding) return   // a bound song loops with its video
    if (a.currentTime >= s.start + s.clip || (a.duration && a.currentTime >= a.duration - 0.05)) a.currentTime = s.start
  })
  a.addEventListener('playing', () => { if (a === audio) setPlaying(true) })
  a.addEventListener('pause', () => { if (a === audio) setPlaying(false) })
  return a
}
function discard(a: HTMLAudioElement) { a.pause(); untracks.get(a)?.(); a.removeAttribute('src'); a.load() }
function el() { return (audio ??= make()) }

/* ---------------------------------------------------------------- loaded ahead, so a song starts the moment its post does */
// Songs of the posts coming up (and the one just scrolled past) are fetched and buffered before they are needed: when a
// post becomes the one on screen its song is already there, instead of being signed and downloaded only then (which made
// it start late, after the video, or not until the post had been scrolled past and back).
const WARM_MAX = 4
const warm = new Map<string, { url: string; a: HTMLAudioElement }>()
const warming = new Set<string>()
const thrifty = () => { const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection; return Boolean(c?.saveData) }
function keepWarm(id: string, url: string, a: HTMLAudioElement) {
  const old = warm.get(id); if (old && old.a !== a) discard(old.a)
  warm.delete(id); warm.set(id, { url, a })
  while (warm.size > WARM_MAX) { const [k, v] = warm.entries().next().value as [string, { url: string; a: HTMLAudioElement }]; warm.delete(k); discard(v.a) }
}
async function prewarm(id: string) {
  if (warm.has(id) || warming.has(id) || ready?.id === id || thrifty()) return
  const s = songs.get(id); if (!s) return
  warming.add(id)
  try {
    const url = await s.src()
    if (!url || !songs.has(id) || ready?.id === id || warm.has(id)) return
    const a = make(); a.src = url
    a.addEventListener('loadedmetadata', () => { try { if (a !== audio) a.currentTime = s.start } catch { /* not seekable yet */ } }, { once: true })
    a.load()
    keepWarm(id, url, a)
  } catch { /* it loads when needed instead */ } finally { warming.delete(id) }
}
function dropWarm(id: string) { const w = warm.get(id); if (w) { warm.delete(id); discard(w.a) } }
/** Ties the song to the owner's video, if it shows one; otherwise nothing is bound and the song plays freely. */
function rebind() {
  binding?.detach(); binding = null
  const id = owner, v = id ? clocks.get(id) : undefined, s = id ? songs.get(id) : undefined
  if (!id || !v || !s || !audio || ready?.id !== id) return
  binding = bindSong(v, audio, () => ({ start: s.start, clip: s.clip }), { canPlay: () => owner === id && !held, onBlocked: () => { /* waits for the next tap anywhere (see wake below) */ } })
}
/** Start (or continue) the owner's song. Called from a tap too, so it does as little as possible before play(). */
async function resume() {
  const id = owner, s = id ? songs.get(id) : null
  if (!id || !s || held) return
  if (ready?.id !== id) {
    const w = warm.get(id)
    if (w) {
      // Already loaded ahead: switch to it at once, no network wait.
      warm.delete(id)
      if (audio && audio !== w.a) audio.pause()
      audio = w.a; ready = { id, url: w.url }
      if (Math.abs(audio.currentTime - s.start) > 0.25 && audio.readyState >= 1) { try { audio.currentTime = s.start } catch { /* not seekable yet */ } }
    } else {
      const a = el()
      const url = await s.src(); if (!url || owner !== id) return
      ready = { id, url }; a.src = url; a.currentTime = s.start
    }
    applyLevel()
    rebind()
  }
  applyLevel()
  const a = el()
  if (!binding) rebind()                                      // after a deliberate pause the binding was released
  if (binding) { binding.refresh(); return }                  // plays only once (and while) the video really plays
  try { await a.play() } catch { /* the browser wants a tap first: the next tap anywhere starts it (wake below) */ }
}
/** PostMedia reports the video on screen for a post (null for a photo); the song follows it. */
export function setFeedClock(id: string, v: HTMLVideoElement | null) {
  if ((clocks.get(id) ?? null) === v) return
  if (v) clocks.set(id, v); else clocks.delete(id)
  if (owner !== id) return
  rebind()
  if (!binding && !held && ready?.id === id) void audio?.play().catch(() => {})
}
/**
 * Songs play by themselves while their post is on screen (there is no speaker button to press). Browsers only allow sound
 * after the person has touched the page once, so a refused start is retried on every tap or key press until it works.
 *
 * Volume and the phone's own controls ("special handling"):
 *  - The song is a normal media element, so the phone's volume buttons change its loudness like any music app.
 *  - It also registers with the Media Session: the lock screen / notification shade / headphones show the song's title,
 *    artist and artwork, and their play, pause, next and previous buttons work (next / previous move to the next or
 *    previous post with a song). Pausing there is respected: the feed does not start it again until you press play or a
 *    different post becomes the one on screen.
 *  - Keyboards with media keys (and remote controls that send them): volume up / down change the feed's song volume in
 *    steps of 10 % (remembered on this device) and mute toggles it; a small indicator shows the level.
 * Browsers do not tell web pages when the hardware volume buttons are pressed, so the page never reads or changes the
 * phone's own volume.
 */
let held = false                                     // paused on purpose (media controls or the mute key)
const LEVEL_KEY = 'vybe:song-volume'
let level = (() => { try { const v = Number(localStorage.getItem(LEVEL_KEY)); return Number.isFinite(v) && v > 0 && v <= 1 ? v : 1 } catch { return 1 } })()
let silenced = false
function applyLevel() { if (audio) { audio.volume = level; audio.muted = silenced } }
export const songLevel = () => ({ level, muted: silenced, held })
let hud: HTMLDivElement | null = null, hudTimer = 0
function showLevel() {
  if (typeof document === 'undefined') return
  if (!hud) { hud = document.createElement('div'); hud.className = 'vol-hud'; hud.setAttribute('role', 'status'); hud.setAttribute('aria-live', 'polite'); document.body.appendChild(hud) }
  const pct = silenced ? 0 : Math.round(level * 100)
  hud.innerHTML = `<span class="vol-hud-ico" aria-hidden="true">${pct === 0 ? '🔇' : pct < 50 ? '🔉' : '🔊'}</span><span class="vol-hud-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><span class="sr-only">Song volume ${pct} percent</span>`
  hud.classList.add('on'); window.clearTimeout(hudTimer); hudTimer = window.setTimeout(() => hud?.classList.remove('on'), 1300)
}
function setLevel(next: number) {
  level = Math.round(Math.min(1, Math.max(0, next)) * 10) / 10
  silenced = level === 0
  if (level > 0) { try { localStorage.setItem(LEVEL_KEY, String(level)) } catch { /* not remembered */ } }
  applyLevel(); showLevel()
  if (!silenced && owner && audio?.paused && !held) { if (binding) binding.refresh(); else void resume() }
}
function hold(on: boolean) {
  held = on
  if (on) { binding?.detach(); binding = null; audio?.pause() }
  else void resume()                                   // same file, same moment: no reload
  session()
}
/** Next / previous post that has a song, for the lock-screen and headphone buttons. */
function step(dir: 1 | -1) {
  if (typeof document === 'undefined') return
  const cards = [...document.querySelectorAll<HTMLElement>('[data-song-post]')]
  const i = cards.findIndex(c => c.dataset.songPost === owner)
  const next = cards[i + dir] ?? null
  next?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}
/** Tells the phone what is playing, and wires its buttons. */
function session() {
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined
  if (!ms) return
  const s = owner ? songs.get(owner) : null
  try {
    if (s && typeof MediaMetadata !== 'undefined') ms.metadata = new MediaMetadata({ title: s.title || 'Song', artist: s.artist || 'VYBE', album: 'VYBE', artwork: s.artwork ? [{ src: s.artwork, sizes: '512x512' }] : [] })
    ms.playbackState = !s ? 'none' : held || !playing ? 'paused' : 'playing'
  } catch { /* some browsers have a partial Media Session */ }
}
if (typeof window !== 'undefined') {
  const wake = (e: Event) => {
    if (e.type === 'keydown') {
      const k = (e as KeyboardEvent).key
      if (k === 'AudioVolumeUp' || k === 'VolumeUp') { if (held) hold(false); setLevel((silenced ? 0 : level) + 0.1); return }
      if (k === 'AudioVolumeDown' || k === 'VolumeDown') { setLevel(level - 0.1); return }
      if (k === 'AudioVolumeMute' || k === 'VolumeMute') { if (held || silenced) { silenced = false; if (level === 0) level = 0.5; applyLevel(); hold(false) } else { silenced = true; applyLevel(); hold(true) } showLevel(); return }
    }
    if (held) return                                                    // a deliberate pause is not undone by an ordinary tap
    if (owner && audio && audio.paused) { applyLevel(); if (binding) binding.refresh(); else void resume() } else if (owner && !audio) void resume()
  }
  for (const ev of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(ev, wake, { passive: true, capture: true })
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined
  const on = (a: MediaSessionAction, f: MediaSessionActionHandler) => { try { ms?.setActionHandler(a, f) } catch { /* action not supported */ } }
  on('play', () => hold(false)); on('pause', () => hold(true)); on('stop', () => hold(true))
  on('nexttrack', () => step(1)); on('previoustrack', () => step(-1))
}
/**
 * How much of a post's "viewpoint" is on screen, 0..1: its photo or video when it has one (the same rule that starts the
 * video, so song and video start together), otherwise the post itself. A viewpoint taller than the screen counts as fully
 * in view once it fills the screen, so long posts (polls, quizzes, vibe choices, long captions) still get their song.
 */
export function coverage(visible: number, height: number, screen: number): number {
  if (!(visible > 0) || !(height > 0) || !(screen > 0)) return 0
  return Math.min(1, visible / Math.min(height, screen))
}
export const SONG_ON = 0.6          // the post on screen: the same 60% that starts a feed video
export const SONG_KEEP = 0.45       // the playing song keeps going until its post is clearly leaving (no flicker at the edge)
/** Which post's song plays: the most-covered at SONG_ON or more; the current one keeps it down to SONG_KEEP. Pure. */
export function pickOwner(cover: Map<string, number>, current: string | null): string | null {
  let best: string | null = null, r = SONG_ON
  for (const [id, v] of cover) if (v >= r) { best = id; r = v }
  if (!best && current && (cover.get(current) ?? 0) >= SONG_KEEP) return current
  return best
}
/** The post with a song most in view owns the sound. */
function choose() {
  const best = pickOwner(ratios, owner)
  if (best === owner) return
  // The song being left stays loaded (paused where it is) for a quick scroll back.
  if (audio && ready) { binding?.detach(); binding = null; audio.pause(); keepWarm(ready.id, ready.url, audio); audio = null }
  owner = best; ready = null; held = false
  binding?.detach(); binding = null
  audio?.pause()
  emit(); session()
  if (best) void resume()
}

/** Attach to a post with a song: plays it while it is the post on screen and the feed's sound is on. */
export function useFeedSong(id: string, song: Song | null) {
  const ref = useRef<HTMLElement | null>(null)
  const key = useFeedSongOwner()
  const isMuted = useFeedMuted()
  const [, force] = useState(0)
  useEffect(() => {
    const node = ref.current
    if (!song || !node || typeof IntersectionObserver === 'undefined') return
    songs.set(id, song)
    // Measured on the post's photo or video (where the eye is), otherwise on the post; fine steps so it is never stale.
    const target = node.querySelector<HTMLElement>('.igp-media') ?? node
    const steps = Array.from({ length: 21 }, (_, i) => i / 20)
    const io = new IntersectionObserver(([e]) => {
      ratios.set(id, e.isIntersecting ? coverage(e.intersectionRect.height, e.boundingClientRect.height, e.rootBounds?.height ?? window.innerHeight) : 0)
      choose()
    }, { threshold: steps })
    io.observe(target)
    // Coming up within about a screen: load the song now so it is ready when the post arrives.
    const near = new IntersectionObserver(([e]) => { if (e.isIntersecting) void prewarm(id) }, { rootMargin: '120% 0px' })
    near.observe(node)
    force(n => n + 1)
    return () => { io.disconnect(); near.disconnect(); ratios.delete(id); songs.delete(id); clocks.delete(id); dropWarm(id); if (owner === id) { owner = null; ready = null; binding?.detach(); binding = null; audio?.pause(); emit() } }
  }, [id, Boolean(song)]) // eslint-disable-line react-hooks/exhaustive-deps
  const [who, on] = key.split('|')
  const active = who === id
  return {
    ref,
    active,
    playing: active && on === '1',
    muted: isMuted,
    /** Kept for callers that still want it; the post card no longer shows a speaker. */
    toggle: () => { if (isMuted) { if (owner !== id) { binding?.detach(); binding = null } owner = id; ready = ready?.id === id ? ready : null; setFeedMuted(false) } else if (active) setFeedMuted(true); else { binding?.detach(); binding = null; owner = id; ready = null; emit(); void resume() } },
  }
}
