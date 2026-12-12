import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Flashlight, FlashlightOff, Mic, MicOff, Pause, Play, RotateCcw, Send, Square, SwitchCamera, Timer, Video, X } from 'lucide-react'
import { useSigned, toast } from '../ui'
import { playSound } from '../lib/sounds'
import { micConstraints } from './VoiceNote'
import { holdMedia } from '../lib/syncAudio'

/** Video notes: short round selfie clips (like voice notes, with your face). One minute at most, about 1 Mbps. */
export const MAX_VIDEO_NOTE_MS = 60_000
const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

/** Best container the browser can record with video: WebM (Chrome, Firefox, Android) or MP4 (Safari). */
export function pickVideoType(): { mime: string; base: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null
  for (const mime of ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']) {
    if (MediaRecorder.isTypeSupported(mime)) { const base = mime.split(';')[0]; return { mime, base, ext: base === 'video/mp4' ? 'mp4' : 'webm' } }
  }
  return null
}
export const videoNoteSupported = () => pickVideoType() !== null && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)

/**
 * Record a video note: a round live preview, tap to record (it stops by itself at one minute; pause and resume as you go,
 * with the microphone, a 3-second timer and, where the camera has one, a light), review it in the circle, then send or redo.
 * The clip is handed over as a Blob; the caller uploads it (comments, unencrypted chats) or encrypts it first (secure chats).
 */
export function VideoNoteButton({ onSend, disabled, label = 'Record a video note' }: { onSend: (clip: { blob: Blob; mime: string; ms: number }) => Promise<void>; disabled?: boolean; label?: string }) {
  const [open, setOpen] = useState(false)
  if (!videoNoteSupported()) return null
  return (
    <>
      <button type="button" className="icon-btn vn-btn" aria-label={label} title={label} disabled={disabled} onClick={() => setOpen(true)}><Video size={20} /></button>
      {/* On the page itself, not inside the composer: a sticky composer would trap it under the header. */}
      {open && createPortal(<VideoNoteRecorder onClose={() => setOpen(false)} onSend={async c => { await onSend(c); setOpen(false) }} />, document.body)}
    </>
  )
}

type TorchCaps = MediaTrackCapabilities & { torch?: boolean }
type RecState = 'starting' | 'ready' | 'countdown' | 'recording' | 'paused' | 'review' | 'sending' | 'error'

function VideoNoteRecorder({ onClose, onSend }: { onClose: () => void; onSend: (clip: { blob: Blob; mime: string; ms: number }) => Promise<void> }) {
  const live = useRef<HTMLVideoElement>(null)
  const replay = useRef<HTMLVideoElement>(null)
  const ring = useRef<HTMLDivElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const rec = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  // Time recorded so far, pauses excluded: what has been banked, plus the running stretch since `since`.
  const banked = useRef(0)
  const since = useRef(0)
  const timer = useRef<number | null>(null)
  const count = useRef<number | null>(null)
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [round, setRound] = useState(0)                           // bumps to restart the camera after Redo
  const [state, setState] = useState<RecState>('starting')
  const [ms, setMs] = useState(0)
  const [clip, setClip] = useState<{ blob: Blob; mime: string; ms: number; url: string } | null>(null)
  const [err, setErr] = useState('')
  const [mic, setMic] = useState(true)
  const [delay, setDelay] = useState(false)                       // a 3-second countdown before recording starts
  const [left, setLeft] = useState(0)
  const [torchable, setTorchable] = useState(false)
  const [torch, setTorch] = useState(false)
  const [playing, setPlaying] = useState(true)

  const elapsed = () => banked.current + (rec.current?.state === 'recording' ? Date.now() - since.current : 0)
  const stopTracks = () => { stream.current?.getTracks().forEach(t => t.stop()); stream.current = null }
  useEffect(() => {
    let alive = true
    setState('starting'); setTorch(false); setTorchable(false)
    navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 720 }, height: { ideal: 720 } }, audio: micConstraints })
      .then(s => {
        if (!alive) { s.getTracks().forEach(t => t.stop()); return }
        stopTracks(); stream.current = s
        s.getAudioTracks().forEach(t => { t.enabled = mic })
        // A light only where the camera really has one (most back cameras on phones; never assumed).
        const v = s.getVideoTracks()[0]
        setTorchable(Boolean(v && typeof v.getCapabilities === 'function' && (v.getCapabilities() as TorchCaps).torch))
        if (live.current) { live.current.srcObject = s; void live.current.play().catch(() => {}) }
        setState('ready')
      })
      .catch(() => { if (alive) { setErr('Allow the camera and microphone to record a video note.'); setState('error') } })
    return () => { alive = false }
  }, [facing, round]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); if (count.current) clearInterval(count.current); if (rec.current && rec.current.state !== 'inactive') rec.current.stop(); stopTracks() }, [])
  // While the sheet is open, everything playing in the app is paused so it is not recorded; it carries on when it closes.
  useEffect(() => holdMedia(), [])
  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url) }, [clip])

  const toggleMic = () => { const on = !mic; setMic(on); stream.current?.getAudioTracks().forEach(t => { t.enabled = on }) }
  const toggleTorch = async () => {
    const v = stream.current?.getVideoTracks()[0]
    if (!v) return
    try { await v.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }); setTorch(t => !t) } catch { toast('The light could not be switched on.') }
  }

  const begin = () => {
    const type = pickVideoType(); if (!type || !stream.current) return
    chunks.current = []; banked.current = 0
    const r = new MediaRecorder(stream.current, { mimeType: type.mime, videoBitsPerSecond: 900_000, audioBitsPerSecond: 64_000 })
    rec.current = r
    r.ondataavailable = e => { if (e.data.size) chunks.current.push(e.data) }
    r.onstop = () => {
      if (timer.current) clearInterval(timer.current)
      const took = Math.min(banked.current, MAX_VIDEO_NOTE_MS)
      const blob = new Blob(chunks.current, { type: type.base })
      if (took < 800 || !blob.size) { toast('Hold on a little longer to record.'); setState('ready'); return }
      setClip({ blob, mime: type.base, ms: took, url: URL.createObjectURL(blob) }); setPlaying(true); setState('review')
    }
    r.start(250); since.current = Date.now(); setMs(0); setState('recording'); playSound('record')
    timer.current = window.setInterval(() => { const t = elapsed(); setMs(t); if (t >= MAX_VIDEO_NOTE_MS && r.state === 'recording') stop() }, 200)
  }
  const start = () => {
    if (!delay) { begin(); return }
    setState('countdown'); setLeft(3)
    let n = 3
    count.current = window.setInterval(() => { n -= 1; if (n <= 0) { clearInterval(count.current!); count.current = null; begin() } else setLeft(n) }, 1000)
  }
  const cancelCountdown = () => { if (count.current) clearInterval(count.current); count.current = null; setState('ready') }
  const pause = () => { const r = rec.current; if (r?.state !== 'recording') return; r.pause(); banked.current += Date.now() - since.current; setMs(banked.current); setState('paused') }
  const resume = () => { const r = rec.current; if (r?.state !== 'paused') return; r.resume(); since.current = Date.now(); setState('recording') }
  const stop = () => {
    const r = rec.current
    if (!r || r.state === 'inactive') return
    if (r.state === 'recording') banked.current += Date.now() - since.current
    r.stop()
  }
  const redo = () => { setClip(null); setState('starting'); setRound(r => r + 1) }
  const send = async () => {
    if (!clip) return
    setState('sending')
    try { await onSend({ blob: clip.blob, mime: clip.mime, ms: clip.ms }); stopTracks() } catch (e) { toast((e as Error).message || 'The video note could not be sent.'); setState('review') }
  }
  const togglePlay = () => { const v = replay.current; if (!v) return; if (v.paused) { void v.play(); setPlaying(true) } else { v.pause(); setPlaying(false) } }

  const reviewing = state === 'review' || state === 'sending'
  const taking = state === 'recording' || state === 'paused'
  const pct = reviewing ? undefined : (ms / MAX_VIDEO_NOTE_MS) * 100
  const status = taking ? `${fmt(ms)} · ${fmt(Math.max(0, MAX_VIDEO_NOTE_MS - ms))} left${state === 'paused' ? ' · paused' : ''}${mic ? '' : ' · mic off'}`
    : reviewing ? `${fmt(clip?.ms ?? 0)} recorded${mic ? '' : ' · without sound'}`
    : state === 'countdown' ? `Recording in ${left}…`
    : state === 'error' ? err : state === 'starting' ? 'Starting the camera…' : 'Tap the button to record, up to a minute'

  return (
    <div className="vn-sheet" role="dialog" aria-modal="true" aria-label="Record a video note">
      <div className="vn-top">
        <button className="vn-tool" aria-label="Close" onClick={() => { stopTracks(); onClose() }}><X size={22} /></button>
        <b className="vn-title">Video note</b>
        <span className="vn-top-r">
          {!reviewing && <button className={`vn-tool${delay ? ' on' : ''}`} aria-pressed={delay} aria-label="3-second timer" title="3-second timer" disabled={state !== 'ready'} onClick={() => setDelay(d => !d)}><Timer size={20} /><small>3s</small></button>}
          {!reviewing && torchable && <button className={`vn-tool${torch ? ' on' : ''}`} aria-pressed={torch} aria-label={torch ? 'Turn the light off' : 'Turn the light on'} onClick={() => void toggleTorch()}>{torch ? <Flashlight size={20} /> : <FlashlightOff size={20} />}</button>}
        </span>
      </div>

      <div ref={ring} className={`vn-circle${state === 'recording' ? ' rec' : ''}${state === 'paused' ? ' paused' : ''}${reviewing ? ' review' : ''}`} style={pct != null ? { ['--p' as string]: `${pct}` } : undefined}
        onClick={reviewing ? togglePlay : undefined} role={reviewing ? 'button' : undefined} aria-label={reviewing ? (playing ? 'Pause your video note' : 'Play your video note') : undefined}>
        {!reviewing && <video ref={live} data-own-recording="" muted playsInline autoPlay className={facing === 'user' ? 'mirror' : ''} aria-label="Camera preview" />}
        {reviewing && clip && <video ref={replay} src={clip.url} data-own-recording="" playsInline autoPlay loop controls={false} aria-label="Your video note"
          onTimeUpdate={e => { const v = e.currentTarget, d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : clip.ms / 1000; if (ring.current && d > 0) ring.current.style.setProperty('--p', String(Math.min(100, (v.currentTime / d) * 100))) }} />}
        {state === 'recording' && <span className="vn-live" aria-hidden><i /> REC</span>}
        {state === 'paused' && <span className="vn-veil" aria-hidden><Pause size={34} fill="currentColor" /></span>}
        {state === 'countdown' && <span className="vn-veil vn-count" key={left} aria-hidden>{left}</span>}
        {reviewing && !playing && <span className="vn-veil" aria-hidden><Play size={34} fill="currentColor" /></span>}
      </div>
      <p className="vnote-time" role="status">{status}</p>

      <div className="vn-controls">
        <span className="vn-slot">
          {(state === 'ready' || state === 'countdown') && <button className={`vn-tool lg${mic ? '' : ' off'}`} aria-pressed={!mic} aria-label={mic ? 'Turn the microphone off' : 'Turn the microphone on'} onClick={toggleMic}>{mic ? <Mic size={22} /> : <MicOff size={22} />}</button>}
          {state === 'recording' && <button className="vn-tool lg" aria-label="Pause recording" onClick={pause}><Pause size={22} fill="currentColor" /></button>}
          {state === 'paused' && <button className="vn-tool lg on" aria-label="Resume recording" onClick={resume}><Play size={22} fill="currentColor" /></button>}
          {reviewing && <button className="vn-tool lg" aria-label="Redo" title="Redo" disabled={state === 'sending'} onClick={redo}><RotateCcw size={22} /></button>}
        </span>
        <span className="vn-slot mid">
          {state === 'ready' && <button className="vn-rec" aria-label="Start recording" onClick={start}><span /></button>}
          {state === 'countdown' && <button className="vn-rec wait" aria-label="Cancel the countdown" onClick={cancelCountdown}><X size={26} /></button>}
          {taking && <button className="vn-rec on" aria-label="Stop recording" onClick={stop}><Square size={22} fill="currentColor" /></button>}
          {reviewing && <button className="vn-send" aria-label="Send" disabled={state === 'sending'} onClick={() => void send()}>{state === 'sending' ? <span className="spinner" aria-hidden /> : <Send size={24} />}</button>}
        </span>
        <span className="vn-slot">
          {(state === 'ready' || state === 'countdown' || state === 'starting') && <button className="vn-tool lg" aria-label="Switch camera" disabled={state !== 'ready'} onClick={() => setFacing(f => (f === 'user' ? 'environment' : 'user'))}><SwitchCamera size={22} /></button>}
          {taking && <button className={`vn-tool lg${mic ? '' : ' off'}`} aria-pressed={!mic} aria-label={mic ? 'Turn the microphone off' : 'Turn the microphone on'} onClick={toggleMic}>{mic ? <Mic size={22} /> : <MicOff size={22} />}</button>}
          {reviewing && <button className="vn-tool lg" aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay}>{playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}</button>}
        </span>
      </div>
    </div>
  )
}

/** A video note as received: a round clip that plays muted in place; tap to hear it. */
export function VideoNotePlayer({ path, url: given, ms }: { path?: string | null; url?: string | null; ms?: number | null }) {
  const signed = useSigned(given ? null : path ?? null)
  const url = given ?? signed
  const v = useRef<HTMLVideoElement>(null)
  const [sound, setSound] = useState(false)
  // Listening with sound: everything else waits (holdMedia) and the note plays once, then goes back to its silent loop
  // and whatever was playing before carries on.
  useEffect(() => {
    const el = v.current
    if (!sound || !el) return
    document.querySelectorAll<HTMLMediaElement>('[data-foreground]').forEach(m => { if (m !== el && !m.paused && !m.muted) m.pause() })
    const release = holdMedia()
    el.loop = false
    const done = () => setSound(false)
    el.addEventListener('ended', done)
    return () => { el.removeEventListener('ended', done); el.loop = true; el.muted = true; if (el.isConnected) void el.play().catch(() => {}); release() }
  }, [sound])
  const ring = useRef<HTMLSpanElement>(null)
  if (!url) return <span className="vn-bubble skeleton" aria-hidden />
  return (
    <button type="button" className={`vn-bubble${sound ? ' on' : ''}`} aria-label={sound ? 'Mute video note' : `Play video note${ms ? `, ${fmt(ms)}` : ''} with sound`}
      onClick={() => { const el = v.current; if (!el) return; const next = !sound; el.muted = !next; if (next) { el.currentTime = 0; void el.play() } setSound(next) }}>
      <video ref={v} src={`${url}#t=0.1`} data-foreground="" muted autoPlay loop playsInline preload="auto"
        onTimeUpdate={e => { const el = e.currentTarget, d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : (ms ?? 0) / 1000; if (ring.current && d > 0) ring.current.style.setProperty('--p', String(Math.min(1, el.currentTime / d))) }} />
      {/* While it plays with sound, a thin ring traces how far through the note you are. */}
      <span ref={ring} className="vn-ring" aria-hidden />
      {!sound && <span className="vnote-play" aria-hidden><Play size={18} fill="currentColor" /></span>}
      {ms ? <span className="vn-dur" aria-hidden>{fmt(ms)}</span> : null}
    </button>
  )
}
