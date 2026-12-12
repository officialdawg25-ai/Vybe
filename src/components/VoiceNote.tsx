import { useEffect, useRef, useState } from 'react'
import { Mic, Pause, Play, Send, Square, Trash2 } from 'lucide-react'
import { discardUploads, uploadToR2 } from '../lib/media'
import { useSigned, errMsg, toast } from '../ui'
import { playSound } from '../lib/sounds'
import { foregroundMedia, holdMedia } from '../lib/syncAudio'
import { waveform } from '../lib/waveform'
import { VOICE_BITRATE, canRecord, recordingMic, startRecording, type Recording } from '../lib/voiceRec'

/** Voice notes have no time limit. Recording stops by itself only when the file nears the storage upload limit. */
export const MAX_VOICE_BYTES = 48 * 1024 * 1024
export { VOICE_BITRATE, pickRecorderType } from '../lib/voiceRec'
const fmt = (ms: number) => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}` }

/** Microphone settings for recordings (voice and video notes): see lib/voiceRec. */
export const micConstraints = recordingMic

/**
 * Record as long as you like (pause and resume too), review, then send as a voice note. From the moment recording starts
 * until the note is sent or thrown away, everything playing in the app is paused (holdMedia) so it is not recorded, then
 * it carries on where it was. In the Android app the phone's own recorder is used (lib/voiceRec): full quality, not call mode.
 */
export function VoiceRecorder({ uid, onSend, onBlob, disabled }: { uid: string; onSend: (audio: { path: string; ms: number }) => Promise<void>; /** Hands over the raw recording instead of uploading it (used by end-to-end encrypted chats). */ onBlob?: (clip: { blob: Blob; mime: string; ms: number }) => Promise<void>; disabled?: boolean }) {
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'paused' | 'review'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [busy, setBusy] = useState(false)
  const [clip, setClip] = useState<{ blob: Blob; base: string; ms: number; url: string } | null>(null)
  const rec = useRef<Recording | null>(null)
  const quiet = useRef<(() => void) | null>(null)
  const acc = useRef(0), since = useRef(0)            // recorded time before the current run, and when the current run began
  const tick = useRef<number | null>(null)
  const supported = canRecord()
  const now = () => acc.current + (since.current ? performance.now() - since.current : 0)
  // At the recorder's bit rate, the length that fills MAX_VOICE_BYTES (the phone's recorder reports no sizes as it goes).
  const maxMs = (MAX_VOICE_BYTES * 8 / VOICE_BITRATE) * 1000 * 0.97

  const stopTick = () => { if (tick.current) window.clearInterval(tick.current); tick.current = null }
  const unquiet = () => { quiet.current?.(); quiet.current = null }
  useEffect(() => () => { stopTick(); rec.current?.cancel(); rec.current = null; unquiet() }, [])
  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url) }, [clip])

  const start = async () => {
    if (state !== 'idle') return
    setState('starting')
    quiet.current?.(); quiet.current = holdMedia()          // silence the app before the microphone opens
    try {
      rec.current = await startRecording({ maxBytes: MAX_VOICE_BYTES, onLimit: () => { toast('That is the longest a single voice note can be. Send it and record another to continue.'); void stop() } })
      acc.current = 0; since.current = performance.now()
      setElapsed(0); setState('recording'); playSound('record')
      tick.current = window.setInterval(() => {
        const t = now(); setElapsed(t)
        if (rec.current?.native && t >= maxMs) { toast('That is the longest a single voice note can be. Send it and record another to continue.'); void stop() }
      }, 200)
    } catch (e) {
      rec.current = null; unquiet(); setState('idle')
      toast(errMsg(e))
    }
  }
  const stop = async () => {
    const r = rec.current; if (!r) return
    rec.current = null; stopTick(); since.current = 0
    playSound('stop')
    try {
      const c = await r.stop()
      setClip({ ...c, url: URL.createObjectURL(c.blob) }); setState('review')      // still quiet while the member listens back
    } catch (e) { unquiet(); setState('idle'); toast(errMsg(e)) }
  }
  const pause = async () => { const r = rec.current; if (!r || state !== 'recording') return; acc.current = now(); since.current = 0; await r.pause(); setState('paused') }
  const resume = async () => { const r = rec.current; if (!r || state !== 'paused') return; since.current = performance.now(); await r.resume(); setState('recording') }
  const discard = () => { stopTick(); rec.current?.cancel(); rec.current = null; since.current = 0; setClip(null); setState('idle'); unquiet() }
  const send = async () => {
    if (!clip || busy) return
    setBusy(true)
    try {
      if (onBlob) await onBlob({ blob: clip.blob, mime: clip.base, ms: clip.ms })
      else {
        // Straight to Cloudflare R2 (checked by the server: a real recording, 50 MB at most).
        const type = ['audio/mp4', 'audio/ogg', 'audio/webm'].includes(clip.base) ? clip.base : 'audio/webm'
        const path = await uploadToR2(uid, clip.blob.type === type ? clip.blob : new Blob([clip.blob], { type }), {}, 'audio')
        try { await onSend({ path, ms: clip.ms }) } catch (e) { discardUploads('media', [path]); throw e }
      }
      setClip(null); setState('idle'); unquiet()               // sent: whatever was playing carries on
    } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }

  if (!supported) return null
  if (state === 'idle' || state === 'starting') return <button className="icon-btn" type="button" aria-label="Record a voice note" title="Record a voice note" disabled={disabled || state === 'starting'} onClick={start}><Mic size={22} /></button>
  if (state === 'recording' || state === 'paused') {
    return (
      <div className="voice-rec" role="group" aria-label={state === 'paused' ? 'Voice note paused' : 'Recording voice note'}>
        <span className={`rec-dot${state === 'paused' ? ' still' : ''}`} aria-hidden />
        <span className="t-name voice-time" aria-live="off">{fmt(elapsed)}</span>
        <div className="voice-bar" aria-hidden><i className={state === 'recording' ? 'live' : ''} /></div>
        <button className="icon-btn" type="button" aria-label="Cancel recording" onClick={discard}><Trash2 size={20} /></button>
        <button className="icon-btn" type="button" aria-label={state === 'paused' ? 'Resume recording' : 'Pause recording'} onClick={() => void (state === 'paused' ? resume() : pause())}>{state === 'paused' ? <Mic size={20} /> : <Pause size={20} />}</button>
        <button className="btn primary sm" type="button" onClick={() => void stop()}><Square size={14} aria-hidden fill="currentColor" /> Done</button>
      </div>
    )
  }
  return (
    <div className="voice-rec" role="group" aria-label="Review voice note">
      {clip && <audio src={clip.url} data-own-recording="" controls preload="metadata" style={{ height: 36, flex: 1, minWidth: 0 }} />}
      <span className="t-meta">{clip ? fmt(clip.ms) : ''}</span>
      <button className="icon-btn" type="button" aria-label="Discard voice note" onClick={discard} disabled={busy}><Trash2 size={20} /></button>
      <button className="btn primary sm" type="button" onClick={send} disabled={busy}><Send size={14} aria-hidden /> {busy ? 'Sending…' : 'Send'}</button>
    </div>
  )
}

const SPEEDS = [1, 1.5, 2]
/** Playback for a voice note: play/pause, a seek bar that works for long notes, and 1×/1.5×/2× speed. */
export function VoiceNote({ path, ms, src }: { path: string; ms: number; /** A ready-to-play URL (an already-decrypted blob); skips signing the path. */ src?: string | null }) {
  const signed = useSigned(src === undefined ? path : null)
  const url = src === undefined ? signed : src
  const el = useRef<HTMLAudioElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [peaks, setPeaks] = useState<number[] | null>(null)
  const toggle = () => { const a = el.current; if (!a) return; a.paused ? void a.play() : a.pause() }
  const seekTo = (f: number) => { const p = Math.max(0, Math.min(1, f)) * ms; const a = el.current; if (a) a.currentTime = p / 1000; setPos(p) }
  const cycle = () => { const n = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; setSpeed(n); if (el.current) el.current.playbackRate = n }
  // While it plays, the video it sits under (and anything else) waits; it carries on when the note ends or is paused.
  useEffect(() => foregroundMedia(el.current), [url])
  // The waveform is the recording's own (decoded once, when the note comes into view); until then, or if it can't be
  // read, the track is a plain line. Never a made-up shape.
  useEffect(() => {
    const node = track.current
    if (!url || !node) return
    let live = true
    const io = new IntersectionObserver(es => {
      if (!es.some(e => e.isIntersecting)) return
      io.disconnect()
      void waveform(path || url, url, ms).then(p => { if (live) setPeaks(p) })
    }, { rootMargin: '200px' })
    io.observe(node)
    return () => { live = false; io.disconnect() }
  }, [url, path, ms])
  const frac = Math.min(1, pos / Math.max(ms, 1))
  const fromPointer = (e: React.PointerEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); seekTo((e.clientX - r.left) / Math.max(1, r.width)) }
  return (
    <div className={`voice-note${playing ? ' playing' : ''}`} style={{ '--vp': frac } as React.CSSProperties}>
      <button className="vn-play" type="button" onClick={toggle} disabled={!url} aria-label={playing ? 'Pause voice note' : `Play voice note, ${fmt(ms)}`}>{playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}</button>
      <div ref={track} className={`vn-wave${peaks ? ' real' : ''}`} role="slider" tabIndex={url ? 0 : -1} aria-label="Seek voice note" aria-valuemin={0} aria-valuemax={Math.round(ms / 1000)} aria-valuenow={Math.round(pos / 1000)} aria-valuetext={`${fmt(pos)} of ${fmt(ms)}`} aria-disabled={!url}
        onPointerDown={e => { if (!url) return; e.currentTarget.setPointerCapture(e.pointerId); fromPointer(e) }}
        onPointerMove={e => { if (url && e.currentTarget.hasPointerCapture(e.pointerId)) fromPointer(e) }}
        onKeyDown={e => { if (!url) return; const k = e.key; if (k === 'ArrowRight' || k === 'ArrowLeft') { e.preventDefault(); seekTo((pos + (k === 'ArrowRight' ? 5000 : -5000)) / ms) } else if (k === 'Home') { e.preventDefault(); seekTo(0) } else if (k === 'End') { e.preventDefault(); seekTo(1) } }}>
        {peaks
          ? peaks.map((h, i) => <i key={i} className={(i + 0.5) / peaks.length <= frac ? 'on' : undefined} style={{ height: `${Math.max(12, h * 100)}%` }} />)
          : <span className="vn-line" aria-hidden><span /></span>}
      </div>
      <span className="t-meta vn-time">{fmt(playing || pos > 0 ? pos : ms)}</span>
      {ms > 15000 && <button className="vn-speed" type="button" onClick={cycle} aria-label={`Playback speed ${speed}×`}>{speed}×</button>}
      {url && <audio ref={el} src={url} data-foreground="" preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setPos(0) }}
        onTimeUpdate={e => setPos(e.currentTarget.currentTime * 1000)} />}
    </div>
  )
}
