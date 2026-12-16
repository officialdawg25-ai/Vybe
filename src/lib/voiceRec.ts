import { Capacitor, registerPlugin } from '@capacitor/core'

/**
 * Recording a voice note.
 *  - In the Android app: the phone's own recorder (VoiceNotePlugin): the main microphone as for any recording, AAC 48 kHz
 *    128 kbps in M4A, and exclusive audio focus so music in other apps pauses. It is not a call: the phone never switches
 *    to call mode, so the sound is full quality and the volume keys stay on media volume.
 *  - Elsewhere (and in an older app without the recorder): the browser's MediaRecorder. Echo cancellation is off: it is
 *    what makes a phone treat the microphone as a voice call. Noise suppression and automatic gain stay on for speech.
 */
export const VOICE_BITRATE = 128_000
/** Microphone settings for recordings (voice and video notes): mono 48 kHz, no call-style echo cancellation. */
export const recordingMic: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000 }

export interface Clip { blob: Blob; base: string; ms: number }
export interface Recording {
  readonly native: boolean
  pause(): Promise<void>
  resume(): Promise<void>
  /** Finishes and returns the clip; rejects with a readable message when nothing usable was recorded. */
  stop(): Promise<Clip>
  cancel(): void
}

interface VoiceNotePlugin {
  start(o: { bitrate: number }): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  stop(): Promise<{ ms: number; bytes: number; mime: string }>
  read(o: { offset: number }): Promise<{ data: string; done: boolean }>
  discard(): Promise<void>
}
const VoiceNote = registerPlugin<VoiceNotePlugin>('VoiceNote')
export const nativeRecorder = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('VoiceNote')

/** Best container the browser can record: WebM/Opus (Chrome, Firefox, Android), MP4/AAC (Safari). */
export function pickRecorderType(): { mime: string; base: string } | null {
  if (typeof MediaRecorder === 'undefined') return null
  for (const mime of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(mime)) return { mime, base: mime.split(';')[0] }
  }
  return null
}
export const canRecord = () => nativeRecorder() || (pickRecorderType() !== null && Boolean(typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia))

const message = (e: unknown, fallback: string) => (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : fallback)

async function startNative(): Promise<Recording> {
  try { await VoiceNote.start({ bitrate: VOICE_BITRATE }) } catch (e) { throw new Error(message(e, 'Could not start recording on this phone.')) }
  let over = false
  return {
    native: true,
    pause: () => VoiceNote.pause(),
    resume: () => VoiceNote.resume(),
    async stop() {
      over = true
      let info: { ms: number; bytes: number; mime: string }
      try { info = await VoiceNote.stop() } catch (e) { throw new Error(message(e, 'Hold on a little longer to record.')) }
      try {
        const parts: Uint8Array[] = []
        let first = ''
        for (let offset = 0; ;) {
          const { data, done } = await VoiceNote.read({ offset })
          // Apps before shell 5 ignore the offset and send the first piece again: stop rather than loop for ever.
          if (offset === 0) first = data
          else if (data === first) throw new Error('This voice note is too long for this version of the app. Update VYBE in the App Centre, or record a shorter note.')
          const bin = atob(data), bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          parts.push(bytes); offset += bytes.length
          if (done || !bytes.length) break
        }
        return { blob: new Blob(parts as BlobPart[], { type: 'audio/mp4' }), base: 'audio/mp4', ms: info.ms }
      } finally { void VoiceNote.discard().catch(() => {}) }
    },
    cancel() { if (!over) { over = true; void VoiceNote.discard().catch(() => {}) } },
  }
}

async function startWeb(o: { maxBytes: number; onLimit: () => void }): Promise<Recording> {
  const type = pickRecorderType()
  if (!type) throw new Error('Recording is not supported on this device.')
  let s: MediaStream
  try { s = await navigator.mediaDevices.getUserMedia({ audio: recordingMic }) } catch (e) {
    throw new Error((e as DOMException)?.name === 'NotAllowedError' ? 'Microphone access is blocked. Allow it in your browser settings to record.' : 'Could not start recording on this device.')
  }
  const r = new MediaRecorder(s, { mimeType: type.mime, audioBitsPerSecond: VOICE_BITRATE })
  const chunks: Blob[] = []
  let bytes = 0, acc = 0, since = performance.now(), cancelled = false
  const release = () => s.getTracks().forEach(t => t.stop())
  const ended = new Promise<Clip>((resolve, reject) => {
    r.onstop = () => {
      const ms = Math.round(acc + (since ? performance.now() - since : 0))
      release()
      if (cancelled) return reject(new Error('cancelled'))
      const blob = new Blob(chunks, { type: type.base })
      if (ms < 700 || !blob.size) return reject(new Error('Hold on a little longer to record.'))
      resolve({ blob, base: type.base, ms })
    }
  })
  ended.catch(() => {})
  r.ondataavailable = e => { if (e.data.size) { chunks.push(e.data); bytes += e.data.size; if (bytes >= o.maxBytes && r.state !== 'inactive') o.onLimit() } }
  r.start(1000)
  return {
    native: false,
    async pause() { if (r.state === 'recording') { acc += performance.now() - since; since = 0; r.pause() } },
    async resume() { if (r.state === 'paused') { since = performance.now(); r.resume() } },
    stop() { if (r.state !== 'inactive') r.stop(); return ended },
    cancel() { cancelled = true; if (r.state !== 'inactive') r.stop(); else release() },
  }
}

export function startRecording(o: { maxBytes: number; onLimit: () => void }): Promise<Recording> {
  return nativeRecorder() ? startNative() : startWeb(o)
}
