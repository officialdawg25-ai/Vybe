import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize, Minimize, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { clock, type Moment } from '../lib/conversation'
import { PULSE_SPEEDS, momentNear, threadHeights, threadPath, threadY } from '../lib/pulse'

/** What the conversation says about this video, handed down by the viewer around it (empty outside a post). */
export interface PulseTalk { marks: Moment[]; about: (m: Moment) => { who: string; body: string; friend?: boolean } | null; onMark?: (m: Moment) => void }
export const PulseContext = createContext<PulseTalk>({ marks: [], about: () => null })

const stop = (e: React.SyntheticEvent) => e.stopPropagation()

/**
 * VYBE Pulse, the post-video player's own controls, drawn as one fine line (the Thread).
 * - The timeline is the conversation: a hairline that rises softly where comments talk about that time (lib/pulse). A small
 *   ring marks each such moment; it is filled violet when a friend is among those talking.
 * - Press and drag on it and the Lens opens above your finger: a round window onto that exact frame (decoded from the same
 *   file by a second, silent player), its time, and what people said about it. Let go to play from there; slide up while
 *   holding to play faster.
 * - Tap the video to play or pause; double-tap its left or right side to go back or forward 10 seconds.
 * - Only the time and length are written. Sound, full screen and speed stay small beside them, and everything fades away
 *   while the video plays and comes back on touch.
 * `lensSrc` is the file or native HLS stream the Lens may read; without one (hls.js), the Lens shows the time alone.
 */
export function PulsePlayer({ el, lensSrc, locked }: { el: HTMLVideoElement | null; lensSrc?: string; /** The author turned the sound off. */ locked?: boolean }) {
  const talk = useContext(PulseContext)
  const [t, setT] = useState(0)
  const [dur, setDur] = useState(0)
  const [paused, setPaused] = useState(true)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const [shown, setShown] = useState(true)
  const [scrub, setScrub] = useState<number | null>(null)
  const [flash, setFlash] = useState<{ k: number; what: 'play' | 'pause' | 'back' | 'fwd' } | null>(null)
  const [full, setFull] = useState(false)
  // The Lens's silent player is made on the first scrub and kept, so later scrubs open on a frame at once.
  const [lensOn, setLensOn] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const lens = useRef<HTMLVideoElement>(null)
  const lensWant = useRef<number | null>(null)
  const hide = useRef<number | undefined>(undefined)
  const tap = useRef<{ at: number; x: number; timer?: number } | null>(null)
  const down = useRef<{ x: number; y: number } | null>(null)
  // Where a scrub began, and the speed then: sliding up from there plays faster, sliding back restores it.
  const held = useRef({ y: 0, rate: 1 })

  useEffect(() => {
    if (!el) return
    const sync = () => { setT(el.currentTime || 0); setDur(Number.isFinite(el.duration) ? el.duration : 0); setPaused(el.paused); setMuted(el.muted); setRate(el.playbackRate) }
    sync()
    const evs = ['timeupdate', 'seeked', 'play', 'pause', 'loadedmetadata', 'durationchange', 'volumechange', 'ratechange'] as const
    evs.forEach(n => el.addEventListener(n, sync))
    return () => evs.forEach(n => el.removeEventListener(n, sync))
  }, [el])
  useEffect(() => {
    const f = () => setFull(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', f); return () => document.removeEventListener('fullscreenchange', f)
  }, [])
  // The controls fade while the video plays untouched; paused, scrubbing or with focus inside, they stay.
  const wake = () => {
    setShown(true)
    window.clearTimeout(hide.current)
    hide.current = window.setTimeout(() => { if (!root.current?.contains(document.activeElement) || document.activeElement === document.body) setShown(false) }, 2600)
  }
  useEffect(() => { if (paused || scrub != null) { window.clearTimeout(hide.current); setShown(true) } else wake() }, [paused, scrub]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { window.clearTimeout(hide.current); window.clearTimeout(tap.current?.timer) }, [])

  const heights = useMemo(() => threadHeights(talk.marks, dur), [talk.marks, dur])
  const path = useMemo(() => threadPath(heights), [heights])
  const frac = dur > 0 ? Math.min(1, (scrub ?? t) / dur) : 0
  const show = (what: 'play' | 'pause' | 'back' | 'fwd') => setFlash(f => ({ k: (f?.k ?? 0) + 1, what }))
  const toggle = () => { if (!el) return; if (el.paused) { void el.play().catch(() => {}); show('play') } else { el.pause(); show('pause') } }
  const jump = (d: number) => { if (!el || !(dur > 0)) return; el.currentTime = Math.max(0, Math.min(dur - 0.1, el.currentTime + d)); show(d < 0 ? 'back' : 'fwd') }

  // Lens: a silent second player seeks to the time under the finger. One seek at a time; the newest wish wins.
  const lensSeek = (s: number) => {
    const v = lens.current
    lensWant.current = s
    if (!v || v.seeking || v.readyState < 1) return
    v.currentTime = s
  }
  const onLensSeeked = () => { const v = lens.current, w = lensWant.current; if (v && w != null && Math.abs(v.currentTime - w) > 0.25) v.currentTime = w }
  const at = (clientX: number) => { const r = track.current!.getBoundingClientRect(); return Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width))) * dur }
  const scrubTo = (s: number) => { setScrub(s); setLensOn(true); lensSeek(s) }
  const commit = (s: number) => { if (el) el.currentTime = Math.min(s, Math.max(0, dur - 0.1)); setScrub(null) }

  const slideSpeed = (clientY: number) => {
    if (!el) return
    const up = held.current.y - clientY
    const next = up > 32 ? PULSE_SPEEDS[Math.min(3, Math.floor((up - 32) / 28) + 1)] : held.current.rate
    if (el.playbackRate !== next) el.playbackRate = next
  }
  const nextSpeed = () => { if (el) el.playbackRate = PULSE_SPEEDS[(PULSE_SPEEDS.indexOf(rate as typeof PULSE_SPEEDS[number]) + 1) % PULSE_SPEEDS.length] }

  const near = scrub != null ? momentNear(talk.marks, scrub, Math.max(1.5, dur / 40)) : null
  const said = near ? talk.about(near) : null
  const canFull = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled)

  return (
    <div ref={root} className={`pvl${shown ? ' shown' : ''}${scrub != null ? ' scrubbing' : ''}`} onPointerMove={e => { if (e.pointerType === 'mouse') wake() }} onFocus={() => setShown(true)}>
      {/* The video's own surface: tap to play or pause, double-tap a side to skip. */}
      <div className="pvl-tap" aria-hidden
        onPointerDown={e => { down.current = { x: e.clientX, y: e.clientY } }}
        onPointerUp={e => {
          if (e.pointerType === 'mouse' && e.button !== 0) return
          // A swipe (to the next feed video, or to close) is not a tap.
          const d0 = down.current; down.current = null
          if (d0 && Math.hypot(e.clientX - d0.x, e.clientY - d0.y) > 12) return
          const now = performance.now(), w = e.currentTarget.getBoundingClientRect(), x = (e.clientX - w.left) / w.width
          const prev = tap.current
          if (prev && now - prev.at < 280 && Math.abs(prev.x - x) < 0.2 && (x < 0.38 || x > 0.62)) {
            window.clearTimeout(prev.timer); tap.current = null; jump(x < 0.5 ? -10 : 10); wake(); return
          }
          const timer = window.setTimeout(() => { tap.current = null; toggle(); wake() }, 240)
          tap.current = { at: now, x, timer }
        }} />
      {/* Play and pause stay a real button for keyboards and screen readers; it shows only while paused. */}
      <button type="button" className={`pvl-play${paused && scrub == null ? ' show' : ''}`} aria-label={paused ? 'Play' : 'Pause'} onClick={() => { toggle(); wake() }}>
        {paused ? <Play size={22} fill="currentColor" aria-hidden /> : <Pause size={22} fill="currentColor" aria-hidden />}
      </button>
      {flash && <span key={flash.k} className={`pvl-flash ${flash.what}`} aria-hidden>
        {flash.what === 'play' ? <Play size={30} fill="currentColor" /> : flash.what === 'pause' ? <Pause size={30} fill="currentColor" /> : <b>{flash.what === 'back' ? '−10' : '+10'}</b>}
      </span>}

      <div className="pvl-dock" onPointerDown={stop} onPointerUp={stop}>
        {lensOn && <div className={`pvl-lens${scrub != null ? ' open' : ''}`} style={{ left: `clamp(70px, ${frac * 100}%, calc(100% - 70px))` }} aria-hidden>
          <span className="pvl-lens-o">{lensSrc
            ? <video ref={lens} src={lensSrc} muted playsInline preload="auto" onLoadedMetadata={() => { if (lensWant.current != null && lens.current) lens.current.currentTime = lensWant.current }} onSeeked={onLensSeeked} />
            : <span className="pvl-lens-none" />}</span>
          <b>{clock(scrub ?? t)}</b>
          {rate !== 1 && <span className="pvl-lens-rate">{rate}×</span>}
          {said && <span className={`pvl-lens-said${said.friend ? ' friend' : ''}`}>{said.body}<i>{said.who}</i></span>}
        </div>}

        <div className="pvl-scale">
          {/* Moments: the times people wrote about, as points on the line; each plays from there. */}
          {talk.marks.length > 0 && dur > 0 && <div className="pvl-marks" role="group" aria-label={`Moments: ${talk.marks.length} ${talk.marks.length === 1 ? 'time' : 'times'} people talk about`}>
            {talk.marks.map(m => <button key={m.s} type="button" className={`pvv-mark${Math.abs(t - m.s) < 4 && t >= m.s ? ' on' : ''}${talk.about(m)?.friend ? ' friend' : ''}`} style={{ left: `${(m.s / dur) * 100}%`, top: `${threadY(heights, m.s / dur) - 9}px` }}
              aria-label={`${clock(m.s)}: ${m.ids.length} ${m.ids.length === 1 ? 'comment' : 'comments'}. Play from here`} title={`${clock(m.s)} · ${m.ids.length} ${m.ids.length === 1 ? 'comment' : 'comments'}`}
              onClick={() => { if (el) { el.currentTime = m.s; void el.play().catch(() => {}) } talk.onMark?.(m) }} />)}
          </div>}
          <div ref={track} className="pvl-pulse" role="slider" tabIndex={0} aria-label="Video position" aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(scrub ?? t)} aria-valuetext={`${clock(scrub ?? t)} of ${clock(dur)}`}
            onPointerDown={e => { if (!(dur > 0)) return; e.currentTarget.setPointerCapture(e.pointerId); held.current = { y: e.clientY, rate: el?.playbackRate ?? 1 }; scrubTo(at(e.clientX)) }}
            onPointerMove={e => { if (scrub != null && e.currentTarget.hasPointerCapture(e.pointerId)) { scrubTo(at(e.clientX)); slideSpeed(e.clientY) } }}
            onPointerUp={e => { if (scrub != null) commit(at(e.clientX)) }}
            onPointerCancel={() => setScrub(null)}
            onKeyDown={e => {
              const k = e.key
              if (!el || !(dur > 0)) return
              if (k === 'ArrowRight' || k === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); el.currentTime = Math.max(0, Math.min(dur - 0.1, el.currentTime + (k === 'ArrowRight' ? 5 : -5))) }
              else if (k === 'Home' || k === 'End') { e.preventDefault(); e.stopPropagation(); el.currentTime = k === 'Home' ? 0 : Math.max(0, dur - 0.1) }
              else if (k === ' ' || k === 'Enter') { e.preventDefault(); toggle() }
            }}>
            <svg viewBox="0 0 1000 44" preserveAspectRatio="none" aria-hidden><path className="pvl-thread" d={path} /></svg>
            <svg viewBox="0 0 1000 44" preserveAspectRatio="none" aria-hidden className="pvl-played" style={{ clipPath: `inset(-8px ${(1 - frac) * 100}% -8px 0)` }}>
              <defs><linearGradient id="pvl-glow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f4f1ea" stopOpacity=".16" /><stop offset="1" stopColor="#f4f1ea" stopOpacity="0" /></linearGradient></defs>
              <path d={`${path}L1000 44L0 44Z`} fill="url(#pvl-glow)" />
              <path className="pvl-thread on" d={path} />
            </svg>
            <span className="pvl-head" style={{ left: `${frac * 100}%`, top: `${threadY(heights, frac)}px` }} />
          </div>
        </div>

        <div className="pvl-row">
          <span className="pvl-time" aria-hidden><b>{clock(scrub ?? t)}</b></span>
          <span className="grow" />
          <button type="button" className={`pvl-chip${rate === 1 ? ' quiet' : ''}`} aria-label={`Playback speed ${rate}×`} onClick={nextSpeed}>{rate}×</button>
          {!locked && <button type="button" className="pvl-btn" aria-label={muted ? 'Turn sound on' : 'Turn sound off'} aria-pressed={muted} onClick={() => { if (el) el.muted = !el.muted }}>{muted ? <VolumeX size={17} strokeWidth={1.6} /> : <Volume2 size={17} strokeWidth={1.6} />}</button>}
          {canFull && <button type="button" className="pvl-btn" aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
            else void root.current?.closest('.pvv-stage')?.requestFullscreen?.().catch(() => {})
          }}>{full ? <Minimize size={16} strokeWidth={1.6} /> : <Maximize size={16} strokeWidth={1.6} />}</button>}
          <span className="pvl-time" aria-hidden>{clock(dur)}</span>
        </div>
      </div>
    </div>
  )
}
