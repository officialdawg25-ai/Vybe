import { Suspense, lazy, memo, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { Bookmark, ChevronLeft, ChevronRight, Heart, MessageCircle, ScanSearch, Send, X } from 'lucide-react'
import { Avatar, toast, useSigned, useSignedState } from '../ui'
import { useBackClose } from '../lib/backClose'
import { compactNumber } from '../lib/social'
import type { ViewerTalk } from './PostVideoViewer'

// Comments opens this viewer for a comment's picture, so the conversation is loaded lazily (no import cycle).
const Comments = lazy(() => import('./Comments').then(m => ({ default: memo(m.Comments) })))

/**
 * Full-screen photo viewer: the whole photo at its own proportions (never cropped), from the original upload. Pinch or
 * double-tap to zoom, drag to look around while zoomed, swipe (or arrow keys) between photos, Escape / × / a swipe down to
 * close. Opened by a single tap on a photo in a post. Back (browser, Android button or gesture) closes it and returns to the
 * same place in the page (lib/backClose).
 *
 * Never a blank screen: the feed's display copy (`previews`, usually already cached) shows at once while the original loads
 * behind it, a spinner covers any moment with nothing to show, and a photo that cannot load says so with a Retry button.
 *
 * Around the photo:
 *  * Ambient light: the room takes the photo's own colours (a blurred copy of the same picture behind it), not flat black.
 *  * Loupe: press and hold anywhere on the photo for a magnifier under your finger; let go and it is gone.
 *  * Clean view: one tap hides everything but the photo; another tap brings the controls back.
 *  * Filmstrip: a post with several photos shows them all along the bottom; tap one to go to it.
 * Opened from a post (`talk`), it also carries the post itself: who posted it (tap for their profile), the caption, the
 * post's own like / conversation / share / save, and the conversation in a panel beside the photo (below it on a phone).
 * Zoom in on part of the photo and "Ask about this detail" appears: it cuts out exactly what you are looking at and puts it
 * in a new comment as its picture, ready for your words. Nothing is sent until you send it.
 */
export function MediaViewer({ paths, previews, start, onClose, talk }: {
  paths: string[]; previews?: (string | null | undefined)[]; start: number; onClose: () => void; talk?: ViewerTalk
}) {
  const [i, setI] = useState(Math.min(Math.max(0, start), paths.length - 1))
  const close = useRef<HTMLButtonElement>(null)
  const dismiss = useBackClose(onClose)
  const nav = useNavigate()
  const go = (d: number) => setI(k => Math.min(paths.length - 1, Math.max(0, k + d)))
  const [chrome, setChrome] = useState(true)
  const [panel, setPanel] = useState(false)
  const panelRef = useRef(panel); panelRef.current = panel
  const [view, setView] = useState<{ src: string | null; zoomed: boolean }>({ src: null, zoomed: false })
  const api = useRef<ZoomApi | null>(null)
  const [seed, setSeed] = useState<{ text: string; n: number; pic?: File } | undefined>()
  const [cutting, setCutting] = useState(false)
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    close.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable)) return
      if (e.key === 'Escape') { e.stopPropagation(); if (panelRef.current) setPanel(false); else dismiss() }
      else if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.key === '+' || e.key === '=') api.current?.zoomBy(1.5)
      else if (e.key === '-') api.current?.zoomBy(1 / 1.5)
    }
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; back?.focus?.() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // A different photo starts unzoomed, with the controls showing.
  useEffect(() => { setView(v => ({ ...v, zoomed: false })); setChrome(true) }, [i])

  const toProfile = () => {
    const to = `/app/u/${talk!.author!.username}`
    window.addEventListener('popstate', () => window.setTimeout(() => nav(to), 0), { once: true })
    dismiss()
  }
  // "Ask about this detail": the part of the photo on screen becomes the picture of a new comment (lib: Comments' own
  // picture upload). If the picture cannot be read here, say so and open the conversation anyway.
  const askDetail = async () => {
    if (!api.current || cutting) return
    setCutting(true)
    try {
      const file = await api.current.cut()
      setSeed(s => ({ text: '', n: (s?.n ?? 0) + 1, pic: file }))
    } catch {
      toast('That detail could not be cut out of the photo. You can still write about it.')
    } finally { setCutting(false); setPanel(true) }
  }
  // Each button's name includes the number it shows, exactly as shown (WCAG 2.5.3, label in name).
  const talkBtn = talk ? (talk.off ? 'Comments are turned off' : talk.count > 0 && !talk.hideCounts ? `Comments, ${compactNumber(talk.count)}` : 'Comments') : ''
  const likeBtn = talk ? `${talk.liked ? 'Unlike' : 'Like'}${talk.likes > 0 && !talk.hideCounts ? `, ${compactNumber(talk.likes)}` : ''}` : ''
  const many = paths.length > 1
  const cls = `pv pvv lum${talk ? ' has-talk' : ''}${panel ? ' talk-open' : ''}${chrome || panel ? '' : ' bare'}`
  const strip = many && <Filmstrip paths={paths} previews={previews} at={i} onPick={setI} />

  return createPortal(
    // A portal still bubbles React events to the post that opened it: without stopping them, a tap on × reached the post's
    // tap handler, which opened the viewer again a moment later (the "can't close the photo" trap).
    <div className={cls} onPointerDown={halt} onPointerUp={halt} onClick={halt} role="dialog" aria-modal="true" aria-label={many ? `Photo ${i + 1} of ${paths.length}` : 'Photo'}>
      {view.src && <div className="lum-amb" style={{ backgroundImage: `url("${view.src}")` }} aria-hidden />}
      <div className="pvv-wrap">
        <div className="pvv-main">
          <Zoomable key={paths[i]} path={paths[i]} preview={previews?.[i]} apiRef={api} onView={setView}
            onTap={() => setChrome(c => !c)} onSwipe={d => (d === 0 ? dismiss() : go(d))} />
          {talk && !talk.off && view.zoomed && !panel && (
            <button className="lum-detail" disabled={cutting} onClick={() => void askDetail()}>
              <ScanSearch size={18} aria-hidden /> {cutting ? 'Cutting out…' : 'Ask about this detail'}
            </button>
          )}
        </div>
        {talk ? (
          <div className="pvv-under lum-under">
            {!panel && talk.body && <Caption text={talk.body} />}
            {!panel && strip}
            <div className="pvv-bar">
              <button className={`pvv-act${talk.liked ? ' on' : ''}`} aria-pressed={talk.liked} aria-label={likeBtn} onClick={talk.onLike}>
                <Heart size={22} fill={talk.liked ? 'currentColor' : 'none'} aria-hidden />{talk.likes > 0 && !talk.hideCounts && <span>{compactNumber(talk.likes)}</span>}</button>
              <button className={`pvv-act${panel ? ' on' : ''}`} aria-expanded={panel} aria-label={talkBtn} onClick={() => setPanel(p => !p)}>
                <MessageCircle size={22} aria-hidden />{talk.count > 0 && !talk.hideCounts && <span>{compactNumber(talk.count)}</span>}</button>
              {!talk.off && !view.zoomed && <span className="lum-hint" aria-hidden>Zoom in to ask about a detail</span>}
              <span className="grow" />
              <button className="pvv-act" aria-label="Share" onClick={talk.onShare}><Send size={21} aria-hidden /></button>
              <button className={`pvv-act${talk.saved ? ' on' : ''}`} aria-pressed={talk.saved} aria-label={talk.saved ? 'Unsave' : 'Save'} onClick={talk.onSave}>
                <Bookmark size={22} fill={talk.saved ? 'currentColor' : 'none'} aria-hidden /></button>
            </div>
          </div>
        ) : strip && <div className="lum-under lum-solo">{strip}</div>}
        {talk && panel && (
          <aside className="pvv-talk" aria-label="Conversation">
            <div className="pvv-talk-h"><b>Conversation</b><span className="t-meta" />
              <button className="icon-btn" aria-label="Close the conversation" onClick={() => setPanel(false)}><X size={20} /></button></div>
            <div className="pvv-talk-b">
              <Suspense fallback={<span className="spinner" role="status" aria-label="Loading comments" />}>
                <Comments postId={talk.postId} postAuthor={talk.postAuthor} space off={talk.off} body={talk.body} kind={talk.kind ?? 'general'} planId={talk.planId ?? null}
                  aiOff={talk.aiOff} audience={talk.audience ?? 'everyone'} seed={seed} />
              </Suspense>
            </div>
          </aside>
        )}
      </div>
      {talk?.author && (
        <button className="lum-who" onClick={toProfile}>
          <Avatar size="sm" path={talk.author.avatar_path} uid={talk.postAuthor} name={talk.author.display_name || talk.author.username} />
          <span className="lum-who-n">{talk.author.display_name || talk.author.username}</span><span className="sr-only">, open their profile</span>
        </button>
      )}
      <button ref={close} className="pv-close" aria-label="Close" onClick={dismiss}><X size={22} /></button>
      {many && <>
        <span className="pv-count" aria-hidden>{i + 1}/{paths.length}</span>
        {i > 0 && <button className="pv-nav prev" aria-label="Previous photo" onClick={() => go(-1)}><ChevronLeft size={24} /></button>}
        {i < paths.length - 1 && <button className="pv-nav next" aria-label="Next photo" onClick={() => go(1)}><ChevronRight size={24} /></button>}
      </>}
    </div>,
    document.body,
  )
}

const halt = (e: React.SyntheticEvent) => e.stopPropagation()

/** The caption: two lines, and the rest on a tap. */
function Caption({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 90 || text.includes('\n')
  return (
    <p className={`lum-cap${open ? ' open' : ''}`}>
      {text}
      {long && <button className="lum-cap-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Less' : 'More'}</button>}
    </p>
  )
}

/** Every photo of the post along the bottom (their small display copies); the one on screen is marked. */
function Filmstrip({ paths, previews, at, onPick }: { paths: string[]; previews?: (string | null | undefined)[]; at: number; onPick: (k: number) => void }) {
  return (
    <div className="lum-strip" role="group" aria-label="Photos in this post">
      {paths.map((p, k) => <Thumb key={p} path={previews?.[k] ?? p} on={k === at} label={`Photo ${k + 1} of ${paths.length}`} onClick={() => onPick(k)} />)}
    </div>
  )
}
function Thumb({ path, on, label, onClick }: { path: string; on: boolean; label: string; onClick: () => void }) {
  const url = useSigned(path)
  return (
    <button className={`lum-thumb${on ? ' on' : ''}`} aria-label={label} aria-current={on || undefined} onClick={onClick}
      style={url ? { backgroundImage: `url("${url}")` } : undefined} />
  )
}

/** How long to wait with nothing on screen before saying the photo could not be loaded. */
export const PHOTO_TIMEOUT_MS = 20_000
/** Press this long without moving to bring up the loupe. */
export const LOUPE_HOLD_MS = 420
const LOUPE_ZOOM = 2.6, LOUPE_R = 74
/** The longest side of a detail cut out for a comment. */
const DETAIL_MAX = 1600

interface ZoomApi { zoomBy: (f: number) => void; cut: () => Promise<File> }

/**
 * Cuts the part of `img` that is visible inside `frame` out of the picture at `url` (read at full resolution), as a JPEG.
 * Pure geometry plus one CORS read of the same signed address; throws when the picture cannot be read.
 */
export async function cutVisible(url: string, img: HTMLImageElement, frame: DOMRect, name = 'detail.jpg'): Promise<File> {
  const r = img.getBoundingClientRect()
  const left = Math.max(r.left, frame.left), top = Math.max(r.top, frame.top)
  const right = Math.min(r.right, frame.right), bottom = Math.min(r.bottom, frame.bottom)
  if (right - left < 4 || bottom - top < 4) throw new Error('Nothing of the photo is on screen.')
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' })
  if (!res.ok) throw new Error(`The photo could not be read (${res.status}).`)
  const bmp = await createImageBitmap(await res.blob())
  const kx = bmp.width / r.width, ky = bmp.height / r.height
  const sx = (left - r.left) * kx, sy = (top - r.top) * ky, sw = (right - left) * kx, sh = (bottom - top) * ky
  const f = Math.min(1, DETAIL_MAX / Math.max(sw, sh))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(sw * f)); c.height = Math.max(1, Math.round(sh * f))
  c.getContext('2d')!.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height)
  bmp.close?.()
  const blob = await new Promise<Blob | null>(res2 => c.toBlob(res2, 'image/jpeg', 0.9))
  if (!blob) throw new Error('The detail could not be saved.')
  return new File([blob], name, { type: 'image/jpeg' })
}

/** One photo with pinch / double-tap zoom, panning and the hold-to-magnify loupe. `onSwipe(±1)` changes photo, `onSwipe(0)` is a swipe down (close). */
function Zoomable({ path, preview, onSwipe, onTap, onView, apiRef }: {
  path: string; preview?: string | null; onSwipe: (d: -1 | 0 | 1) => void; onTap?: () => void
  onView?: (v: { src: string | null; zoomed: boolean }) => void; apiRef?: React.MutableRefObject<ZoomApi | null>
}) {
  const orig = useSignedState(path)
  const prev = useSignedState(preview && preview !== path ? preview : null)
  // The original is decoded off screen and only swapped in once it is complete, so the display copy never flashes away.
  const [origReady, setOrigReady] = useState<string | null>(null)
  const [origFailed, setOrigFailed] = useState(false)
  const [prevFailed, setPrevFailed] = useState(false)
  const [visible, setVisible] = useState(false)
  const [timedOut, setTimedOut] = useState(false)
  const [t, setT] = useState({ s: 1, x: 0, y: 0 })
  const [loupe, setLoupe] = useState<{ x: number; y: number } | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  useEffect(() => {
    if (!orig.url || origReady === orig.url) return
    let live = true
    const im = new Image()
    im.decoding = 'async'
    im.onload = () => { if (live) { setOrigReady(orig.url); setOrigFailed(false) } }
    im.onerror = () => { if (live) setOrigFailed(true) }
    im.src = orig.url
    return () => { live = false; im.onload = im.onerror = null }
  }, [orig.url]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (visible) return
    const k = window.setTimeout(() => setTimedOut(true), PHOTO_TIMEOUT_MS)
    return () => window.clearTimeout(k)
  }, [visible, path])
  const src = origReady ?? (prevFailed ? null : prev.url)
  const failed = (origFailed && (!prev.url || prevFailed)) || (timedOut && !visible)
  const zoomed = t.s > 1.01
  const view = useRef(onView); view.current = onView
  useEffect(() => { view.current?.({ src: failed ? null : src, zoomed }) }, [src, failed, zoomed])
  const clamp = (s: number) => Math.min(5, Math.max(1, s))
  if (apiRef) apiRef.current = {
    zoomBy: f => setT(v => { const s = clamp(v.s * f); return s <= 1.01 ? { s: 1, x: 0, y: 0 } : { ...v, s } }),
    cut: () => {
      const url = origReady ?? src
      if (!url || !img.current || !stage.current) return Promise.reject(new Error('The photo is not ready yet.'))
      return cutVisible(url, img.current, stage.current.getBoundingClientRect())
    },
  }
  const retry = () => { setOrigFailed(false); setPrevFailed(false); setTimedOut(false); setVisible(false); setOrigReady(null); orig.refresh(); prev.refresh() }
  const pts = useRef(new Map<number, { x: number; y: number }>())
  const g = useRef<{ d0: number; s0: number; x0: number; y0: number; sx: number; sy: number; moved: boolean } | null>(null)
  const lastTap = useRef(0)
  const single = useRef<number | undefined>(undefined)
  const hold = useRef<number | undefined>(undefined)
  const holding = useRef(false)
  useEffect(() => () => { window.clearTimeout(single.current); window.clearTimeout(hold.current) }, [])
  const dist = () => { const [a, b] = [...pts.current.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0 }
  const endLoupe = () => { window.clearTimeout(hold.current); holding.current = false; setLoupe(null) }

  const down = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    g.current = { d0: dist(), s0: t.s, x0: t.x, y0: t.y, sx: e.clientX, sy: e.clientY, moved: false }
    window.clearTimeout(hold.current)
    if (pts.current.size === 1 && src && !failed) {
      const at = { x: e.clientX, y: e.clientY }
      hold.current = window.setTimeout(() => { if (g.current && !g.current.moved && pts.current.size === 1) { holding.current = true; setLoupe(at) } }, LOUPE_HOLD_MS)
    } else endLoupe()
  }
  const move = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId) || !g.current) return
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (holding.current) { setLoupe({ x: e.clientX, y: e.clientY }); return }
    const st = g.current
    if (Math.hypot(e.clientX - st.sx, e.clientY - st.sy) > 8) { st.moved = true; window.clearTimeout(hold.current) }
    if (pts.current.size >= 2 && st.d0 > 0) setT(v => ({ ...v, s: clamp(st.s0 * dist() / st.d0) }))
    else if (t.s > 1) setT(v => ({ ...v, x: st.x0 + e.clientX - st.sx, y: st.y0 + e.clientY - st.sy }))
  }
  const up = (e: React.PointerEvent) => {
    const st = g.current
    pts.current.delete(e.pointerId)
    window.clearTimeout(hold.current)
    if (holding.current) { endLoupe(); g.current = null; lastTap.current = 0; return }   // letting go of the loupe is not a tap
    if (!st || pts.current.size > 0) { if (st) { g.current = { ...st, d0: 0 } } return }
    g.current = null
    const dx = e.clientX - st.sx, dy = e.clientY - st.sy
    if (!st.moved) {
      const now = Date.now()
      window.clearTimeout(single.current)
      if (now - lastTap.current < 300) { lastTap.current = 0; setT(v => (v.s > 1 ? { s: 1, x: 0, y: 0 } : { s: 2.5, x: 0, y: 0 })) }
      else { lastTap.current = now; if (onTap) single.current = window.setTimeout(onTap, 300) }   // waits out a possible second tap
      return
    }
    if (t.s <= 1.01) {
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) onSwipe(dx < 0 ? 1 : -1)
      else if (dy > 90 && dy > Math.abs(dx)) onSwipe(0)
      setT({ s: 1, x: 0, y: 0 })
    }
  }
  const wheel = (e: React.WheelEvent) => { if (e.ctrlKey || e.metaKey) setT(v => ({ ...v, s: clamp(v.s * (e.deltaY < 0 ? 1.15 : 0.87)) })) }
  // The loupe shows the same picture, LOUPE_ZOOM times larger, centred on the finger.
  const lens = (() => {
    const r = loupe && img.current?.getBoundingClientRect()
    if (!loupe || !r || !src) return null
    const w = r.width * LOUPE_ZOOM, h = r.height * LOUPE_ZOOM
    const bx = -((loupe.x - r.left) * LOUPE_ZOOM - LOUPE_R), by = -((loupe.y - r.top) * LOUPE_ZOOM - LOUPE_R)
    return { left: loupe.x - LOUPE_R, top: loupe.y - LOUPE_R - 56, backgroundImage: `url("${src}")`, backgroundSize: `${w}px ${h}px`, backgroundPosition: `${bx}px ${by}px` }
  })()

  return (
    <div ref={stage} className="pv-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={e => { endLoupe(); up(e) }} onWheel={wheel}
      onContextMenu={e => e.preventDefault()}>
      {src && !failed && <img ref={img} src={src} alt="" draggable={false} data-quality={src === origReady ? 'original' : 'preview'}
        onLoad={() => setVisible(true)} onError={() => { if (src === origReady) setOrigFailed(true); else setPrevFailed(true) }}
        style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})` }} />}
      {lens && <span className="lum-loupe" style={lens} aria-hidden />}
      {failed
        ? <div className="pv-msg" role="alert"><p>This photo could not be loaded.</p>
            <button className="btn" onPointerDown={halt} onPointerUp={halt} onClick={e => { e.stopPropagation(); retry() }}>Try again</button></div>
        : !visible && <span className="spinner pv-spin" role="status" aria-label="Loading photo" />}
    </div>
  )
}
