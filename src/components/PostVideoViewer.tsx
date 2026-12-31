import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Heart, MessageCircle, MessageSquarePlus, RotateCcw, Send, X } from 'lucide-react'
import { Avatar, useSigned, useSignedState } from '../ui'
import { supabase } from '../lib/supabase'
import { clock, momentNow, moments, type ConvoKind } from '../lib/conversation'
import { compactNumber } from '../lib/social'
import type { CommentAudience } from './Comments'
import { useBackClose } from '../lib/backClose'
import { useBlankFix, useBlankGuard } from '../lib/blankVideo'
import { hlsMode, isStreamPath, useHlsAttach, useStreamSource } from '../lib/stream'
import type { Item } from './PostMedia'
import { useAuth } from '../auth/AuthProvider'
import { friendIds } from '../lib/posts'
import { PulseContext, PulsePlayer, type PulseTalk } from './PulsePlayer'
import { feedVideo, feedVideos, onFeedVideos } from '../lib/feedVideos'

/** How long a video may show nothing (no first frame, no progress) before the viewer offers Retry. */
export const VIDEO_STALL_MS = 15_000

/**
 * Full-screen player for a feed post's own videos. It opens in place over the feed, with no navigation and no Reels. VYBE
 * Pulse (PulsePlayer) does play, pause, seek, speed, sound and full screen, with the conversation drawn into its timeline. Adaptive HLS comes from Cloudflare Stream when its
 * copy is ready, otherwise the stored file. It starts where the feed video was, pauses when the app goes to the background,
 * and Back, Escape or × close it with the feed exactly where it was (lib/backClose). Several videos in one post page with
 * the arrows, the arrow keys or a sideways swipe. Swiping up (or down, the wheel, ↑ / ↓) moves through the other videos in
 * the feed without leaving the viewer (lib/feedVideos); swiping down on the first one closes it, and closing leaves the
 * feed at the post that was last watched.
 */
/**
 * The post around the video, when the viewer is opened from a post: the viewer then carries the post's own controls
 * (react, comments, share, save) under the video, the conversation in a panel beside it (or below it on a phone) while
 * the video keeps playing, and Moments: times people write in comments ("the drop at 1:05") become marks on the video's
 * timeline; a mark jumps there, and as the video passes a moment the comment about it shows on the video.
 */
export interface ViewerTalk {
  postId: string; postAuthor: string; body: string; count: number; off: boolean; hideCounts: boolean
  liked: boolean; likes: number; saved: boolean
  onLike: () => void; onSave: () => void; onShare: () => void
  kind?: ConvoKind; planId?: string | null; aiOff?: boolean; audience?: CommentAudience
  /** Who posted it (the photo viewer shows them, with a way to their profile). */
  author?: { username: string; display_name: string | null; avatar_path: string | null }
}

// Memoised: the viewer re-renders as the video's time moves, and the conversation must not (a voice note playing in it
// would be rebuilt and stop).
const Comments = lazy(() => import('./Comments').then(m => ({ default: memo(m.Comments) })))
const typing = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable)
const inside = (t: EventTarget | null, sel: string) => t instanceof Element && Boolean(t.closest(sel))

let hinted = false   // "swipe up for more" shows once per session

export function PostVideoViewer({ items: items0, start, startTime = 0, onClose, talk: talk0 }: { items: Item[]; start: number; startTime?: number; onClose: () => void; talk?: ViewerTalk }) {
  // Which feed post is on screen. It starts as the one tapped; swiping up or down moves to the next or previous feed video.
  const [cur, setCur] = useState<{ id: string | null; start: number; startTime: number; dir: number }>({ id: talk0?.postId ?? null, start, startTime, dir: 0 })
  const [, bump] = useState(0)
  useEffect(() => onFeedVideos(() => bump(n => n + 1)), [])
  const origin = cur.id === (talk0?.postId ?? null)
  const other = origin ? null : feedVideo(cur.id)?.get() ?? null
  const items = other?.items ?? items0
  const talk = other?.talk ?? talk0
  const [i, setI] = useState(Math.min(Math.max(0, start), items0.length - 1))
  const close = useRef<HTMLButtonElement>(null)
  const dismiss = useBackClose(onClose)
  const [panel, setPanel] = useState(false)
  const panelRef = useRef(panel); panelRef.current = panel
  const go = (d: number) => setI(k => Math.min(items.length - 1, Math.max(0, k + d)))
  const step = (d: number) => {
    const list = feedVideos(), k = list.findIndex(e => e.id === cur.id), next = k >= 0 ? list[k + d] : undefined
    if (!next) return false
    setCur({ id: next.id, start: 0, startTime: 0, dir: d }); setI(0); setPanel(false)
    return true
  }
  // Closing leaves the feed at the post that was being watched.
  // Closing goes Back, and the browser then puts the page back where it was when the viewer opened; so the move to the
  // post comes after that.
  const leave = () => {
    const node = origin ? null : feedVideo(cur.id)?.node
    if (node) {
      let moved = false
      const to = () => { if (moved) return; moved = true; requestAnimationFrame(() => node.scrollIntoView({ block: 'center' })) }
      window.addEventListener('popstate', () => window.setTimeout(to, 30), { once: true }); window.setTimeout(to, 450)
    }
    dismiss()
  }
  const keys = useRef({ step, go, leave }); keys.current = { step, go, leave }
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    close.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); if (panelRef.current && !typing(e.target)) setPanel(false); else if (!panelRef.current) keys.current.leave() }
      else if (typing(e.target) || e.target instanceof HTMLVideoElement) return
      else if (e.key === 'ArrowRight') keys.current.go(1)
      else if (e.key === 'ArrowLeft') keys.current.go(-1)
      else if ((e.key === 'ArrowDown' || e.key === 'PageDown') && !inside(e.target, '.pvv-talk')) { e.preventDefault(); keys.current.step(1) }
      else if ((e.key === 'ArrowUp' || e.key === 'PageUp') && !inside(e.target, '.pvv-talk')) { e.preventDefault(); keys.current.step(-1) }
    }
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; back?.focus?.({ preventScroll: true }) }
  }, [])
  const sw = useRef<{ x: number; y: number } | null>(null)
  const wheelAt = useRef(0)
  const [el, setEl] = useState<HTMLVideoElement | null>(null)
  const list = talk ? feedVideos() : []
  const at = list.findIndex(e => e.id === cur.id)
  const hasNext = at >= 0 && at < list.length - 1, hasPrev = at > 0
  const [hint, setHint] = useState(false)
  useEffect(() => { if (!hinted && hasNext) { hinted = true; setHint(true); const k = window.setTimeout(() => setHint(false), 3200); return () => window.clearTimeout(k) } }, [hasNext])
  if (!items.length) return null
  const k = Math.min(i, items.length - 1)
  const player = <Player key={items[k].path} item={items[k]} at={k === cur.start ? cur.startTime : 0} onEl={setEl} />
  return createPortal(
    // Events are stopped so they never reach the post underneath (which would open the viewer again or like the post).
    <div className={`pv pvv${talk ? ' has-talk' : ''}${panel ? ' talk-open' : ''}`} onPointerDown={e => { e.stopPropagation(); sw.current = { x: e.clientX, y: e.clientY } }}
      onPointerUp={e => {
        e.stopPropagation()
        const s = sw.current; sw.current = null; if (!s || e.target instanceof HTMLVideoElement || inside(e.target, '.pvv-talk, .pvv-under, .pvl-dock, .vn-sheet')) return
        const dx = e.clientX - s.x, dy = e.clientY - s.y
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1)
        else if (dy < -70 && -dy > Math.abs(dx)) step(1)
        else if (dy > 90 && dy > Math.abs(dx)) { if (!step(-1)) leave() }
      }}
      onWheel={e => {
        if (inside(e.target, '.pvv-talk') || Math.abs(e.deltaY) < 30 || Date.now() - wheelAt.current < 700) return
        wheelAt.current = Date.now(); step(e.deltaY > 0 ? 1 : -1)
      }}
      onClick={halt} role="dialog" aria-modal="true" aria-label={items.length > 1 ? `Video ${k + 1} of ${items.length}` : 'Video'}>
      <div key={cur.id ?? 'one'} className={`pvv-slide${cur.dir > 0 ? ' from-below' : cur.dir < 0 ? ' from-above' : ''}`}>
        {talk ? <TalkLayout talk={talk} el={el} panel={panel} setPanel={setPanel} videoKey={items[k].path}>{player}</TalkLayout> : player}
      </div>
      <button ref={close} className="pv-close" aria-label="Close" onClick={leave}><X size={22} /></button>
      {items.length > 1 && <>
        <span className="pv-count" aria-hidden>{k + 1}/{items.length}</span>
        {k > 0 && <button className="pv-nav prev" aria-label="Previous video" onClick={() => go(-1)}><ChevronLeft size={24} /></button>}
        {k < items.length - 1 && <button className="pv-nav next" aria-label="Next video" onClick={() => go(1)}><ChevronRight size={24} /></button>}
      </>}
      {(hasNext || hasPrev) && !panel && <div className="pvv-feednav" role="group" aria-label="Feed videos">
        <button type="button" aria-label="Previous video in the feed" disabled={!hasPrev} onClick={() => step(-1)}><ChevronUp size={20} /></button>
        <button type="button" aria-label="Next video in the feed" disabled={!hasNext} onClick={() => step(1)}><ChevronDown size={20} /></button>
      </div>}
      {hint && hasNext && !panel && <span className="pvv-more" role="status"><ChevronUp size={16} aria-hidden /> Swipe up for more videos</span>}
    </div>,
    document.body,
  )
}

const halt = (e: React.SyntheticEvent) => e.stopPropagation()

/** Seek a video and play from there. */
function seekTo(el: HTMLVideoElement | null, s: number) {
  if (!el) return
  el.currentTime = Math.max(0, Math.min(s, (el.duration || Infinity) - 0.1))
  void el.play().catch(() => {})
}

type MomentComment = { id: string; body: string; hidden_at: string | null; author: string; profiles: { username: string; display_name: string | null; avatar_path: string | null } | null }

/** The viewer with a post around it: video, Moments, controls, and the conversation panel. */
function TalkLayout({ talk, el, panel, setPanel, videoKey, children }: { talk: ViewerTalk; el: HTMLVideoElement | null; panel: boolean; setPanel: (v: boolean | ((p: boolean) => boolean)) => void; videoKey: string; children: React.ReactNode }) {
  const [t, setT] = useState(0)
  const [dur, setDur] = useState(0)
  const [seed, setSeed] = useState<{ text: string; n: number } | undefined>()
  const [list, setList] = useState<MomentComment[]>([])
  // Only comments that name a time are needed for Moments; the policies decide which ones this member may read.
  const loadMoments = useCallback(async () => {
    const { data } = await supabase.from('comments').select('id, body, hidden_at, author, profiles:author(username, display_name, avatar_path)')
      .eq('post_id', talk.postId).like('body', '%:%').order('created_at', { ascending: false }).limit(300)
    setList((data ?? []) as unknown as MomentComment[])
  }, [talk.postId])
  useEffect(() => { void loadMoments() }, [loadMoments, videoKey])
  useEffect(() => { const f = () => void loadMoments(); window.addEventListener('vybe:comment-sent', f); return () => window.removeEventListener('vybe:comment-sent', f) }, [loadMoments])
  useEffect(() => {
    if (!el) return
    const tick = () => setT(el.currentTime || 0), meta = () => setDur(Number.isFinite(el.duration) ? el.duration : 0)
    tick(); meta()
    el.addEventListener('timeupdate', tick); el.addEventListener('seeked', tick); el.addEventListener('loadedmetadata', meta); el.addEventListener('durationchange', meta)
    return () => { el.removeEventListener('timeupdate', tick); el.removeEventListener('seeked', tick); el.removeEventListener('loadedmetadata', meta); el.removeEventListener('durationchange', meta) }
  }, [el])
  const { uid } = useAuth()
  const [friends, setFriends] = useState<Set<string>>(() => new Set())
  useEffect(() => { if (uid && list.length) friendIds(uid).then(ids => setFriends(new Set(ids))).catch(() => {}) }, [uid, list.length > 0]) // eslint-disable-line react-hooks/exhaustive-deps
  const marks = useMemo(() => (dur > 0 ? moments(list, dur) : []), [list, dur])
  const now = momentNow(marks, t)
  const said = now ? list.find(c => c.id === now.ids[0]) : undefined
  const commentAt = () => { el?.pause(); setSeed(s => ({ text: clock(t), n: (s?.n ?? 0) + 1 })); setPanel(true) }
  const seek = useCallback((s: number) => seekTo(el, s), [el])
  const pulse = useMemo<PulseTalk>(() => ({
    marks,
    // A friend's words are the ones shown, when a friend is among those talking about that moment.
    about: m => {
      const said = m.ids.map(id => list.find(x => x.id === id)).filter(c => c !== undefined)
      const c = said.find(x => friends.has(x.author)) ?? said[0]
      return c ? { who: c.profiles ? (c.profiles.display_name || c.profiles.username) : 'Someone', body: c.body, friend: friends.has(c.author) } : null
    },
  }), [marks, list, friends])
  const talkBtn = talk.off ? 'Comments are turned off' : talk.hideCounts ? 'Comments' : `Comments, ${talk.count}`
  return (
    <div className="pvv-wrap">
      <div className="pvv-main">
        <PulseContext.Provider value={pulse}>{children}</PulseContext.Provider>
        {said && !panel && <button className="pvv-said" key={now!.s} onClick={() => setPanel(true)} aria-label={`A comment about ${clock(now!.s)}: ${said.body}. Open the conversation`}>
          {said.profiles && <Avatar size="sm" path={said.profiles.avatar_path} uid={said.author} name={said.profiles.display_name || said.profiles.username} />}
          <span><b>{said.profiles ? (said.profiles.display_name || said.profiles.username) : 'Someone'}</b> at {clock(now!.s)}<span className="pvv-said-t">{said.body}</span></span>
          {now!.ids.length > 1 && <span className="pvv-said-n">+{now!.ids.length - 1}</span>}
        </button>}
      </div>
      <div className="pvv-under">
        <div className="pvv-bar">
          <button className={`pvv-act${talk.liked ? ' on' : ''}`} aria-pressed={talk.liked} aria-label={talk.liked ? 'Unlike' : 'Like'} onClick={talk.onLike}>
            <Heart size={22} fill={talk.liked ? 'currentColor' : 'none'} aria-hidden />{talk.likes > 0 && !talk.hideCounts && <span>{compactNumber(talk.likes)}</span>}</button>
          <button className={`pvv-act${panel ? ' on' : ''}`} aria-expanded={panel} aria-label={talkBtn} onClick={() => setPanel(p => !p)}>
            <MessageCircle size={22} aria-hidden />{talk.count > 0 && !talk.hideCounts && <span>{compactNumber(talk.count)}</span>}</button>
          {!talk.off && <button className="pvv-act pvv-at" aria-label={`Comment at ${clock(t)}`} onClick={commentAt}><MessageSquarePlus size={20} aria-hidden /><span>at {clock(t)}</span></button>}
          <span className="grow" />
          <button className="pvv-act" aria-label="Share" onClick={talk.onShare}><Send size={21} aria-hidden /></button>
          <button className={`pvv-act${talk.saved ? ' on' : ''}`} aria-pressed={talk.saved} aria-label={talk.saved ? 'Unsave' : 'Save'} onClick={talk.onSave}><Bookmark size={22} fill={talk.saved ? 'currentColor' : 'none'} aria-hidden /></button>
        </div>
      </div>
      {panel && <aside className="pvv-talk" aria-label="Conversation">
        <div className="pvv-talk-h"><b>Conversation</b>{marks.length > 0 && <span className="t-meta">Tap a time to jump the video there</span>}
          <button className="icon-btn" aria-label="Close the conversation" onClick={() => setPanel(false)}><X size={20} /></button></div>
        <div className="pvv-talk-b">
          <Suspense fallback={<span className="spinner" role="status" aria-label="Loading comments" />}>
            <Comments postId={talk.postId} postAuthor={talk.postAuthor} space off={talk.off} body={talk.body} kind={talk.kind ?? 'general'} planId={talk.planId ?? null}
              aiOff={talk.aiOff} audience={talk.audience ?? 'everyone'} onSeek={seek} seed={seed} />
          </Suspense>
        </div>
      </aside>}
    </div>
  )
}

function Player({ item, at, onEl }: { item: Item; at: number; onEl?: (v: HTMLVideoElement | null) => void }) {
  const stream = useStreamSource(item.path, true)
  const hls = stream.hls
  const direct = isStreamPath(item.path)
  // The file itself: only when there is no HLS (a stored file, or a Stream upload whose HLS failed).
  const signed = useSignedState(!hls && !stream.pending && (!direct || !stream.processing) ? item.path : null)
  const poster = useSigned(item.poster_path ?? null)
  const [el, setElRaw] = useState<HTMLVideoElement | null>(null)
  const setEl = useCallback((v: HTMLVideoElement | null) => { setElRaw(v); onEl?.(v) }, [onEl])
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  const fix = useBlankFix(item.path)
  useHlsAttach(el, hls, fix.light, stream.fail)
  useBlankGuard(el, true, () => void fix.next({ hls: Boolean(hls), fail: stream.fail, rescue: stream.rescue, hasCopy: false, giveUp: () => setState('failed') }))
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
              {(src || hls) && <video key={`${attempt}:${hls ? `hls${fix.light ? '-light' : ''}` : 'file'}`} ref={setEl} src={src} poster={poster ?? undefined} autoPlay playsInline
                muted={Boolean(item.muted)} preload="auto" aria-label="Post video"
                onLoadedMetadata={e => { const v = e.currentTarget, t = Math.max(at, from); if (t > 0 && t < (v.duration || Infinity)) v.currentTime = t }}
                onPlaying={() => setState('ready')} onCanPlay={() => setState(s => (s === 'loading' ? 'ready' : s))}
                // Reached by a swipe, a browser may refuse to start it with sound: it then plays muted (Pulse's sound button turns it on).
                onLoadedData={e => { const v = e.currentTarget; if (v.paused && !document.hidden) void v.play().catch((err: unknown) => { if ((err as { name?: string })?.name === 'NotAllowedError' && !v.muted) { v.muted = true; void v.play().catch(() => {}) } }) }}
                onTimeUpdate={e => { const v = e.currentTarget; if (to != null && v.currentTime >= to) { v.pause(); v.currentTime = to } }}
                onError={() => { if (hls) stream.fail(); else setState('failed') }} />}
              {state === 'loading' && <span className="spinner pv-spin" role="status" aria-label="Loading video" />}
              {el && <PulsePlayer el={el} lensSrc={src} locked={Boolean(item.muted)} />}
            </>}
    </div>
  )
}
