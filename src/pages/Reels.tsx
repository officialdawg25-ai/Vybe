import { refreshExtras } from '../lib/postExtras'
import { insights, learn, myAffinity, onScreen, personalise, ui, view } from '../lib/engagement'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { hlsMode, isStreamPath, primeStream, useHlsAttach, useStreamSource } from '../lib/stream'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Ban, BarChart3, BellOff, Bookmark, Camera, EyeOff, Flag, Heart, Link2, Maximize2, MessageCircle, MessageCircleOff, Minimize2, MoreHorizontal, Music2, Pencil, PictureInPicture2, RotateCcw, Send, ThumbsDown, Trash2, UserCheck, UserPlus, UserRound, Volume2, VolumeX, X } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { cursorOf, fetchPosts, friendIds, sharePost } from '../lib/posts'
import { useChromeless } from '../lib/chrome'
import { playSound } from '../lib/sounds'
import { Avatar, Empty, ErrorState, Spinner, errMsg, toast, useSigned, useSignedState } from '../ui'
import { Emoji } from '../components/Emoji'
import { NameTick } from '../components/VerifiedBadge'
import type { Post } from '../lib/types'
import { signedUrl } from '../lib/media'
import { useOnline } from '../lib/offlineMode'
import { noteWatched, pruneSaved, savedReelUrl, savedReels, type SavedReel } from '../lib/offlineReels'
import { usePolicy } from '../lib/dataMode'
import { record } from '../lib/metrics'
import { fmtMs, filterCss, readReelEdit, songUrl, type StudioSong } from '../lib/studio'
import { useVideoSong } from '../lib/syncAudio'
import { problemText, useVideoRecovery } from '../lib/mediaRecovery'
import { useBlankFix, useBlankGuard, useShortOfDecoders } from '../lib/blankVideo'
import { keepValue, keptValue } from '../lib/keptAsync'
import { reelFit } from '../lib/reelFit'
import StageLive from './StageLive'
import { markCopyBroken, noteStall, pickContext, pickVideoPath, setVideoQuality, useBrokenVersion, useStalledLow, useVideoQuality } from '../lib/videoQuality'
import { brandUrl } from '../lib/social'
import { ReportSheet } from '../components/Report'
import { StudioSheet } from '../components/studio/Overlays'
import { PUBLIC_ORIGIN } from '../lib/native'
import { useAsync } from '../lib/hooks'
import { allowed, feedPrefs, hidePost, mutePerson, notInterested } from '../lib/feedPrefs'

const ConversationSpace = lazy(() => import('../components/ConversationSpace'))

/** A post can open here if it has a video (a reel, or a post's video tapped in the feed). */
const videoOf = (p: Post) => p.post_media?.find(m => m.type === 'video') ?? (p.media_type === 'video' && p.media_path ? { path: p.media_path, type: 'video' as const, poster_path: null, display_path: null } : null)
const count = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n))

/**
 * Reels: full-height vertical videos, one per screen. Swipe (or scroll, or use the arrow keys) to move; the one on screen
 * plays and the rest pause. Sound is one switch for every reel. Likes, comments (text, voice or video notes), sharing and
 * saving are the same records as posts, so counts and privacy follow the post rules.
 */
type FeedId = 'foryou' | 'friends' | 'stage'

/**
 * The entertainment screen: three feeds behind one set of tabs, For you, Friends and VYBE STAGE (who is live now).
 * For you and Friends each keep their own list, place and loaded pages when you switch away and back; only the visible
 * one plays. VYBE STAGE joins a broadcast only while its tab is open (a live room never runs in the background), and
 * remembers which broadcast you were on. The tab is in the address (?feed=friends / ?feed=stage), so Back and links work.
 */
export default function Reels({ mode = 'reels' }: { mode?: 'reels' | 'videos' }) {
  const nav = useNavigate()
  useChromeless()
  // 'reels': reels only. 'videos': the videos people posted to the feed, never reels (opened by tapping a feed video).
  const videos = mode === 'videos'
  const [params, setParams] = useSearchParams()
  const asked = params.get('feed')
  const feed: FeedId = asked === 'friends' ? 'friends' : asked === 'stage' && !videos ? 'stage' : 'foryou'
  const [opened, setOpened] = useState<Set<FeedId>>(() => new Set([feed]))
  useEffect(() => { setOpened(o => (o.has(feed) ? o : new Set([...o, feed]))) }, [feed])
  useEffect(() => { document.title = feed === 'stage' ? 'VYBE STAGE · Live now' : `${videos ? 'Videos' : 'Reels'} · VYBE` }, [videos, feed])
  const choose = (f: FeedId) => {
    if (f === feed) return
    const next = new URLSearchParams(params)
    if (f === 'foryou') next.delete('feed'); else next.set('feed', f)
    setParams(next, { replace: true })
  }
  const TABS: [FeedId, string][] = videos ? [['foryou', 'For you'], ['friends', 'Friends']] : [['foryou', 'For you'], ['friends', 'Friends'], ['stage', 'VYBE STAGE']]
  return (
    <div className={`reels${feed === 'stage' ? ' on-stage' : ''}`}>
      <header className="reels-top">
        <h1 className="sr-only">{videos ? 'Videos' : 'Watch'}</h1>
        <div className="reels-tabs" role="tablist" aria-label={videos ? 'Videos feed' : 'Choose a feed'}>
          {TABS.map(([id, l]) => <button key={id} role="tab" id={`rt-${id}`} aria-controls={`rf-${id}`} aria-selected={feed === id} className={feed === id ? 'on' : ''} onClick={() => choose(id)}>
            {id === 'stage' && <span className="reels-live-dot" aria-hidden />}{l}</button>)}
        </div>
        {videos
          ? <button type="button" className="reels-cam" aria-label="Close videos" onClick={() => (history.length > 1 ? nav(-1) : nav('/app'))}><X size={24} /></button>
          : feed === 'stage' ? null
          : <Link to="/app/reels/new" className="reels-cam" aria-label="Create a reel"><Camera size={24} /></Link>}
      </header>
      {(['foryou', 'friends'] as const).map(f => opened.has(f) && <ReelFeed key={f} feed={f} visible={feed === f} videos={videos} />)}
      {feed === 'stage' && <div id="rf-stage" role="tabpanel" aria-labelledby="rt-stage" className="reels-feed"><StageLive embedded /></div>}
    </div>
  )
}

function ReelFeed({ feed, visible, videos }: { feed: 'foryou' | 'friends'; visible: boolean; videos: boolean }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const kind = videos ? { videos: true } : { reels: true }
  const [items, setItems] = useState<Post[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [err, setErr] = useState('')
  const online = useOnline()
  const [more, setMore] = useState(true)
  // Sound is on by default and stays as the viewer leaves it (one setting for every reel, kept on this device).
  const prefs = useReelPrefs()
  const muted = !prefs.sound
  const setMuted = (m: boolean) => setReelPrefs({ sound: !m })
  // A browser that refuses sound before the first tap: the reel plays silently and the first touch, click or key turns
  // the sound on (the native apps allow sound straight away). Nothing pretends the browser rule isn't there.
  const [blocked, setBlocked] = useState(false)
  useEffect(() => {
    if (!blocked) return
    const unlock = () => {
      const el = reelNow.el
      if (el && !el.dataset.keepMuted) { el.muted = false; void el.play().catch(() => {}) }
      reelNow.unblock?.()
      setBlocked(false)
    }
    const evs = ['pointerup', 'keydown', 'touchend'] as const
    evs.forEach(e => document.addEventListener(e, unlock, { once: true, capture: true }))
    return () => evs.forEach(e => document.removeEventListener(e, unlock, { capture: true }))
  }, [blocked])
  const [active, setActive] = useState(0)
  const [comments, setComments] = useState<Post | null>(null)
  const loading = useRef(false)
  const list = useRef<HTMLDivElement>(null)
  const policy = usePolicy()
  const [playingId, setPlayingId] = useState<string | null>(null)        // the reel that has actually started
  const [menu, setMenu] = useState<Post | null>(null)
  const friends = useRef<string[] | null>(null)
  // Opened from a suggested reel on Home, or from a video tapped in the feed (any post with a video, not only reels): that
  // video plays first (from `t` seconds when given), then the usual list follows. Back returns to where it was opened.
  const [params] = useSearchParams()
  const [{ start, startAt }] = useState(() => (visible ? { start: params.get('start'), startAt: Number(params.get('t')) || 0 } : { start: null, startAt: 0 }))

  // The list this phone was given last time shows at once, starting after the reel that was being watched; the fresh list
  // joins below it when it arrives, so nothing on screen moves.
  const keepKey = `reels:${videos ? 'videos' : 'reels'}:${feed}`
  const activeRef = useRef(0); activeRef.current = active
  const itemsRef = useRef<Post[]>([]); itemsRef.current = items
  const kept = useRef(false)
  const load = useCallback(async (cursor?: string) => {
    if (loading.current) return
    loading.current = true
    try {
      if (feed === 'friends' && !friends.current) friends.current = await friendIds(uid!)
      if (feed === 'friends' && !friends.current?.length) { setItems([]); setMore(false); setState('ready'); return }
      const scope = feed === 'friends' ? { authors: friends.current!.slice(0, 300) } : {}
      const opened = !cursor && start
      const [all, found, prefs] = await Promise.all([fetchPosts({ uid: uid!, ...kind, cursor, ...scope }), opened ? fetchPosts({ uid: uid!, ids: [start] }).catch(() => null) : Promise.resolve([]), feedPrefs(uid!).catch(() => null)])
      // What the viewer hid, said they're not interested in, or muted never comes back (migration 73); creators they
      // finish move up a little and ones they keep skipping move down within the page (migration 75, lib/engagement).
      const aff = feed === 'foryou' ? await myAffinity().catch(() => null) : null
      const rows = personalise(prefs ? allowed(all, prefs) : all, aff?.creators)
      // The opened video belongs to this list only (a reel never opens among feed videos, nor a feed video among reels).
      const first = (found ?? []).filter(p => videoOf(p) && Boolean((p as { is_reel?: boolean }).is_reel) === !videos)
      if (opened && !first.length) toast(found ? 'That video isn’t available any more.' : `Couldn’t open that video. Showing ${videos ? 'videos' : 'reels'} instead.`)
      const was = kept.current && !cursor
      // Kept reels that are not in the fresh list are asked for by id: one deleted, blocked or hidden since is taken out.
      const old = was ? itemsRef.current.filter(p => !rows.some(r => r.id === p.id)).map(p => p.id) : []
      const still = old.length ? await fetchPosts({ uid: uid!, ids: old }).then(r => (prefs ? allowed(r, prefs) : r)).catch(() => []) : []
      kept.current = false
      if (was) setItems(x => {
        const now = new Map([...still, ...rows].map(r => [r.id, r]))
        const upTo = x.slice(0, activeRef.current + 1).flatMap(p => now.get(p.id) ?? [])
        return [...upTo, ...rows.filter(r => !upTo.some(p => p.id === r.id))]
      })
      else setItems(x => (cursor ? [...x, ...rows.filter(r => !x.some(y => y.id === r.id))] : [...first, ...rows.filter(r => !first.some(f => f.id === r.id))]))
      setMore(all.length > 0); setState('ready')
      // Saved-for-offline reels this account can no longer see are removed (once per session, row security decides).
      if (!videos && !cursor) void pruneSaved(uid!, ids => fetchPosts({ uid: uid!, ids }).then(r => r.map(p => p.id))).catch(() => {})
    } catch (e) {
      // A failed next page keeps what is on screen (the reel being watched must not vanish); only a failed first load shows the error.
      const shown = kept.current; kept.current = false
      if (shown && navigator.onLine !== false) return                 // what this phone kept stays on screen
      if (cursor) { setMore(false); toast(`Couldn’t load more ${videos ? 'videos' : 'reels'}. Pull back to the top to try again.`) } else { setErr(errMsg(e)); setState('error') }
    } finally { loading.current = false }
  }, [uid, feed, start, videos]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { primeStream(items.map(p => videoOf(p)?.path)) }, [items])     // which reels have an adaptive Stream copy
  useEffect(() => {
    const k = start ? null : keptValue<Post[]>(uid, keepKey)
    kept.current = Boolean(k?.length)
    setItems(k ?? []); setActive(0); setMore(true); setState(k?.length ? 'ready' : 'loading'); list.current?.scrollTo({ top: 0 }); void load()
  }, [load]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (state !== 'ready' || !items.length) return
    const ahead = items.slice(active + 1, active + 9)
    keepValue(uid, keepKey, ahead.length ? ahead : items.slice(0, 8))
  }, [items, active, state]) // eslint-disable-line react-hooks/exhaustive-deps
  // Fetch the next page while two reels are still left.
  useEffect(() => { if (more && !kept.current && items.length && active >= items.length - 2) void load(cursorOf(items.at(-1)!)) }, [active, items, more, load])
  // The viewer scrolling back up wins over "Play next": no automatic move down for a moment after they go up.
  const lastTop = useRef(0), upAt = useRef(0)
  const onScroll = () => {
    const el = list.current; if (!el) return
    if (el.scrollTop < lastTop.current - 2) upAt.current = Date.now()
    lastTop.current = el.scrollTop
    setActive(Math.round(el.scrollTop / el.clientHeight))
  }
  // Which reels hold a video element: the current one, plus its neighbours once it is playing (so on a slow link they never
  // compete with it). A reel that already holds one keeps it while it stays next to the current reel, so swiping back and
  // forth does not drop and re-download it.
  const short = useShortOfDecoders()
  const warm = useRef(new Set<string>())
  const near = useMemo(() => {
    const ids = new Set<string>()
    items.forEach((p, i) => {
      const side = policy.prefetchNextVideo && !short && Math.abs(i - active) <= 1
      if (i === active || (side && (playingId === items[active]?.id || warm.current.has(p.id)))) ids.add(p.id)
    })
    warm.current = ids
    return ids
  }, [items, active, playingId, policy.prefetchNextVideo, short])
  // The app's own moves (Play next, the arrow keys) glide; the moment the viewer touches, scrolls or drags, that glide is
  // stopped where it is, so their own swipe (up to the reel they just watched, say) is never overridden by it.
  const gliding = useRef(false)
  const go = (d: number) => {
    const el = list.current; if (!el) return
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
    gliding.current = smooth
    el.scrollTo({ top: (Math.round(el.scrollTop / el.clientHeight) + d) * el.clientHeight, behavior: smooth ? 'smooth' : 'auto' })
  }
  useEffect(() => {
    const el = list.current; if (!el) return
    const stop = () => { if (!gliding.current) return; gliding.current = false; el.scrollTo({ top: el.scrollTop, behavior: 'instant' as ScrollBehavior }) }
    const done = () => { gliding.current = false }
    const evs = ['wheel', 'touchstart', 'pointerdown'] as const
    evs.forEach(e => el.addEventListener(e, stop, { passive: true, capture: true }))
    el.addEventListener('scrollend', done)
    return () => { evs.forEach(e => el.removeEventListener(e, stop, { capture: true })); el.removeEventListener('scrollend', done) }
  }, [state, items.length > 0])
  const patch = (p: Post) => setItems(x => x.map(y => (y.id === p.id ? p : y)))

  return (
    <div id={`rf-${feed}`} role="tabpanel" aria-labelledby={`rt-${feed}`} className="reels-feed" hidden={!visible}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); go(1) } else if (e.key === 'ArrowUp') { e.preventDefault(); go(-1) } }}>
      {state === 'loading' ? <div className="reels-msg"><Spinner /></div>
        : state === 'error' && !online && !videos ? <OfflineReels uid={uid!} visible={visible} onRetry={() => { setState('loading'); void load() }} />
        : state === 'error' ? <div className="reels-msg"><ErrorState message={err} onRetry={() => { setState('loading'); void load() }} /></div>
        : !items.length ? <div className="reels-msg">{videos
          ? <Empty title={feed === 'friends' ? 'No videos from friends yet' : 'No videos yet'} action={<button className="btn primary" onClick={() => nav('/app/create')}>Post a video</button>}>Videos posted to the feed show up here.</Empty>
          : <Empty title={feed === 'friends' ? 'No reels from friends yet' : 'No reels yet'} action={<button className="btn primary" onClick={() => nav('/app/reels/new')}>Create the first reel</button>}>Short vertical videos from people and pages show up here.</Empty>}</div>
        : (
          <div ref={list} className="reels-list" onScroll={onScroll} tabIndex={0} aria-label={`${videos ? 'Videos' : 'Reels'}: swipe up for the next one`} role="feed" aria-busy={loading.current}>
            {/* Only the reel on screen holds a video element, plus the ones either side once it is playing (so on a slow link
                they never compete with it for bandwidth; skipped on constrained devices). The rest are posters, so scrolling
                far never piles up players or downloads. */}
            {items.map((p, i) => <Reel key={p.id} post={p} startAt={p.id === start ? startAt : 0} active={visible && i === active} near={visible && near.has(p.id)} onStarted={() => setPlayingId(p.id)} muted={muted || blocked} setMuted={setMuted} onBlocked={() => setBlocked(true)} onChange={patch} onComments={() => setComments(p)} onMore={() => setMenu(p)} onEnded={() => { if (visible && i === active && i < items.length - 1 && Date.now() - upAt.current > 2500) go(1) }} onRemoved={() => setItems(x => x.filter(y => y.id !== p.id))} />)}
            {!more && <div className="reels-end">You’re all caught up.</div>}
          </div>
        )}
      {blocked && visible && <div className="reels-sound-hint" role="status"><VolumeX size={16} aria-hidden /> Tap anywhere for sound</div>}
      {menu && <ReelMenu post={menu} onClose={() => setMenu(null)} onChange={patch}
        onComments={() => { setComments(menu); setMenu(null) }}
        onRemoved={(by = 'post') => { setItems(x => x.filter(y => (by === 'author' ? y.author !== menu.author : y.id !== menu.id))); setMenu(null) }} />}
      {comments && <Suspense fallback={null}><ConversationSpace post={comments} onChange={patch} onClose={() => setComments(null)} /></Suspense>}
    </div>
  )
}

/**
 * No connection: the reels this member watched and kept on this phone (lib/offlineReels), newest first, played from the
 * phone. Comments, likes and sharing need the connection and are not shown here.
 */
function OfflineReels({ uid, visible, onRetry }: { uid: string; visible: boolean; onRetry: () => void }) {
  const [list, setList] = useState<SavedReel[] | null>(null)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { void savedReels(uid).then(setList, () => setList([])) }, [uid])
  if (!list) return <div className="reels-msg"><Spinner /></div>
  if (!list.length) return <div className="reels-msg"><Empty title="You're offline" action={<button className="btn primary" onClick={onRetry}>Try again</button>}>Reels you watch on Wi-Fi are kept on this phone, so you can watch them again without a connection.</Empty></div>
  return (<>
    <div className="reels-offline-note" role="status">You're offline · {list.length} saved {list.length === 1 ? 'reel' : 'reels'}</div>
    <div ref={box} className="reels-list" tabIndex={0} aria-label="Saved reels: swipe up for the next one" role="feed"
      onScroll={() => { const el = box.current; if (el) setActive(Math.round(el.scrollTop / el.clientHeight)) }}>
      {list.map((r, i) => <OfflineReel key={r.id} uid={uid} saved={r} active={visible && i === active} near={Math.abs(i - active) <= 1} />)}
    </div>
  </>)
}
function OfflineReel({ uid, saved, active, near }: { uid: string; saved: SavedReel; active: boolean; near: boolean }) {
  const [url, setUrl] = useState<string | null>(null)
  const v = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    if (!near || saved.hls) return
    let u: string | null = null, live = true
    void savedReelUrl(uid, saved.id).then(x => { if (live) { u = x; setUrl(x) } else if (x) URL.revokeObjectURL(x) })
    return () => { live = false; if (u) URL.revokeObjectURL(u); setUrl(null) }
  }, [uid, saved.id, saved.hls, near])
  const [el, setEl] = useState<HTMLVideoElement | null>(null)
  const setV = useCallback((x: HTMLVideoElement | null) => { v.current = x; setEl(x) }, [])
  useHlsAttach(el, near ? saved.hls?.url ?? null : null, false, () => {})
  useEffect(() => { const el = v.current; if (!el) return; if (active) void el.play().catch(() => {}); else el.pause() }, [active, url, el])
  const p = saved.post as Post & { profiles?: { username?: string; display_name?: string } }
  const who = p.profiles?.display_name || p.profiles?.username || ''
  return (
    <article className="reel" aria-label={who ? `Reel by ${who}` : 'Reel'}>
      {url || (near && saved.hls) ? <video ref={setV} className="reel-video" src={url ?? undefined} playsInline loop preload="auto" onClick={e => { const el = e.currentTarget; if (el.paused) void el.play(); else el.pause() }} aria-label="Reel video" />
        : <div className="reel-video" aria-hidden />}
      <div className="reel-shade" aria-hidden />
      <div className="reel-info">{who && <b className="reel-author">{who}</b>}{saved.post.body && <p className="reel-caption clamp-2">{saved.post.body}</p>}</div>
    </article>
  )
}

/** The single file this phone kept of a reel (lib/offlineReels), as an address to play, or null. */
function useSavedCopy(uid: string | null | undefined, id: string, on: boolean) {
  const [s, set] = useState<{ of: string | null; url: string | null }>({ of: null, url: null })
  useEffect(() => {
    if (!on || !uid) return
    let live = true, u: string | null = null
    void savedReelUrl(uid, id).catch(() => null).then(x => { if (!live) { if (x) URL.revokeObjectURL(x); return } u = x; set({ of: id, url: x }) })
    return () => { live = false; if (u) URL.revokeObjectURL(u); set({ of: null, url: null }) }
  }, [uid, id, on])
  const mine = on && s.of === id
  return { url: mine ? s.url : null, checking: on && Boolean(uid) && !mine, drop: () => set({ of: id, url: null }) }
}

function Reel({ post, startAt, active, near, onStarted, muted, setMuted, onBlocked, onChange, onComments, onMore, onEnded }: { post: Post; startAt: number; active: boolean; near: boolean; onStarted: () => void; muted: boolean; setMuted: (m: boolean) => void; onBlocked: () => void; onChange: (p: Post) => void; onComments: () => void; onMore: () => void; onEnded: () => void; onRemoved: () => void }) {
  const prefs = useReelPrefs()
  const { uid } = useAuth()
  const media = videoOf(post)
  // The file to play: the original, or its smaller copy (lib/videoQuality: Auto / Original / Data saver).
  const reelPolicy = usePolicy()
  const quality = useVideoQuality(), stalledLow = useStalledLow(); useBrokenVersion()
  const fix = useBlankFix(media?.path)
  const pick = media ? pickVideoPath(media, fix.small ? 'small' : quality, pickContext(reelPolicy, stalledLow)) : null
  // Adaptive HLS from Cloudflare Stream when its copy is ready (lib/stream); otherwise the stored file, as before.
  const stream = useStreamSource(media?.path, near)
  const hls = stream.hls
  // A reel uploaded straight to Stream has no stored file: its MP4 is fetched only if it must play without HLS.
  const direct = isStreamPath(media?.path)
  const signed = useSignedState(near && !hls && (!direct || (!stream.pending && !stream.processing)) ? pick?.path ?? null : null)
  // A reel watched before that this phone holds as one file plays from it, connection or not.
  const own = useSavedCopy(uid, post.id, near && !hls && !stream.pending)
  const src = hls ?? own.url ?? (own.checking ? null : signed.forPath === pick?.path ? signed.url : null)   // never the previous file under the new one's name
  const poster = useSigned(media?.poster_path ?? null)
  const v = useRef<HTMLVideoElement | null>(null)
  const [vidEl, setVidEl] = useState<HTMLVideoElement | null>(null)
  useHlsAttach(vidEl, hls, Boolean(pick?.small) || fix.light, stream.fail)
  const setVideo = useCallback((el: HTMLVideoElement | null) => { v.current = el; setVidEl(el) }, [])
  const art = useRef<HTMLElement>(null)
  const [paused, setPaused] = useState(false)
  const [buffering, setBuffering] = useState(false)
  const [height, setHeight] = useState(0)                             // the one rendition there is (no adaptive streams yet)
  // Framing: a vertical video close to the screen's shape fills it edge to edge (trimming at most a sliver); anything else
  // (landscape, square, a very different shape) is shown whole on black. Never stretched.
  const [dims, setDims] = useState<[number, number]>([0, 0])
  const [fit, setFit] = useState<'cover' | 'contain'>('cover')
  useEffect(() => {
    const el = vidEl; if (!el) return
    const measure = () => setFit(reelFit(dims[0], dims[1], el.clientWidth, el.clientHeight))
    measure()
    const ro = new ResizeObserver(measure); ro.observe(el)                // rotation, window resize
    return () => ro.disconnect()
  }, [vidEl, dims])
  const [full, setFull] = useState(false)
  // Views and learning (lib/engagement): time on screen while this reel is the active one, and whether it was watched to
  // the end. Finishing a creator's reel nudges them up for this viewer; leaving within two seconds nudges them down.
  const seen = useRef<{ at: number; done: boolean } | null>(null)
  useEffect(() => {
    if (!active) return
    seen.current = { at: performance.now(), done: false }
    const off = post.author === uid ? () => {} : onScreen(() => { const s = seen.current; if (s) view(post.id, performance.now() - s.at, s.done) })
    return () => {
      off()
      const s = seen.current; seen.current = null
      if (!s || post.author === uid) return
      const ms = performance.now() - s.at
      view(post.id, ms, s.done)
      if (s.done) learn('creator', post.author, 0.5); else if (ms < 2000) learn('creator', post.author, -0.3)
    }
  }, [active, post.id, post.author, uid])
  const resumed = useRef(false)
  // "Play next" moves on only after this reel has really played since it came on screen this time: coming back to a
  // reel that already finished (or one reloaded near its end) must never throw the viewer straight back down.
  const watched = useRef({ s: 0, last: -1, since: 0 })
  const finish = () => { const w = watched.current; if (active && w.s >= 0.25 && Date.now() - w.since >= 1200) { w.s = 0; onEnded() } }
  useEffect(() => {
    watched.current = { s: 0, last: -1, since: Date.now() }
    const el = v.current
    if (!active || !el || !el.duration) return
    // Back on a reel that was left at (or near) its end: it starts again from the beginning.
    const a = trim ? trim[0] / 1000 : 0, b = trim ? trim[1] / 1000 : el.duration
    if (el.ended || el.currentTime >= b - 0.4) el.currentTime = a
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps
  const [burst, setBurst] = useState(0)
  const [pct, setPct] = useState(0)
  const lastTap = useRef(0)
  const liked = post.mine_reaction.length > 0, saved = post.mine_save.length > 0
  const likes = post.reactions[0]?.count ?? 0, comments = post.comments[0]?.count ?? 0
  const author = post.profiles
  const nav = useNavigate()
  const edit = readReelEdit(post.reel_edit)
  // Expired link → one silent re-sign; offline → waits for the connection; no frame after 12 s → a hint with Retry.
  const rec = useVideoRecovery(signed.refresh, { wanted: active && !paused, src, file: pick?.path })
  // Sound but no picture (lib/blankVideo): try the other versions, from the same moment, before giving up.
  useBlankGuard(vidEl, active && !paused, () => {
    switchFrom.current = v.current?.currentTime ?? 0
    if (own.url) own.drop(); else void fix.next({ hls: Boolean(hls), fail: stream.fail, rescue: stream.rescue, hasCopy: Boolean(pick?.hasCopy && !pick.small), giveUp: rec.giveUp })
  })
  // Switching quality continues from the same moment (the element reloads with the other file; one song session).
  const switchFrom = useRef(0), shownFile = useRef(pick?.path)
  if (shownFile.current !== pick?.path) { switchFrom.current = v.current?.currentTime ?? 0; shownFile.current = pick?.path }
  useEffect(() => { if (active) Object.assign(reelNow, { height, small: Boolean(pick?.small), el: v.current, unblock: song.unblock, time: v.current?.currentTime ?? 0, toggleFull }) })
  const failed = rec.problem !== null
  const [rate, setRate] = useState<number | null>(null)               // the viewer's own speed (menu)
  const holdT = useRef<number | null>(null)
  const held = useRef(false)
  const gesture = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const swallow = useRef(false)                                       // the click after a hold or a swipe is not a tap
  const [time, setTime] = useState(0), [dur, setDur] = useState(0)
  const speed = rate ?? edit.speed ?? 1
  const trim = edit.trim
  // The song plays with the video, from the moment the creator chose, at the creator's mix. The video is its clock
  // (lib/syncAudio): it starts only once frames are moving and pauses, seeks, buffers and loops with the video.
  const preview = post.track?.preview_path ?? null
  const hasSong = Boolean((preview || post.music_path) && (post.reel_edit ? edit.ms != null : true))
  const [songSrc, setSongSrc] = useState<string | null>(null)
  useEffect(() => { let live = true; if (hasSong && near) void songUrl({ preview_path: preview, music_path: post.music_path }).then(u => live && setSongSrc(u)); return () => { live = false } }, [hasSong, near, preview, post.music_path])
  const creatorSpeed = edit.speed ?? 1
  const song = useVideoSong(vidEl, songSrc, { enabled: active, muted, volume: (edit.mv ?? 1) * prefs.volume, start_ms: edit.ms ?? post.music_start_ms ?? 0, clip_ms: trim ? (trim[1] - trim[0]) / creatorSpeed : 0, trim_start_ms: trim?.[0], speed: creatorSpeed })
  useEffect(() => { const el = v.current; if (el) { el.playbackRate = speed; el.volume = (edit.ov ?? 1) * prefs.volume } }, [speed, src, edit.ov, prefs.volume, vidEl])
  useEffect(() => { if (active) reelRate.set = setRate; else setRate(null) }, [active])
  const useAudio = () => {
    if (!post.music_title) return
    const s: StudioSong = { track_id: post.music_track_id ?? undefined, title: post.music_title, artist: post.music_artist ?? '', preview_path: preview, artwork_path: post.track?.artwork_path ?? null, start_ms: edit.ms ?? 0 }
    if (!post.music_track_id) return toast('This song was added from the creator’s device, so it can’t be reused.')
    nav('/app/reels/new', { state: { song: s } })
  }

  useEffect(() => {
    const el = v.current; if (!el) return
    if (active && !paused) {
      void el.play().catch((e: unknown) => {
        // Sound refused before the first tap (browsers only): play muted and let the first touch turn it on.
        if ((e as { name?: string })?.name === 'NotAllowedError' && !el.muted) { el.muted = true; onBlocked(); void el.play().catch(() => {}) }
      })
    } else el.pause()
  }, [active, paused, src, failed, rec.attempt, vidEl])     // vidEl: the player can mount after the Stream answer
  // Leaving the tab pauses everything (lib/syncAudio); coming back resumes the reel on screen unless it was paused by hand.
  useEffect(() => {
    if (!active) return
    const back = () => { if (!document.hidden && !paused) void v.current?.play().catch(() => {}) }
    document.addEventListener('visibilitychange', back); return () => document.removeEventListener('visibilitychange', back)
  }, [active, paused])
  // Full screen takes the whole Reels screen (not one reel), so swiping to the next reel, comments, the menu and the
  // creator's profile all keep working; only the app's own bars go away.
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement != null && document.fullscreenElement === art.current?.closest('.reels'))
    on(); document.addEventListener('fullscreenchange', on); return () => document.removeEventListener('fullscreenchange', on)
  }, [])
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {})
    else void (art.current?.closest('.reels') as HTMLElement | null)?.requestFullscreen?.().catch(() => toast('Full screen isn’t available here.'))
  }
  const seekBy = (d: number) => { const el = v.current; if (!el || !el.duration) return; const a = trim ? trim[0] / 1000 : 0, b = trim ? trim[1] / 1000 : el.duration; el.currentTime = Math.min(b - 0.05, Math.max(a, el.currentTime + d)); setTime(el.currentTime) }
  // Keyboard, for the reel on screen: Space or K play/pause, M sound, F full screen, ← / → five seconds back / forward.
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      if (document.querySelector('[aria-modal="true"]')) return
      const k = e.key.toLowerCase()
      if ((k === ' ' && t?.tagName !== 'BUTTON') || k === 'k') { e.preventDefault(); setPaused(p => !p) }
      else if (k === 'm') { setMuted(!muted); song.unblock() }
      else if (k === 'f') toggleFull()
      else if (k === 'c') onComments()
      else if (k === 'arrowright') { e.preventDefault(); seekBy(5) }
      else if (k === 'arrowleft') { e.preventDefault(); seekBy(-5) }
    }
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey)
  }) // re-bound each render so it always sees the current state
  const retry = () => { setBuffering(false); rec.retry() }
  // Start-up time (becoming the active reel → first frame playing) and stalls while it is on screen, measured per view.
  const startedAt = useRef<number | null>(null)
  const stallAt = useRef<number | null>(null)
  useEffect(() => { startedAt.current = active ? performance.now() : null }, [active])
  const onPlaying = () => {
    if (active) onStarted()
    if (startedAt.current != null) { record('reel_startup_ms', performance.now() - startedAt.current); startedAt.current = null }
    if (stallAt.current != null) { record('reel_stall_ms', performance.now() - stallAt.current); stallAt.current = null }
  }
  const onWaiting = () => { setBuffering(true); if (active && startedAt.current == null) noteStall(); if (active && startedAt.current == null && stallAt.current == null) { stallAt.current = performance.now(); record('reel_stall', 1) } }
  useEffect(() => { if (!active) setPaused(false) }, [active])

  const setLike = async (want: boolean) => {
    if (want === liked) return
    if (want && post.author !== uid) learn('creator', post.author, 1)          // a like teaches the feed (migration 75)
    const prev = post
    playSound(want ? 'like' : 'unlike')
    onChange({ ...post, mine_reaction: want ? [{ user_id: uid! }] : [], reactions: [{ count: Math.max(0, likes + (want ? 1 : -1)) }] })
    const { error } = want ? await supabase.from('reactions').insert({ post_id: post.id, user_id: uid }) : await supabase.from('reactions').delete().eq('post_id', post.id).eq('user_id', uid!)
    if (error && error.code !== '23505') { onChange(prev); toast(errMsg(error)) }
  }
  const toggleSave = async () => {
    const prev = post
    onChange({ ...post, mine_save: saved ? [] : [{ user_id: uid! }] })
    const { error } = saved ? await supabase.from('saves').delete().eq('post_id', post.id).eq('user_id', uid!) : await supabase.from('saves').insert({ post_id: post.id, user_id: uid })
    if (error && error.code !== '23505') { onChange(prev); toast(errMsg(error)) } else toast(saved ? 'Removed from saved' : 'Saved')
  }
  const share = async () => { const r = await sharePost(post.id, post.body.slice(0, 120) || 'A reel on VYBE', { kind: 'reel' }); playSound('share'); if (r === 'copied') toast('Link copied') }
  // On the video: a tap pauses or plays, a double tap likes, press and hold opens the comments, and a sideways swipe opens
  // the creator's profile. Up and down stay the browser's own scrolling (touch-action: pan-y), so swiping between reels is
  // never taken over. The buttons are outside this area, so none of this fires on them. Every gesture has a button too.
  const [, setParams] = useSearchParams()
  const openProfile = () => {
    // Back from the profile returns to this reel, at the same moment.
    setParams(x => { const n = new URLSearchParams(x); n.set('start', post.id); n.set('t', String(Math.floor(v.current?.currentTime ?? 0))); return n }, { replace: true })
    ui('reels', 'swipe_profile')
    nav(`/app/u/${author.username}`)
  }
  const press = (e: React.PointerEvent) => {
    if (e.button > 0) return
    held.current = false; swallow.current = false
    gesture.current = { x: e.clientX, y: e.clientY, moved: false }
    holdT.current = window.setTimeout(() => { if (gesture.current && !gesture.current.moved) { held.current = true; swallow.current = true; navigator.vibrate?.(12); ui('reels', 'hold_comments'); onComments() } }, 520)
  }
  const move = (e: React.PointerEvent) => {
    const g = gesture.current
    if (g && !g.moved && (Math.abs(e.clientX - g.x) > 10 || Math.abs(e.clientY - g.y) > 10)) { g.moved = true; if (holdT.current) window.clearTimeout(holdT.current) }
  }
  const release = (e: React.PointerEvent) => {
    if (holdT.current) window.clearTimeout(holdT.current); holdT.current = null
    const g = gesture.current; gesture.current = null
    if (!g || !g.moved) return
    swallow.current = true
    const dx = e.clientX - g.x, dy = e.clientY - g.y
    const edge = g.x < 24 || g.x > window.innerWidth - 24                // the system's own back gesture lives at the edges
    if (!edge && Math.abs(dx) > 70 && Math.abs(dx) > 1.6 * Math.abs(dy)) openProfile()
  }
  const cancel = () => { if (holdT.current) window.clearTimeout(holdT.current); holdT.current = null; gesture.current = null }
  const tap = () => {
    if (swallow.current) { swallow.current = false; held.current = false; return }
    const now = Date.now()
    if (now - lastTap.current < 300) { lastTap.current = 0; setBurst(b => b + 1); ui('reels', 'double_tap_like'); void setLike(true); return }
    lastTap.current = now
    setTimeout(() => { if (lastTap.current === now) setPaused(p => !p) }, 300)
  }

  return (
    <article ref={art} className="reel" aria-label={`Reel by ${author.display_name || author.username}`}>
      <div className="reel-stage" onClick={tap} onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={cancel} onContextMenu={e => e.preventDefault()}>
        {src && !failed && !stream.pending ? <video key={`${rec.attempt}:${hls ? `hls${fix.light ? '-light' : ''}` : own.url ? 'own' : pick?.path}`} ref={setVideo} className={`reel-video${fit === 'contain' ? ' whole' : ''}`} src={hls ? (hlsMode() === 'native' ? hls : undefined) : rec.src ?? src} poster={poster ?? undefined} muted={muted || hasSong && edit.ov === 0} data-keep-muted={hasSong && edit.ov === 0 ? '1' : undefined} loop={!prefs.autoNext} onEnded={finish} playsInline preload={active ? 'auto' : 'metadata'}
          onPlaying={() => { setBuffering(false); rec.onPlaying(); onPlaying() }} onWaiting={onWaiting} onPause={() => setBuffering(false)} onCanPlay={() => setBuffering(false)}
          onError={() => { setBuffering(false); if (hls) stream.fail(); else if (pick?.small && media?.display_path) { switchFrom.current = time; markCopyBroken(media.display_path) } else rec.onError() }}
          style={edit.filter ? { filter: filterCss(edit.filter) } : undefined}
          onLoadedMetadata={e => {
            const el = e.currentTarget; setDur(el.duration || 0); setHeight(Math.min(el.videoWidth, el.videoHeight)); el.playbackRate = speed
            setDims([el.videoWidth, el.videoHeight])
            if (switchFrom.current > 0) { el.currentTime = Math.min(switchFrom.current, (el.duration || switchFrom.current) - 0.1); switchFrom.current = 0 }
            else if (rec.resumeAt > 0 && rec.resumeAt < (el.duration || Infinity) - 0.5) el.currentTime = rec.resumeAt       // reloaded after an error (not at its very end)
            else if (startAt > 0 && !resumed.current) { resumed.current = true; el.currentTime = Math.min(startAt, (el.duration || startAt) - 0.1) }
            else if (trim) el.currentTime = trim[0] / 1000
          }}
          onTimeUpdate={e => {
            const el = e.currentTarget
            rec.mark(el.currentTime)
            if (seen.current && el.duration && el.currentTime / el.duration > 0.9) seen.current.done = true
            // Watched at least half: kept on this phone for offline viewing when the connection and settings allow (lib/offlineReels).
            if (active && el.duration && pick?.path) { const path = pick.path; noteWatched(uid, post, el.currentTime / el.duration, () => signedUrl(path), hls && hlsMode() === 'mse' ? () => import('../lib/segmentCache').then(m => m.keepWhole(el)) : undefined) }
            if (active && !el.paused) { const w = watched.current, d = el.currentTime - w.last; if (w.last >= 0 && d > 0 && d < 1.5) w.s += d; w.last = el.currentTime }
            if (trim && el.currentTime * 1000 >= trim[1] && prefs.autoNext) { el.pause(); finish() }
            else if (trim && (el.currentTime * 1000 >= trim[1] || el.currentTime * 1000 < trim[0] - 300)) el.currentTime = trim[0] / 1000
            const a = trim ? trim[0] / 1000 : 0, b = trim ? trim[1] / 1000 : el.duration
            if (b) setPct(((el.currentTime - a) / (b - a)) * 100); setTime(el.currentTime)
          }} aria-label="Reel video" />
          : <div className="reel-video" style={poster ? { backgroundImage: `url(${poster})`, backgroundSize: 'cover', backgroundPosition: 'center', ...(edit.filter ? { filter: filterCss(edit.filter) } : {}) } : undefined} aria-hidden />}
        {stream.processing && <div className="igp-processing" role="status">Processing video…</div>}
        {paused && !failed && <span className="reel-paused" aria-hidden>▶</span>}
        {rec.slow && active && !failed && <div className="reel-slow" role="status" onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}><span>Taking longer than usual…</span><button className="btn" onClick={retry}><RotateCcw size={16} aria-hidden /> Retry</button></div>}
        {buffering && active && !paused && !failed && <span className="reel-buffer" role="status" aria-label="Loading video" />}
        {failed && <div className="reel-failed" role="alert" onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}><span>{problemText(rec.problem)}</span><button className="btn" onClick={retry}><RotateCcw size={16} aria-hidden /> Retry</button></div>}
        {burst > 0 && <span key={burst} className="reel-burst" aria-hidden><Emoji k="heart" /></span>}
      </div>
      <div className="reel-shade" aria-hidden />
      <div className="reel-info">
        <Link to={`/app/u/${author.username}`} className="reel-author"><Avatar size="sm" path={author.avatar_path} uid={post.author} name={author.display_name || author.username} /><b className="reel-name"><NameTick name={author.display_name || author.username} profile={author} size={14} /></b></Link>
        {post.body && <p className="reel-caption clamp-3">{post.body}</p>}
        {post.music_title && <button className="reel-music" onClick={useAudio}><Music2 size={14} aria-hidden /> <span className="reel-marquee"><span>{post.music_title}{post.music_artist ? ` · ${post.music_artist}` : ''}</span></span></button>}
        {song.blocked && !muted && <button className="reel-tapsound" onClick={song.unblock}><Volume2 size={14} aria-hidden /> Tap for sound</button>}
      </div>
      <div className="reel-actions">
        <button aria-label={`Like ${count(likes)}`} aria-pressed={liked} className={liked ? 'on' : ''} onClick={() => void setLike(!liked)}><Heart size={30} className={liked ? 'heart-pop' : ''} fill={liked ? 'currentColor' : 'none'} key={liked ? 'on' : 'off'} /><span>{count(likes)}</span></button>
        <button aria-label={`Comments ${count(comments)}`} onClick={onComments}><MessageCircle size={30} /><span>{count(comments)}</span></button>
        <button aria-label="Share" onClick={() => void share()}><Send size={28} /><span>Share</span></button>
        <button aria-label="Save" aria-pressed={saved} className={saved ? 'on' : ''} onClick={() => void toggleSave()}><Bookmark size={28} fill={saved ? 'currentColor' : 'none'} /><span>{saved ? 'Saved' : 'Save'}</span></button>
        <button aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={toggleFull}>{full ? <Minimize2 size={24} /> : <Maximize2 size={24} />}</button>
        <button aria-label="More options" onClick={onMore}><MoreHorizontal size={26} /></button>
        {post.music_title && <button className="reel-disc" aria-label={`Use this audio: ${post.music_title}`} onClick={useAudio} style={post.track?.artwork_path ? { backgroundImage: `url(${brandUrl(post.track.artwork_path)})` } : undefined}>{!post.track?.artwork_path && <Music2 size={16} />}</button>}
      </div>
      <div className={`reel-scrub${paused ? ' show' : ''}`}>
        {paused && dur > 0 && <span className="reel-scrub-time">{fmtMs(time * 1000 - (trim ? trim[0] : 0))} / {fmtMs((trim ? trim[1] : dur * 1000) - (trim ? trim[0] : 0))}{height > 0 && <span className="reel-quality"> · {height}p{pick?.hasCopy ? (pick.small ? ' data saver' : ' original') : ''}</span>}</span>}
        <input type="range" min={trim ? trim[0] / 1000 : 0} max={trim ? trim[1] / 1000 : dur || 1} step={0.05} value={time} aria-label="Seek" disabled={!dur}
          onChange={e => { const el = v.current; if (el) { el.currentTime = Number(e.target.value); setTime(el.currentTime) } }} style={{ ['--p' as string]: `${Math.max(0, Math.min(100, pct))}%` }} />
      </div>
    </article>
  )
}

/**
 * Viewer settings for Reels on this device: sound (on unless turned off), volume (where the browser honours it; iOS does
 * not, so the slider is hidden there) and what happens when a reel ends (loop, or move on to the next one).
 */
const PREFS_KEY = 'vybe:reels-prefs'
let reelPrefs: { volume: number; autoNext: boolean; sound: boolean } = (() => {
  try { const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}'); return { volume: Math.min(1, Math.max(0, Number(v.volume ?? 1))), autoNext: Boolean(v.autoNext), sound: v.sound !== false } } catch { return { volume: 1, autoNext: false, sound: true } }
})()
const prefSubs = new Set<() => void>()
const setReelPrefs = (p: Partial<typeof reelPrefs>) => { reelPrefs = { ...reelPrefs, ...p }; try { localStorage.setItem(PREFS_KEY, JSON.stringify(reelPrefs)) } catch { /* this visit only */ } prefSubs.forEach(f => f()) }
const useReelPrefs = () => useSyncExternalStore(f => { prefSubs.add(f); return () => { prefSubs.delete(f) } }, () => reelPrefs)
const volumeWorks = (() => { try { const a = document.createElement('audio'); a.volume = 0.5; return a.volume === 0.5 } catch { return false } })()

/** The speed chosen in the menu applies to the reel being watched. */
const reelRate: { set: ((r: number | null) => void) | null } = { set: null }
/** The reel on screen, for the menu and the first-tap sound switch. */
const reelNow: { height: number; small: boolean; el: HTMLVideoElement | null; unblock?: () => void; time: number; toggleFull?: () => void } = { height: 0, small: false, el: null, time: 0 }

type Removed = 'post' | 'author'
const VIS_LABEL: Record<string, string> = { public: 'Everyone', friends: 'Friends' }

/**
 * Reel options: one sheet, grouped (Playback, This reel, Sharing, Your feed, Creator tools for the owner, Safety). Every
 * row does something real; options the device or the reel can't support are left out rather than shown disabled.
 */
function ReelMenu({ post, onClose, onRemoved, onChange, onComments }: { post: Post; onClose: () => void; onRemoved: (by?: Removed) => void; onChange: (p: Post) => void; onComments: () => void }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const [view, setView] = useState<'menu' | 'report' | 'edit' | 'delete' | 'block' | 'insights'>('menu')
  const [rate, setRate] = useState<number | null>(null)
  const mine = post.author === uid
  const author = post.profiles
  const who = author.display_name || author.username
  const prefs = useReelPrefs()
  const quality = useVideoQuality(), stalledLow = useStalledLow(), menuPolicy = usePolicy()
  const media = videoOf(post)
  const hasCopy = media ? pickVideoPath(media, quality, pickContext(menuPolicy, stalledLow)).hasCopy : false
  const liked = post.mine_reaction.length > 0, saved = post.mine_save.length > 0
  const likes = post.reactions[0]?.count ?? 0, comments = post.comments[0]?.count ?? 0
  const commentsOff = Boolean((post as { comments_off?: boolean }).comments_off)
  const [busy, setBusy] = useState(false)
  const following = useAsync(async () => {
    if (mine) return false
    const { data } = await supabase.from('follows').select('target_id').eq('follower', uid!).eq('target_type', 'profile').eq('target_id', post.author).maybeSingle()
    return Boolean(data)
  }, [post.author])
  const pip = typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled && reelNow.el && !reelNow.el.disablePictureInPicture
  const fullOk = typeof document !== 'undefined' && document.fullscreenEnabled

  const act = (fn: () => Promise<unknown>) => async () => { setBusy(true); try { await fn() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) } }
  const link = `${PUBLIC_ORIGIN}/app/posts/${post.id}`
  const copy = act(async () => { await navigator.clipboard.writeText(link); toast('Link copied'); onClose() })
  const share = act(async () => { onClose(); const r = await sharePost(post.id, post.body.slice(0, 120) || 'A reel on VYBE', { kind: 'reel' }); if (r === 'copied') toast('Link copied') })
  const like = act(async () => {
    const { error } = liked ? await supabase.from('reactions').delete().eq('post_id', post.id).eq('user_id', uid!) : await supabase.from('reactions').insert({ post_id: post.id, user_id: uid })
    if (error && error.code !== '23505') throw error
    onChange({ ...post, mine_reaction: liked ? [] : [{ user_id: uid! }], reactions: [{ count: Math.max(0, likes + (liked ? -1 : 1)) }] })
  })
  const save = act(async () => {
    const { error } = saved ? await supabase.from('saves').delete().eq('post_id', post.id).eq('user_id', uid!) : await supabase.from('saves').insert({ post_id: post.id, user_id: uid })
    if (error && error.code !== '23505') throw error
    onChange({ ...post, mine_save: saved ? [] : [{ user_id: uid! }] }); toast(saved ? 'Removed from saved' : 'Saved')
  })
  const follow = act(async () => {
    const { error } = following.data ? await supabase.from('follows').delete().eq('follower', uid!).eq('target_type', 'profile').eq('target_id', post.author)
      : await supabase.from('follows').insert({ follower: uid, target_type: 'profile', target_id: post.author })
    if (error && error.code !== '23505') throw error
    toast(following.data ? `Unfollowed ${who}` : `Following ${who}`); following.reload()
  })
  const hide = act(async () => { await hidePost(uid!, post.id); toast('Hidden. You won’t see this reel again.'); onRemoved('post') })
  const less = act(async () => { await notInterested(uid!, post.id); learn('creator', post.author, -2); ui('reels', 'not_interested'); toast(`Got it. You’ll see less like this from ${who}.`); onRemoved('post') })
  const mute = act(async () => { await mutePerson(uid!, post.author); toast(`Muted ${who}. They aren’t told; unmute from their profile menu.`); onRemoved('author') })
  const block = act(async () => {
    const { error } = await supabase.from('blocks').insert({ blocker: uid, blocked: post.author })
    if (error && error.code !== '23505') throw error
    toast(`Blocked ${who}`); onRemoved('author')
  })
  const setVis = (visibility: 'public' | 'friends') => act(async () => {
    const { error } = await supabase.from('posts').update({ visibility }).eq('id', post.id).eq('author', uid!)
    if (error) throw error
    onChange({ ...post, visibility }); toast(`Now visible to: ${VIS_LABEL[visibility]}`)
  })
  const toggleComments = act(async () => {
    const { error } = await supabase.from('posts').update({ comments_off: !commentsOff }).eq('id', post.id).eq('author', uid!)
    if (error) throw error
    onChange({ ...post, comments_off: !commentsOff } as Post); toast(commentsOff ? 'Comments are on' : 'Comments are off')
  })
  const del = act(async () => {
    const { error } = await supabase.from('posts').delete().eq('id', post.id).eq('author', uid!)
    if (error) throw error
    refreshExtras()
    toast('Reel deleted'); onRemoved('post')
  })

  if (view === 'report') return <ReportSheet target={{ type: 'post', id: post.id }} onClose={onClose} />
  if (view === 'edit') return <EditCaption post={post} onClose={() => setView('menu')} onSaved={p => { onChange(p); onClose() }} />
  if (view === 'delete' || view === 'block') return (
    <StudioSheet title={view === 'delete' ? 'Delete this reel?' : `Block ${who}?`} onClose={() => setView('menu')}>
      <p className="t-support" style={{ marginTop: 0 }}>{view === 'delete' ? 'It is removed for everyone, with its likes and comments. This can’t be undone.' : 'They won’t be able to see your posts or message you, and you won’t see theirs. They aren’t told.'}</p>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn danger grow" disabled={busy} onClick={() => void (view === 'delete' ? del() : block())}>{view === 'delete' ? 'Delete reel' : 'Block'}</button>
        <button className="btn ghost" onClick={() => setView('menu')}>Cancel</button>
      </div>
    </StudioSheet>
  )
  if (view === 'insights') return (
    <StudioSheet title="Reel insights" onClose={() => setView('menu')}>
      <dl className="reel-insights">
        <div><dt>Likes</dt><dd>{likes.toLocaleString()}</dd></div>
        <div><dt>Comments</dt><dd>{comments.toLocaleString()}</dd></div>
        <div><dt>Posted</dt><dd>{new Date(post.created_at).toLocaleDateString()}</dd></div>
        <div><dt>Who can see it</dt><dd>{VIS_LABEL[post.visibility] ?? post.visibility}</dd></div>
      </dl>
      <ReelViews post={post.id} />
    </StudioSheet>
  )
  return (
    <StudioSheet title="Reel options" onClose={onClose}>
      <section className="rm-sec" aria-labelledby="rm-play">
        <h3 id="rm-play" className="ss-sub">Playback</h3>
        <div className="re-seg" role="radiogroup" aria-label="Playback speed">
          {[0.5, 1, 1.5, 2].map(x => <button key={x} role="radio" aria-checked={(rate ?? 1) === x} className={(rate ?? 1) === x ? 'on' : ''} onClick={() => { setRate(x); reelRate.set?.(x === 1 ? null : x) }}>{x}×</button>)}
        </div>
        {hasCopy && <div className="re-seg" role="radiogroup" aria-label="Video quality" style={{ marginTop: 8 }}>
          {([['auto', 'Auto'], ['original', 'Original'], ['small', 'Data saver']] as const).map(([q, l]) => <button key={q} role="radio" aria-checked={quality === q} className={quality === q ? 'on' : ''} onClick={() => setVideoQuality(q)}>{l}</button>)}
        </div>}
        <div className="re-seg" role="radiogroup" aria-label="When a reel ends" style={{ marginTop: 8 }}>
          <button role="radio" aria-checked={!prefs.autoNext} className={!prefs.autoNext ? 'on' : ''} onClick={() => setReelPrefs({ autoNext: false })}>Loop</button>
          <button role="radio" aria-checked={prefs.autoNext} className={prefs.autoNext ? 'on' : ''} onClick={() => setReelPrefs({ autoNext: true })}>Play next</button>
        </div>
        <button className="re-toggle" role="switch" aria-checked={prefs.sound} onClick={() => { setReelPrefs({ sound: !prefs.sound }); reelNow.unblock?.() }} style={{ marginTop: 8 }}>
          <span>Sound</span><span className={`re-switch${prefs.sound ? ' on' : ''}`} aria-hidden />
        </button>
        {volumeWorks && prefs.sound && <input aria-label="Volume" type="range" min={0} max={1} step={0.05} value={prefs.volume} onChange={e => setReelPrefs({ volume: Number(e.target.value) })} aria-valuetext={`${Math.round(prefs.volume * 100)}%`} style={{ width: '100%', marginTop: 6 }} />}
        <div className="ss-menu" style={{ marginTop: 8 }}>
          {fullOk && <Row busy={busy} icon={Maximize2} label={document.fullscreenElement ? 'Exit full screen' : 'Full screen'} onClick={() => { reelNow.toggleFull?.(); onClose() }} />}
          {pip && <Row busy={busy} icon={PictureInPicture2} label="Picture in picture" onClick={() => { void reelNow.el?.requestPictureInPicture().catch(() => toast('Picture in picture isn’t available for this video.')); onClose() }} />}
        </div>
      </section>
      <section className="rm-sec" aria-labelledby="rm-this">
        <h3 id="rm-this" className="ss-sub">This reel</h3>
        <div className="ss-menu">
          <Row busy={busy} icon={Heart} label={liked ? 'Unlike' : 'Like'} pressed={liked} onClick={() => void like()} />
          <Row busy={busy} icon={MessageCircle} label={commentsOff ? 'Comments (turned off)' : 'Comments'} onClick={onComments} />
          <Row busy={busy} icon={Bookmark} label={saved ? 'Remove from saved' : 'Save'} pressed={saved} onClick={() => void save()} />
          {post.music_title && <Row busy={busy} icon={Music2} label={`Audio: ${post.music_title}${post.music_artist ? ` · ${post.music_artist}` : ''}`} onClick={() => { onClose(); if (post.music_track_id) nav('/app/reels/new', { state: { song: { track_id: post.music_track_id, title: post.music_title, artist: post.music_artist ?? '', preview_path: post.track?.preview_path ?? null, artwork_path: post.track?.artwork_path ?? null, start_ms: readReelEdit(post.reel_edit).ms ?? 0 } } }); else toast('This song was added from the creator’s device, so it can’t be reused.') }} />}
          <Row busy={busy} icon={UserRound} label={mine ? 'Your profile' : `View ${who}’s profile`} onClick={() => { onClose(); nav(`/app/u/${author.username}`) }} />
          {!mine && following.data !== undefined && <Row busy={busy} icon={following.data ? UserCheck : UserPlus} label={following.data ? `Unfollow ${who}` : `Follow ${who}`} onClick={() => void follow()} />}
        </div>
      </section>
      <section className="rm-sec" aria-labelledby="rm-share">
        <h3 id="rm-share" className="ss-sub">Sharing</h3>
        <div className="ss-menu">
          <Row busy={busy} icon={Send} label="Share" onClick={() => void share()} />
          <Row busy={busy} icon={Link2} label="Copy link" onClick={() => void copy()} />
        </div>
      </section>
      {mine ? (
        <section className="rm-sec" aria-labelledby="rm-tools">
          <h3 id="rm-tools" className="ss-sub">Creator tools</h3>
          <div className="re-seg" role="radiogroup" aria-label="Who can see it">
            {(['public', 'friends'] as const).map(x => <button key={x} role="radio" aria-checked={post.visibility === x} className={post.visibility === x ? 'on' : ''} disabled={busy || Boolean(post.community_id)} onClick={() => void setVis(x)()}>{VIS_LABEL[x]}</button>)}
          </div>
          <div className="ss-menu" style={{ marginTop: 8 }}>
            <Row busy={busy} icon={Pencil} label="Edit caption" onClick={() => setView('edit')} />
            <Row busy={busy} icon={MessageCircleOff} label={commentsOff ? 'Turn comments on' : 'Turn comments off'} onClick={() => void toggleComments()} />
            <Row busy={busy} icon={BarChart3} label="Insights" onClick={() => setView('insights')} />
            <Row busy={busy} icon={Trash2} label="Delete reel" danger onClick={() => setView('delete')} />
          </div>
        </section>
      ) : <>
        <section className="rm-sec" aria-labelledby="rm-feed">
          <h3 id="rm-feed" className="ss-sub">Your feed</h3>
          <div className="ss-menu">
            <Row busy={busy} icon={ThumbsDown} label="Not interested" onClick={() => void less()} />
            <Row busy={busy} icon={EyeOff} label="Hide this reel" onClick={() => void hide()} />
            <Row busy={busy} icon={BellOff} label={`Mute ${who}`} onClick={() => void mute()} />
          </div>
        </section>
        <section className="rm-sec" aria-labelledby="rm-safe">
          <h3 id="rm-safe" className="ss-sub">Safety</h3>
          <div className="ss-menu">
            <Row busy={busy} icon={Flag} label="Report" onClick={() => setView('report')} />
            <Row busy={busy} icon={Ban} label={`Block ${who}`} danger onClick={() => setView('block')} />
          </div>
        </section>
      </>}
    </StudioSheet>
  )
}

function Row({ icon: I, label, onClick, danger, pressed, busy }: { icon: typeof Link2; label: string; onClick: () => void; danger?: boolean; pressed?: boolean; busy: boolean }) {
  return <button className={danger ? 'danger' : undefined} disabled={busy} aria-pressed={pressed} onClick={onClick}><I size={20} aria-hidden /> {label}</button>
}

function EditCaption({ post, onClose, onSaved }: { post: Post; onClose: () => void; onSaved: (p: Post) => void }) {
  const { uid } = useAuth()
  const [body, setBody] = useState(post.body)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const { error } = await supabase.from('posts').update({ body: body.trim() }).eq('id', post.id).eq('author', uid!)
    setBusy(false)
    if (error) return toast(errMsg(error))
    toast('Caption saved'); onSaved({ ...post, body: body.trim() })
  }
  return (
    <StudioSheet title="Edit caption" onClose={onClose}>
      <textarea className="textarea" aria-label="Caption" rows={4} maxLength={2200} value={body} onChange={e => setBody(e.target.value)} />
      <div className="row" style={{ gap: 8, marginTop: 10 }}>
        <button className="btn primary grow" disabled={busy || body.trim() === post.body} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
        <button className="btn ghost" onClick={onClose}>Cancel</button>
      </div>
    </StudioSheet>
  )
}

/** Views from migration 75: a person counts once a day; your own plays never count. Only the creator sees these. */
function ReelViews({ post }: { post: string }) {
  const r = useAsync(() => insights(post), [post])
  if (r.loading) return <p className="t-meta">Loading views…</p>
  if (!r.data) return <p className="t-meta">Views aren’t available yet.</p>
  const d = r.data
  return (
    <>
      <dl className="reel-insights">
        <div><dt>Views</dt><dd>{d.views.toLocaleString()}</dd></div>
        <div><dt>Watched to the end</dt><dd>{d.views ? `${Math.round((d.completes / d.views) * 100)}%` : '–'}</dd></div>
        <div><dt>People, last 7 days</dt><dd>{d.viewers_7d.toLocaleString()}</dd></div>
        <div><dt>Average watch</dt><dd>{d.views ? `${(d.watch_ms / d.views / 1000).toFixed(1)} s` : '–'}</dd></div>
      </dl>
      <p className="t-meta">A view is someone watching for at least a second; each person counts once a day.</p>
    </>
  )
}
