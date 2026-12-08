import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { hlsMode, isStreamPath, primeStream, useHlsAttach, useStreamSource } from '../lib/stream'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Bookmark, Camera, Flag, Heart, Link2, Maximize2, MessageCircle, Minimize2, MoreHorizontal, Music2, RotateCcw, Send, Trash2, Volume2, VolumeX, X } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { cursorOf, fetchPosts, friendIds, sharePost } from '../lib/posts'
import { useChromeless } from '../lib/chrome'
import { playSound } from '../lib/sounds'
import { Avatar, Empty, ErrorState, Spinner, errMsg, toast, useSigned, useSignedState } from '../ui'
import { Comments } from '../components/Comments'
import { Emoji } from '../components/Emoji'
import { NameTick } from '../components/VerifiedBadge'
import type { Post } from '../lib/types'
import { usePolicy } from '../lib/dataMode'
import { record } from '../lib/metrics'
import { fmtMs, filterCss, readReelEdit, songUrl, type StudioSong } from '../lib/studio'
import { useVideoSong } from '../lib/syncAudio'
import { problemText, useVideoRecovery } from '../lib/mediaRecovery'
import { reelFit } from '../lib/reelFit'
import StageLive from './StageLive'
import { markCopyBroken, noteStall, pickContext, pickVideoPath, setVideoQuality, useBrokenVersion, useStalledLow, useVideoQuality } from '../lib/videoQuality'
import { brandUrl } from '../lib/social'
import { ReportSheet } from '../components/Report'
import { StudioSheet } from '../components/studio/Overlays'
import { PUBLIC_ORIGIN } from '../lib/native'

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
  const [more, setMore] = useState(true)
  const [muted, setMuted] = useState(true)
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
  const [{ start, startAt }] = useState(() => ({ start: params.get('start'), startAt: Number(params.get('t')) || 0 }))

  const load = useCallback(async (cursor?: string) => {
    if (loading.current) return
    loading.current = true
    try {
      if (feed === 'friends' && !friends.current) friends.current = await friendIds(uid!)
      if (feed === 'friends' && !friends.current?.length) { setItems([]); setMore(false); setState('ready'); return }
      const scope = feed === 'friends' ? { authors: friends.current!.slice(0, 300) } : {}
      const opened = !cursor && start && feed === 'foryou'
      const [rows, found] = await Promise.all([fetchPosts({ uid: uid!, ...kind, cursor, ...scope }), opened ? fetchPosts({ uid: uid!, ids: [start] }).catch(() => null) : Promise.resolve([])])
      // The opened video belongs to this list only (a reel never opens among feed videos, nor a feed video among reels).
      const first = (found ?? []).filter(p => videoOf(p) && Boolean((p as { is_reel?: boolean }).is_reel) === !videos)
      if (opened && !first.length) toast(found ? 'That video isn’t available any more.' : `Couldn’t open that video. Showing ${videos ? 'videos' : 'reels'} instead.`)
      setItems(x => (cursor ? [...x, ...rows.filter(r => !x.some(y => y.id === r.id))] : [...first, ...rows.filter(r => !first.some(f => f.id === r.id))]))
      setMore(rows.length > 0); setState('ready')
    } catch (e) {
      // A failed next page keeps what is on screen (the reel being watched must not vanish); only a failed first load shows the error.
      if (cursor) { setMore(false); toast(`Couldn’t load more ${videos ? 'videos' : 'reels'}. Pull back to the top to try again.`) } else { setErr(errMsg(e)); setState('error') }
    } finally { loading.current = false }
  }, [uid, feed, start, videos]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { primeStream(items.map(p => videoOf(p)?.path)) }, [items])     // which reels have an adaptive Stream copy
  useEffect(() => { setItems([]); setActive(0); setMore(true); setState('loading'); list.current?.scrollTo({ top: 0 }); void load() }, [load])
  // Fetch the next page while two reels are still left.
  useEffect(() => { if (more && items.length && active >= items.length - 2) void load(cursorOf(items.at(-1)!)) }, [active, items, more, load])
  const onScroll = () => { const el = list.current; if (el) setActive(Math.round(el.scrollTop / el.clientHeight)) }
  // Which reels hold a video element: the current one, plus its neighbours once it is playing (so on a slow link they never
  // compete with it). A reel that already holds one keeps it while it stays next to the current reel, so swiping back and
  // forth does not drop and re-download it.
  const warm = useRef(new Set<string>())
  const near = useMemo(() => {
    const ids = new Set<string>()
    items.forEach((p, i) => {
      const side = policy.prefetchNextVideo && Math.abs(i - active) <= 1
      if (i === active || (side && (playingId === items[active]?.id || warm.current.has(p.id)))) ids.add(p.id)
    })
    warm.current = ids
    return ids
  }, [items, active, playingId, policy.prefetchNextVideo])
  const go = (d: number) => { const el = list.current; if (el) el.scrollTo({ top: (active + d) * el.clientHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }
  const patch = (p: Post) => setItems(x => x.map(y => (y.id === p.id ? p : y)))

  return (
    <div id={`rf-${feed}`} role="tabpanel" aria-labelledby={`rt-${feed}`} className="reels-feed" hidden={!visible}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); go(1) } else if (e.key === 'ArrowUp') { e.preventDefault(); go(-1) } }}>
      {state === 'loading' ? <div className="reels-msg"><Spinner /></div>
        : state === 'error' ? <div className="reels-msg"><ErrorState message={err} onRetry={() => { setState('loading'); void load() }} /></div>
        : !items.length ? <div className="reels-msg">{videos
          ? <Empty title={feed === 'friends' ? 'No videos from friends yet' : 'No videos yet'} action={<button className="btn primary" onClick={() => nav('/app/create')}>Post a video</button>}>Videos posted to the feed show up here.</Empty>
          : <Empty title={feed === 'friends' ? 'No reels from friends yet' : 'No reels yet'} action={<button className="btn primary" onClick={() => nav('/app/reels/new')}>Create the first reel</button>}>Short vertical videos from people and pages show up here.</Empty>}</div>
        : (
          <div ref={list} className="reels-list" onScroll={onScroll} tabIndex={0} aria-label={`${videos ? 'Videos' : 'Reels'}: swipe up for the next one`} role="feed" aria-busy={loading.current}>
            {/* Only the reel on screen holds a video element, plus the ones either side once it is playing (so on a slow link
                they never compete with it for bandwidth; skipped on constrained devices). The rest are posters, so scrolling
                far never piles up players or downloads. */}
            {items.map((p, i) => <Reel key={p.id} post={p} startAt={p.id === start ? startAt : 0} active={visible && i === active} near={visible && near.has(p.id)} onStarted={() => setPlayingId(p.id)} muted={muted} setMuted={setMuted} onChange={patch} onComments={() => setComments(p)} onMore={() => setMenu(p)} onEnded={() => { if (visible && i === active && i < items.length - 1) go(1) }} onRemoved={() => setItems(x => x.filter(y => y.id !== p.id))} />)}
            {!more && <div className="reels-end">You’re all caught up.</div>}
          </div>
        )}
      {menu && <ReelMenu post={menu} onClose={() => setMenu(null)} onRemoved={() => { setItems(x => x.filter(y => y.id !== menu.id)); setMenu(null) }} />}
      {comments && (
        <div className="reels-sheet" role="dialog" aria-modal="true" aria-label="Comments">
          <div className="reels-sheet-head"><b>Comments</b><button className="icon-btn" aria-label="Close comments" onClick={() => setComments(null)}><X size={22} /></button></div>
          <div className="reels-sheet-body"><Comments postId={comments.id} postAuthor={comments.author} off={Boolean((comments as { comments_off?: boolean }).comments_off)} /></div>
        </div>
      )}
    </div>
  )
}

function Reel({ post, startAt, active, near, onStarted, muted, setMuted, onChange, onComments, onMore, onEnded }: { post: Post; startAt: number; active: boolean; near: boolean; onStarted: () => void; muted: boolean; setMuted: (m: boolean) => void; onChange: (p: Post) => void; onComments: () => void; onMore: () => void; onEnded: () => void; onRemoved: () => void }) {
  const prefs = useReelPrefs()
  const { uid } = useAuth()
  const media = videoOf(post)
  // The file to play: the original, or its smaller copy (lib/videoQuality: Auto / Original / Data saver).
  const reelPolicy = usePolicy()
  const quality = useVideoQuality(), stalledLow = useStalledLow(); useBrokenVersion()
  const pick = media ? pickVideoPath(media, quality, pickContext(reelPolicy, stalledLow)) : null
  // Adaptive HLS from Cloudflare Stream when its copy is ready (lib/stream); otherwise the stored file, as before.
  const stream = useStreamSource(media?.path, near)
  const hls = stream.hls
  // A reel uploaded straight to Stream has no stored file: its MP4 is fetched only if it must play without HLS.
  const direct = isStreamPath(media?.path)
  const signed = useSignedState(near && !hls && (!direct || (!stream.pending && !stream.processing)) ? pick?.path ?? null : null)
  const src = hls ?? (signed.forPath === pick?.path ? signed.url : null)   // never the previous file under the new one's name
  const poster = useSigned(media?.poster_path ?? null)
  const v = useRef<HTMLVideoElement | null>(null)
  const [vidEl, setVidEl] = useState<HTMLVideoElement | null>(null)
  useHlsAttach(vidEl, hls, Boolean(pick?.small), stream.fail)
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
  const resumed = useRef(false)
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
  // Switching quality continues from the same moment (the element reloads with the other file; one song session).
  const switchFrom = useRef(0), shownFile = useRef(pick?.path)
  if (shownFile.current !== pick?.path) { switchFrom.current = v.current?.currentTime ?? 0; shownFile.current = pick?.path }
  useEffect(() => { if (active) Object.assign(reelNow, { height, small: Boolean(pick?.small) }) })
  const failed = rec.problem !== null
  const [rate, setRate] = useState<number | null>(null)               // viewer's own speed (menu) or 2× while held
  const [fast, setFast] = useState(false)
  const holdT = useRef<number | null>(null)
  const held = useRef(false)
  const [time, setTime] = useState(0), [dur, setDur] = useState(0)
  const speed = fast ? 2 : rate ?? edit.speed ?? 1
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
    if (active && !paused) void el.play().catch(() => {}); else el.pause()
  }, [active, paused, src, failed, rec.attempt, vidEl])     // vidEl: the player can mount after the Stream answer
  // Leaving the tab pauses everything (lib/syncAudio); coming back resumes the reel on screen unless it was paused by hand.
  useEffect(() => {
    if (!active) return
    const back = () => { if (!document.hidden && !paused) void v.current?.play().catch(() => {}) }
    document.addEventListener('visibilitychange', back); return () => document.removeEventListener('visibilitychange', back)
  }, [active, paused])
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === art.current && art.current != null)
    document.addEventListener('fullscreenchange', on); return () => document.removeEventListener('fullscreenchange', on)
  }, [])
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {})
    else void art.current?.requestFullscreen?.().catch(() => toast('Full screen isn’t available here.'))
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
  const share = async () => { const r = await sharePost(post.id, post.body.slice(0, 80) || 'A reel on VYBE'); if (r !== 'cancelled') playSound('share'); if (r === 'copied') toast('Link copied') }
  // Tap pauses or plays; a double tap likes; press and hold plays at 2×.
  const press = () => { held.current = false; holdT.current = window.setTimeout(() => { held.current = true; setFast(true) }, 380) }
  const release = () => { if (holdT.current) window.clearTimeout(holdT.current); holdT.current = null; if (held.current) setFast(false) }
  const tap = () => {
    if (held.current) { held.current = false; return }
    const now = Date.now()
    if (now - lastTap.current < 300) { lastTap.current = 0; setBurst(b => b + 1); void setLike(true); return }
    lastTap.current = now
    setTimeout(() => { if (lastTap.current === now) setPaused(p => !p) }, 300)
  }

  return (
    <article ref={art} className="reel" aria-label={`Reel by ${author.display_name || author.username}`}>
      <div className="reel-stage" onClick={tap} onPointerDown={press} onPointerUp={release} onPointerCancel={release} onPointerLeave={release} onContextMenu={e => e.preventDefault()}>
        {src && !failed && !stream.pending ? <video key={`${rec.attempt}:${hls ? 'hls' : pick?.path}`} ref={setVideo} className={`reel-video${fit === 'contain' ? ' whole' : ''}`} src={hls ? (hlsMode() === 'native' ? hls : undefined) : rec.src ?? src} poster={poster ?? undefined} muted={muted || hasSong && edit.ov === 0} loop={!prefs.autoNext} onEnded={() => { if (active) onEnded() }} playsInline preload={active ? 'auto' : 'metadata'}
          onPlaying={() => { setBuffering(false); rec.onPlaying(); onPlaying() }} onWaiting={onWaiting} onPause={() => setBuffering(false)} onCanPlay={() => setBuffering(false)}
          onError={() => { setBuffering(false); if (hls) stream.fail(); else if (pick?.small && media?.display_path) { switchFrom.current = time; markCopyBroken(media.display_path) } else rec.onError() }}
          style={edit.filter ? { filter: filterCss(edit.filter) } : undefined}
          onLoadedMetadata={e => {
            const el = e.currentTarget; setDur(el.duration || 0); setHeight(Math.min(el.videoWidth, el.videoHeight)); el.playbackRate = speed
            setDims([el.videoWidth, el.videoHeight])
            if (switchFrom.current > 0) { el.currentTime = Math.min(switchFrom.current, (el.duration || switchFrom.current) - 0.1); switchFrom.current = 0 }
            else if (rec.resumeAt > 0) el.currentTime = Math.min(rec.resumeAt, (el.duration || rec.resumeAt) - 0.1)       // reloaded after an error
            else if (startAt > 0 && !resumed.current) { resumed.current = true; el.currentTime = Math.min(startAt, (el.duration || startAt) - 0.1) }
            else if (trim) el.currentTime = trim[0] / 1000
          }}
          onTimeUpdate={e => {
            const el = e.currentTarget
            rec.mark(el.currentTime)
            if (trim && el.currentTime * 1000 >= trim[1] && prefs.autoNext) { el.pause(); if (active) onEnded() }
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
        {fast && <span className="reel-fast" aria-hidden>2× ▸▸</span>}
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
        <button aria-label={muted ? 'Turn sound on' : 'Turn sound off'} aria-pressed={!muted} onClick={() => { setMuted(!muted); song.unblock() }}>{muted ? <VolumeX size={26} /> : <Volume2 size={26} />}</button>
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
 * Viewer settings for Reels on this device: volume (where the browser honours it; iOS does not, so the slider is hidden
 * there) and whether a finished reel moves on to the next one (off by default: reels loop, as before).
 */
const PREFS_KEY = 'vybe:reels-prefs'
let reelPrefs: { volume: number; autoNext: boolean } = (() => {
  try { const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}'); return { volume: Math.min(1, Math.max(0, Number(v.volume ?? 1))), autoNext: Boolean(v.autoNext) } } catch { return { volume: 1, autoNext: false } }
})()
const prefSubs = new Set<() => void>()
const setReelPrefs = (p: Partial<typeof reelPrefs>) => { reelPrefs = { ...reelPrefs, ...p }; try { localStorage.setItem(PREFS_KEY, JSON.stringify(reelPrefs)) } catch { /* this visit only */ } prefSubs.forEach(f => f()) }
const useReelPrefs = () => useSyncExternalStore(f => { prefSubs.add(f); return () => { prefSubs.delete(f) } }, () => reelPrefs)
const volumeWorks = (() => { try { const a = document.createElement('audio'); a.volume = 0.5; return a.volume === 0.5 } catch { return false } })()

/** The speed chosen in the menu applies to the reel being watched. */
const reelRate: { set: ((r: number | null) => void) | null } = { set: null }
/** What the reel on screen is playing, for the menu. */
const reelNow = { height: 0, small: false }

function ReelMenu({ post, onClose, onRemoved }: { post: Post; onClose: () => void; onRemoved: () => void }) {
  const { uid } = useAuth()
  const [report, setReport] = useState(false)
  const [rate, setRate] = useState<number | null>(null)
  const mine = post.author === uid
  const prefs = useReelPrefs()
  const quality = useVideoQuality(), stalledLow = useStalledLow(), menuPolicy = usePolicy()
  const media = videoOf(post)
  const hasCopy = media ? pickVideoPath(media, quality, pickContext(menuPolicy, stalledLow)).hasCopy : false
  const copy = async () => { try { await navigator.clipboard.writeText(`${PUBLIC_ORIGIN}/app/posts/${post.id}`); toast('Link copied') } catch { toast('Could not copy the link') } onClose() }
  const del = async () => {
    if (!confirm('Delete this reel?')) return
    const { error } = await supabase.from('posts').delete().eq('id', post.id)
    if (error) return toast(errMsg(error))
    toast('Reel deleted'); onRemoved()
  }
  if (report) return <ReportSheet target={{ type: 'post', id: post.id }} onClose={onClose} />
  return (
    <StudioSheet title="Reel options" onClose={onClose}>
      <h3 className="ss-sub">Playback speed</h3>
      <div className="re-seg" role="radiogroup" aria-label="Playback speed">
        {[0.5, 1, 1.5, 2].map(s => <button key={s} role="radio" aria-checked={(rate ?? 1) === s} className={(rate ?? 1) === s ? 'on' : ''} onClick={() => { setRate(s); reelRate.set?.(s === 1 ? null : s) }}>{s}×</button>)}
      </div>
      {/* Only real files: a video without a smaller copy has no quality choice. */}
      {hasCopy && <>
        <h3 className="ss-sub" style={{ marginTop: 14 }}>Quality</h3>
        <div className="re-seg" role="radiogroup" aria-label="Video quality">
          {([['auto', 'Auto'], ['original', 'Original'], ['small', 'Data saver']] as const).map(([q, l]) => <button key={q} role="radio" aria-checked={quality === q} className={quality === q ? 'on' : ''} onClick={() => setVideoQuality(q)}>{l}</button>)}
        </div>
        <p className="t-meta" style={{ margin: '6px 0 0' }}>{reelNow.height ? `Playing ${reelNow.height}p (${reelNow.small ? 'data saver copy, up to 480p' : 'original upload'}). ` : ''}Auto uses the smaller copy on Data saver, older phones or a slow connection.</p>
      </>}
      {volumeWorks && <>
        <h3 className="ss-sub" style={{ marginTop: 14 }}><label htmlFor="reel-volume">Volume</label></h3>
        <input id="reel-volume" type="range" min={0} max={1} step={0.05} value={prefs.volume} onChange={e => setReelPrefs({ volume: Number(e.target.value) })} aria-valuetext={`${Math.round(prefs.volume * 100)}%`} style={{ width: '100%' }} />
      </>}
      <button className="re-toggle" role="switch" aria-checked={prefs.autoNext} onClick={() => setReelPrefs({ autoNext: !prefs.autoNext })} style={{ marginTop: 14 }}>
        <span>Play the next reel automatically</span><span className={`re-switch${prefs.autoNext ? ' on' : ''}`} aria-hidden />
      </button>
      <div className="ss-menu" style={{ marginTop: 14 }}>
        <button onClick={() => void copy()}><Link2 size={20} aria-hidden /> Copy link</button>
        {!mine && <button onClick={() => setReport(true)}><Flag size={20} aria-hidden /> Report</button>}
        {mine && <button className="danger" onClick={() => void del()}><Trash2 size={20} aria-hidden /> Delete reel</button>}
      </div>
    </StudioSheet>
  )
}
