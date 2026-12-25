import { useEffect, useRef, useState } from 'react'
import { hlsMode } from '../../lib/stream'

/**
 * Plays one broadcast source (live HLS from Cloudflare Stream, or a replay part). hls.js loads only here; Safari and iOS
 * play HLS natively. When the page swaps in a fresh signed URL, a replay continues from where it was.
 * Reports seconds actually played (not paused, not buffering) through `onPlayed`, for the heartbeat.
 */
export function BroadcastPlayer({ src, poster, live, onFatal, onPlayed, label }: {
  src: string; poster?: string; live: boolean; label: string
  onFatal: (why: 'network' | 'unsupported') => void; onPlayed: (s: number) => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const [waiting, setWaiting] = useState(true)
  const resume = useRef(0)
  const fatal = useRef(onFatal); fatal.current = onFatal
  const played = useRef(onPlayed); played.current = onPlayed

  useEffect(() => {
    const v = ref.current
    if (!v) return
    let alive = true
    let h: import('hls.js').default | null = null
    const at = resume.current
    const start = () => { if (at > 0 && !live) v.currentTime = at; void v.play().catch(() => { /* needs a tap: the controls show */ }) }
    const mode = hlsMode()
    if (mode === 'native') { v.src = src; v.addEventListener('loadedmetadata', start, { once: true }) }
    else if (mode === 'mse') {
      void import('hls.js').then(({ default: Hls }) => {
        if (!alive) return
        if (!Hls.isSupported()) { fatal.current('unsupported'); return }
        const p = new Hls({ lowLatencyMode: false, liveSyncDurationCount: 3, maxBufferLength: live ? 20 : 30, backBufferLength: live ? 10 : 30, capLevelToPlayerSize: true })
        h = p
        let net = 0, media = 0, parsed = false
        p.on(Hls.Events.MANIFEST_PARSED, () => { parsed = true; start() })
        p.on(Hls.Events.ERROR, (_e, d) => {
          if (!d.fatal) return
          // Before the playlist loads there is nothing to resume (hls.js already retried it): the page asks again.
          if (d.type === Hls.ErrorTypes.NETWORK_ERROR && parsed && net++ < 2) p.startLoad()
          else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && media++ < 1) p.recoverMediaError()
          else { p.destroy(); h = null; if (alive) fatal.current('network') }
        })
        p.loadSource(src)
        p.attachMedia(v)
      }).catch(() => { if (alive) fatal.current('network') })
    } else fatal.current('unsupported')
    return () => { alive = false; resume.current = v.currentTime || resume.current; h?.destroy(); v.removeAttribute('src'); v.load() }
  }, [src, live])

  // Seconds really watched: counted only while the picture moves.
  useEffect(() => {
    const v = ref.current
    if (!v) return
    let last = v.currentTime
    const id = window.setInterval(() => {
      const t = v.currentTime
      if (!v.paused && !v.seeking && v.readyState >= 3) played.current(Math.min(2, Math.max(0, t - last) || (live ? 1 : 0)))
      last = t
    }, 1000)
    const on = () => setWaiting(false), off = () => setWaiting(true)
    v.addEventListener('playing', on); v.addEventListener('waiting', off)
    return () => { window.clearInterval(id); v.removeEventListener('playing', on); v.removeEventListener('waiting', off) }
  }, [live])

  return (
    <div className="bc-video">
      <video ref={ref} poster={poster} controls playsInline aria-label={label} />
      {waiting && <span className="bc-buffer" aria-hidden><i /></span>}
    </div>
  )
}
