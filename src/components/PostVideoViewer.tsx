import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, RotateCcw, X } from 'lucide-react'
import { useSigned, useSignedState } from '../ui'
import { useBackClose } from '../lib/backClose'
import { hlsMode, isStreamPath, useHlsAttach, useStreamSource } from '../lib/stream'
import type { Item } from './PostMedia'

/** How long a video may show nothing (no first frame, no progress) before the viewer offers Retry. */
export const VIDEO_STALL_MS = 15_000

/**
 * Full-screen player for a feed post's own videos. It opens in place over the feed, with no navigation and no Reels. The
 * device's native controls do play, pause, seek, volume and full screen. Adaptive HLS comes from Cloudflare Stream when its
 * copy is ready, otherwise the stored file. It starts where the feed video was, pauses when the app goes to the background,
 * and Back, Escape or × close it with the feed exactly where it was (lib/backClose). Several videos in one post page with
 * the arrows, the arrow keys or a swipe.
 */
export function PostVideoViewer({ items, start, startTime = 0, onClose }: { items: Item[]; start: number; startTime?: number; onClose: () => void }) {
  const [i, setI] = useState(Math.min(Math.max(0, start), items.length - 1))
  const close = useRef<HTMLButtonElement>(null)
  const dismiss = useBackClose(onClose)
  const go = (d: number) => setI(k => Math.min(items.length - 1, Math.max(0, k + d)))
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    close.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); dismiss() }
      else if (e.key === 'ArrowRight' && !(e.target instanceof HTMLVideoElement)) go(1)
      else if (e.key === 'ArrowLeft' && !(e.target instanceof HTMLVideoElement)) go(-1)
    }
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; back?.focus?.() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const sw = useRef<{ x: number; y: number } | null>(null)
  if (!items.length) return null
  return createPortal(
    // Events are stopped so they never reach the post underneath (which would open the viewer again or like the post).
    <div className="pv pvv" onPointerDown={e => { e.stopPropagation(); sw.current = { x: e.clientX, y: e.clientY } }}
      onPointerUp={e => {
        e.stopPropagation()
        const s = sw.current; sw.current = null; if (!s || e.target instanceof HTMLVideoElement) return
        const dx = e.clientX - s.x, dy = e.clientY - s.y
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1)
        else if (dy > 90 && dy > Math.abs(dx)) dismiss()
      }}
      onClick={halt} role="dialog" aria-modal="true" aria-label={items.length > 1 ? `Video ${i + 1} of ${items.length}` : 'Video'}>
      <Player key={items[i].path} item={items[i]} at={i === start ? startTime : 0} />
      <button ref={close} className="pv-close" aria-label="Close" onClick={dismiss}><X size={22} /></button>
      {items.length > 1 && <>
        <span className="pv-count" aria-hidden>{i + 1}/{items.length}</span>
        {i > 0 && <button className="pv-nav prev" aria-label="Previous video" onClick={() => go(-1)}><ChevronLeft size={24} /></button>}
        {i < items.length - 1 && <button className="pv-nav next" aria-label="Next video" onClick={() => go(1)}><ChevronRight size={24} /></button>}
      </>}
    </div>,
    document.body,
  )
}

const halt = (e: React.SyntheticEvent) => e.stopPropagation()

function Player({ item, at }: { item: Item; at: number }) {
  const stream = useStreamSource(item.path, true)
  const hls = stream.hls
  const direct = isStreamPath(item.path)
  // The file itself: only when there is no HLS (a stored file, or a Stream upload whose HLS failed).
  const signed = useSignedState(!hls && !stream.pending && (!direct || !stream.processing) ? item.path : null)
  const poster = useSigned(item.poster_path ?? null)
  const [el, setEl] = useState<HTMLVideoElement | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  useHlsAttach(el, hls, false, stream.fail)
  const src = hls ? (hlsMode() === 'native' ? hls : undefined) : signed.url ?? undefined
  const from = (item.trim_start_ms ?? 0) / 1000, to = item.trim_end_ms != null ? item.trim_end_ms / 1000 : null
  // Nothing on screen for too long: say so and offer Retry rather than a black screen.
  useEffect(() => {
    if (state !== 'loading') return
    const k = window.setTimeout(() => setState('failed'), VIDEO_STALL_MS)
    return () => window.clearTimeout(k)
  }, [state, attempt])
  // The app going to the background (or the screen locking) pauses it.
  useEffect(() => {
    const f = () => { if (document.hidden) el?.pause() }
    document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f)
  }, [el])
  const retry = () => { setState('loading'); setAttempt(a => a + 1); if (hls) stream.fail(); else signed.refresh() }
  return (
    <div className="pvv-stage">
      {stream.processing && !hls && direct
        ? <p className="pv-msg" role="status">This video is still processing. Try again in a minute.</p>
        : state === 'failed'
          ? <div className="pv-msg" role="alert"><p>This video could not be played.</p>
              <button className="btn" onPointerDown={halt} onPointerUp={halt} onClick={e => { e.stopPropagation(); retry() }}><RotateCcw size={16} aria-hidden /> Try again</button></div>
          : <>
              {(src || hls) && <video key={`${attempt}:${hls ? 'hls' : 'file'}`} ref={setEl} src={src} poster={poster ?? undefined} controls autoPlay playsInline
                muted={Boolean(item.muted)} preload="auto" aria-label="Post video"
                onLoadedMetadata={e => { const v = e.currentTarget, t = Math.max(at, from); if (t > 0 && t < (v.duration || Infinity)) v.currentTime = t }}
                onPlaying={() => setState('ready')} onCanPlay={() => setState(s => (s === 'loading' ? 'ready' : s))}
                onTimeUpdate={e => { const v = e.currentTarget; if (to != null && v.currentTime >= to) { v.pause(); v.currentTime = to } }}
                onError={() => { if (hls) stream.fail(); else setState('failed') }} />}
              {state === 'loading' && <span className="spinner pv-spin" role="status" aria-label="Loading video" />}
            </>}
    </div>
  )
}
