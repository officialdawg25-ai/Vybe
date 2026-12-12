import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { discardUploads, uploadMedia } from '../lib/media'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ChevronLeft, Eye, Globe, Heart, MessageCircle, MoreHorizontal, Music2, Plus, Star, Users, Volume2, VolumeX, X } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { VoiceNote, VoiceRecorder } from '../components/VoiceNote'
import { VideoNoteButton, VideoNotePlayer } from '../components/VideoNote'
import { NameTick } from '../components/VerifiedBadge'
import { MEMORY_BG, REACTIONS, authorMemories, loadRail, markSeen, replyToMemory, setReaction, type Memory, type ReactionKey } from '../lib/social'
import { timeAgo } from '../lib/format'
import { useAsync } from '../lib/hooks'
import { supabase } from '../lib/supabase'
import { playSound } from '../lib/sounds'
import { Avatar, Empty, Sheet, Spinner, errMsg, toast, useSigned } from '../ui'
import type { PublicProfile } from '../lib/types'
import { CLIP_MS, cleanOverlays, filterCss, songUrl, useSongPlayer } from '../lib/studio'
import { OverlayLayer } from '../components/studio/Overlays'
import { Burst, Emoji } from '../components/Emoji'
import { Marquee } from '../components/Marquee'

const STILL_MS = 5500

/**
 * Full-screen memory viewer: progress bars, tap right/left to move, hold to pause, swipe left/right for the next person, swipe down to close.
 * Visitors reply with text or a voice note (sent privately to the owner) and react; owners see views, reactions and replies.
 */
export default function MemoryViewer() {
  const { authorId } = useParams()
  const [params] = useSearchParams()
  const highlights = params.get('h') === '1'
  const nav = useNavigate()
  const loc = useLocation()
  const { uid } = useAuth()
  const mine = authorId === uid
  const list = useAsync(() => authorMemories(authorId!, highlights), [authorId, highlights])
  const author = useAsync(async () => {
    const { data } = await supabase.from('profiles').select('id,username,display_name,avatar_path,verified_until').eq('id', authorId!).maybeSingle()
    return (data ?? null) as PublicProfile | null
  }, [authorId])
  const order = useAsync(async () => { try { return (await loadRail())?.map(r => r.author.id) ?? [] } catch { return [] as string[] } }, [])
  const [i, setI] = useState(0)
  const [paused, setPaused] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState(false)
  const [menu, setMenu] = useState(false)
  const [local, setLocal] = useState<Record<string, ReactionKey | null>>({})
  const [more, setMore] = useState(false)
  const [compose, setCompose] = useState(false)
  const [burst, setBurst] = useState<{ k: ReactionKey; n: number }>({ k: 'heart', n: 0 })
  const items = list.data ?? []
  const cur: Memory | undefined = items[Math.min(i, Math.max(items.length - 1, 0))]
  const down = useRef<{ x: number; y: number; t: number } | null>(null)
  // Where to land when there is no history to return to (a pasted link). Normally closing simply goes back.
  const closeTo = highlights || mine ? `/app/u/${author.data?.username ?? ''}` : '/app'

  const start = params.get('m')
  useEffect(() => { setI(0); setText(''); setMore(false); setCompose(false) }, [authorId])
  useEffect(() => { if (items.length) { const at = start ? items.findIndex(m => m.id === start) : items.findIndex(m => !m.seen); setI(at >= 0 ? at : 0) } }, [list.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (cur && !mine && uid) markSeen(cur.id, uid) }, [cur?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const nextAuthor = useMemo(() => {
    if (mine || highlights) return null
    const idx = (order.data ?? []).indexOf(authorId!)
    return idx >= 0 ? (order.data ?? [])[idx + 1] ?? null : null
  }, [order.data, authorId, mine, highlights])
  const prevAuthor = useMemo(() => {
    if (mine || highlights) return null
    const idx = (order.data ?? []).indexOf(authorId!)
    return idx > 0 ? (order.data ?? [])[idx - 1] : null
  }, [order.data, authorId, mine, highlights])
  // Closing returns to the screen the viewer was opened from (Home rail, a profile, a notification). It never jumps to the
  // author's profile on its own: `location.key` is 'default' only when this was the first entry in the tab.
  const close = useCallback(() => { if (loc.key !== 'default') nav(-1); else nav(closeTo === '/app/u/' ? '/app' : closeTo, { replace: true }) }, [nav, closeTo, loc.key])
  const next = useCallback(() => {
    if (i + 1 < items.length) setI(i + 1)
    else if (nextAuthor) nav(`/app/memories/${nextAuthor}`, { replace: true })
    else close()
  }, [i, items.length, nextAuthor, nav, close])
  const prev = useCallback(() => { if (i > 0) setI(i - 1); else if (prevAuthor) nav(`/app/memories/${prevAuthor}`, { replace: true }) }, [i, prevAuthor, nav])

  // Photos and text advance on a timer (the length of the song clip when there is one); videos advance when they end.
  const holding = paused || detail || menu || more || compose
  const hasSong = Boolean(cur?.music_title && (cur.music_preview_path || cur.music_path))
  const stillMs = hasSong ? CLIP_MS : STILL_MS
  // Remaining-time timer: a hold or release keeps the time already watched, so the bar and the advance never drift apart.
  const left = useRef(stillMs)
  useEffect(() => { left.current = stillMs }, [cur?.id, stillMs])
  useEffect(() => {
    if (!cur || cur.kind === 'video' || holding) return
    const t0 = Date.now(), t = setTimeout(next, Math.max(left.current, 0))
    return () => { clearTimeout(t); left.current -= Date.now() - t0 }
  }, [cur?.id, holding, next, stillMs]) // eslint-disable-line react-hooks/exhaustive-deps
  // The memory's song, from the moment its author chose. One sound switch for the whole viewer.
  const [muted, setMuted] = useState(false)
  const [songSrc, setSongSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true; setSongSrc(null)
    if (cur && hasSong) void songUrl({ preview_path: cur.music_preview_path, music_path: cur.music_path }).then(u => live && setSongSrc(u))
    return () => { live = false }
  }, [cur?.id, hasSong]) // eslint-disable-line react-hooks/exhaustive-deps
  // A video memory plays its song for exactly as long as the video runs (photos and text: the clip length, above).
  const [vidMs, setVidMs] = useState<number | null>(null)
  useEffect(() => setVidMs(null), [cur?.id])
  const song = useSongPlayer(songSrc, { playing: hasSong && !holding, start_ms: cur?.music_start_ms ?? 0, clip_ms: cur?.kind === 'video' && vidMs ? vidMs : CLIP_MS, muted })
  const overlays = useMemo(() => cleanOverlays(cur?.overlays), [cur?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      // An open sheet (the reply composer, options, activity) or the reaction picker takes Escape and the arrows first.
      if (compose || menu || detail) return
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"]')) return
      if (e.key === 'Escape') { if (more) setMore(false); else close() } else if (e.key === 'ArrowRight') next(); else if (e.key === 'ArrowLeft') prev()
    }
    document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k)
  }, [close, next, prev, compose, menu, detail, more])

  const url = useSigned(cur?.media_path)
  // A tall photo or video fills the screen (as people shoot memories); a wide one is shown whole.
  const [fill, setFill] = useState(false)
  useEffect(() => setFill(false), [cur?.id])
  const fit = (w: number, h: number) => setFill(w > 0 && h > 0 && w / h <= 0.8)
  const my = cur ? (cur.id in local ? local[cur.id] : cur.mine_reaction) : null
  const react = async (k: ReactionKey) => {
    if (!cur || !uid) return
    const had = my, nextK = had === k ? null : k
    setLocal(l => ({ ...l, [cur.id]: nextK })); setMore(false)
    if (nextK) setBurst(b => ({ k: nextK, n: b.n + 1 }))
    try { await setReaction(cur.id, uid, nextK, had); if (nextK) playSound('like') } catch (e) { setLocal(l => ({ ...l, [cur.id]: had })); toast(errMsg(e)) }
  }
  const sendText = async () => {
    if (!cur || !uid || !text.trim() || busy) return
    setBusy(true)
    try { await replyToMemory(cur.id, uid, { body: text }); setText(''); setCompose(false); playSound('send'); toast('Reply sent') } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const sendVoice = async (a: { path: string; ms: number }) => { if (!cur || !uid) return; await replyToMemory(cur.id, uid, { audio: a }); setCompose(false); playSound('send'); toast('Voice reply sent') }
  /** A video note: uploaded to the writer's own folder, then sent; if sending fails the upload is removed again. */
  const sendVideo = async (clip: { blob: Blob; mime: string; ms: number }) => {
    if (!cur || !uid) return
    const up = await uploadMedia(uid, new File([clip.blob], `note.${clip.mime === 'video/mp4' ? 'mp4' : 'webm'}`, { type: clip.mime }))
    try { await replyToMemory(cur.id, uid, { video: { path: up.path, ms: Math.max(500, Math.round(clip.ms)) } }) } catch (e) { discardUploads('media', [up.path]); toast(errMsg(e)); throw e }
    setCompose(false); playSound('send'); toast('Video reply sent')
  }
  const del = async () => {
    if (!cur || !confirm('Delete this memory?')) return
    const { error } = await supabase.from('memories').delete().eq('id', cur.id)
    if (error) return toast(errMsg(error))
    if (cur.media_path) discardUploads('media', [cur.media_path])
    setMenu(false); list.reload(); if (items.length === 1) close()
  }
  const toggleHighlight = async () => {
    if (!cur) return
    const title = cur.highlight ? null : (prompt('Name this highlight (optional)', cur.highlight_title ?? '') ?? '').slice(0, 40) || null
    const { error } = await supabase.from('memories').update({ highlight: !cur.highlight, highlight_title: title }).eq('id', cur.id)
    if (error) return toast(errMsg(error))
    toast(cur.highlight ? 'Removed from highlights' : 'Added to your highlights'); setMenu(false); list.reload()
  }

  // Press anywhere to hold. Window-level listeners guarantee the release is seen even if the finger slides off the element,
  // and a press never reaches `next()` unless it was a quick tap on the picture itself.
  const swallow = useRef(false)
  const onDown = (e: React.PointerEvent) => {
    const t = e.target as HTMLElement
    if (t.closest('input, textarea, [data-typing], .sheet-backdrop, .vn-sheet')) return   // typing, recording or a sheet is not a press on the memory
    const onStage = Boolean(t.closest('.mvw-stage')) && !t.closest('a, button')
    down.current = { x: e.clientX, y: e.clientY, t: Date.now() }
    setPaused(true); song.unblock()                                            // inside the gesture: lets the browser start the sound
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const done = (u: PointerEvent, cancelled: boolean) => {
      window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel)
      setPaused(false)
      const d = down.current; down.current = null
      if (!d || cancelled) return
      const dx = u.clientX - d.x, dy = u.clientY - d.y, held = Date.now() - d.t, moved = Math.hypot(dx, dy)
      if (held > 350 || moved > 12) { swallow.current = true; setTimeout(() => { swallow.current = false }, 60) }   // a hold or drag must not also "click"
      if (dy > 90 && Math.abs(dy) > Math.abs(dx)) return close()
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) { if (dx < 0) { nextAuthor ? nav(`/app/memories/${nextAuthor}`, { replace: true }) : next() } else { prevAuthor ? nav(`/app/memories/${prevAuthor}`, { replace: true }) : prev() } return }
      if (!onStage || held > 280 || moved > 12) return                         // only a quick tap on the picture moves on
      if (u.clientX - rect.left < rect.width * 0.3) prev(); else next()
    }
    const up = (u: PointerEvent) => done(u, false), cancel = (u: PointerEvent) => done(u, true)
    window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel)
  }

  if (list.loading && !list.data) return <div className="mvw"><h1 className="sr-only">Memories</h1><div className="mvw-center"><Spinner /></div></div>
  if (list.error || !cur) return (
    <div className="mvw"><h1 className="sr-only">Memories</h1><button className="mvw-x" aria-label="Close" onClick={close}><X size={26} /></button>
      <div className="mvw-center"><Empty title="Nothing to watch">{list.error ?? 'This memory has expired or isn’t available to you.'}</Empty></div></div>
  )
  const a = author.data
  return (
    <div className="mvw" role="dialog" aria-modal="true" aria-label={`Memories from ${a?.display_name || a?.username || 'a member'}`} onPointerDown={onDown} onClickCapture={e => { if (swallow.current) { e.preventDefault(); e.stopPropagation() } }} onContextMenu={e => e.preventDefault()}>
      <h1 className="sr-only">Memories from {a?.display_name || a?.username || 'a member'}</h1>
      <div className="mvw-top">
        <div className="mvw-bars" role="progressbar" aria-valuemin={1} aria-valuemax={items.length} aria-valuenow={i + 1} aria-label={`Memory ${i + 1} of ${items.length}`}>
          {items.map((m, k) => <span key={m.id} className="mvw-bar"><i className={k < i ? 'done' : k === i ? 'run' : ''} style={k === i && m.kind !== 'video' ? { animationDuration: `${m.music_title && (m.music_preview_path || m.music_path) ? CLIP_MS : STILL_MS}ms`, animationPlayState: holding ? 'paused' : 'running' } : undefined} /></span>)}
        </div>
        <div className="mvw-who">
          <button className="mvw-btn mvw-back" aria-label="Close" onClick={close}><ChevronLeft size={26} /></button>
          <span className="grow" />
          {(hasSong || cur.kind === 'video') && <button className="mvw-btn" aria-label={muted ? 'Sound on' : 'Sound off'} aria-pressed={!muted} onClick={() => { setMuted(m => !m); song.unblock() }}>{muted ? <VolumeX size={20} /> : <Volume2 size={20} />}</button>}
          {mine && <button className="mvw-btn" aria-label="More options" onClick={() => setMenu(true)}><MoreHorizontal size={22} /></button>}
        </div>
        {cur.music_title && <p className="mvw-song"><Music2 size={13} aria-hidden /> <Marquee>{`${cur.music_title}${cur.music_artist ? ` · ${cur.music_artist}` : ''}`}</Marquee>{song.blocked && !muted && <button className="mvw-tapsound" onClick={song.unblock}>Tap for sound</button>}</p>}
      </div>

      <div className={`mvw-stage${fill ? ' fill' : ''}`}>
        {cur.kind === 'text' ? <div className="mvw-text" style={{ background: MEMORY_BG[cur.bg] ?? MEMORY_BG.violet }}><p>{cur.text_body}</p></div>
          : !url ? <div className="mvw-center"><Spinner /></div>
          : cur.kind === 'video' ? <video key={cur.id} src={url} autoPlay playsInline controls={false} muted={hasSong || muted} onEnded={next} onLoadedMetadata={e => { fit(e.currentTarget.videoWidth, e.currentTarget.videoHeight); const d = e.currentTarget.duration; if (Number.isFinite(d)) setVidMs(Math.round(d * 1000)) }} style={{ filter: filterCss(cur.filter) }} ref={v => { if (v) { if (holding) v.pause(); else void v.play().catch(() => { v.muted = true; void v.play().catch(() => {}) }) } }} />
          : <img key={cur.id} src={url} alt={cur.text_body || 'Memory'} draggable={false} onLoad={e => fit(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} style={{ filter: filterCss(cur.filter) }} />}
        {overlays.length > 0 && <OverlayLayer items={overlays} />}
        {/* Who posted it, what they said and its real counts, over the bottom of the memory (the same for owner and visitors;
            only the owner can open the activity behind the counts). */}
        <div className="mvw-card">
          {a && <Link to={`/app/u/${a.username}`} className="mvw-card-id">
            <Avatar path={a.avatar_path} uid={a.id} name={a.display_name || a.username} />
            <span className="mvw-card-names"><b><NameTick name={a.display_name || a.username} profile={a} size={14} /></b><span>@{a.username}</span></span>
          </Link>}
          {cur.kind !== 'text' && cur.text_body && <p className="mvw-card-text">{cur.text_body}</p>}
          <div className="mvw-card-meta">
            {mine
              ? <button className="mvw-counts" onClick={() => setDetail(true)} aria-label={`${cur.reactions ?? 0} reactions, ${cur.replies ?? 0} replies, ${cur.views ?? 0} views. See who`}>
                  <span><Emoji k="heart" size="1rem" /> {cur.reactions ?? 0}</span><span><MessageCircle size={15} aria-hidden /> {cur.replies ?? 0}</span><span><Eye size={15} aria-hidden /> {cur.views ?? 0}</span>
                </button>
              : cur.reactions != null && <span className="mvw-counts"><span><Emoji k="heart" size="1rem" /> {cur.reactions}</span>{cur.replies != null && <span><MessageCircle size={15} aria-hidden /> {cur.replies}</span>}</span>}
            <span className="mvw-time">{timeAgo(cur.created_at)} · {cur.visibility === 'public' ? <Globe size={12} aria-label="Public" /> : cur.visibility === 'close_friends' ? <span className="cf-badge xs" role="img" aria-label="Close Friends"><Star size={9} fill="currentColor" /></span> : <Users size={12} aria-label="Friends" />}</span>
          </div>
        </div>
      </div>

      <div className="mvw-bottom">
        {mine ? (
          <div className="mvw-own">
            <Link className="mvw-own-add" to="/app/memories/new"><Plus size={18} aria-hidden /> Add to your memories</Link>
            <button className="mvw-own-act" onClick={() => setDetail(true)}>Activity</button>
          </div>
        ) : (
          <div className="mvw-reply">
            {/* Holding the memory pauses it, so replying has its own button: it opens the composer (words, a voice note or a
                video note), and the memory waits while it is open. */}
            <button className="mvw-compose" aria-haspopup="dialog" onClick={() => setCompose(true)}>
              <MessageCircle size={19} aria-hidden /><span>Reply to {firstName(a)}…</span>
            </button>
            <ReactButton my={my} open={more} setOpen={setMore} onReact={k => void react(k)} burst={burst} />
          </div>
        )}
      </div>

      {menu && mine && (
        <Sheet title="Memory options" onClose={() => setMenu(false)}>
          <div className="stack" style={{ gap: 8 }}>
            <Link className="btn primary" to="/app/memories/new" onClick={() => setMenu(false)}>Add another memory</Link>
            <button className="btn" onClick={toggleHighlight}>{cur.highlight ? 'Remove from highlights' : 'Add to highlights'}</button>
            <button className="btn danger" onClick={del}>Delete memory</button>
            <button className="btn ghost" onClick={() => setMenu(false)}>Close</button>
          </div>
        </Sheet>
      )}
      {detail && mine && <ActivitySheet memory={cur} onClose={() => setDetail(false)} />}
      {compose && !mine && uid && (
        <Sheet title={`Reply to ${firstName(a)}`} onClose={() => setCompose(false)}>
          <p className="t-meta mvw-private">Only {firstName(a)} sees your reply. It arrives with this memory.</p>
          <div className="cmt-box mvw-box" data-typing>
            <textarea className="cmt-input" aria-label="Write a reply" rows={2} autoFocus value={text} maxLength={500} placeholder="Say something nice…"
              onChange={e => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px` }}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendText() } }} />
            <div className="cmt-tools">
              <VoiceRecorder uid={uid} onSend={sendVoice} disabled={busy} />
              <VideoNoteButton onSend={sendVideo} disabled={busy} label="Reply with a video note" />
              <span className="grow" />
              <button className="cmt-send" aria-label="Send reply" disabled={busy || !text.trim()} onClick={() => void sendText()}>{busy ? 'Sending…' : 'Reply'}</button>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  )
}

type ActTab = 'replies' | 'reactions' | 'seen'
function ActivitySheet({ memory, onClose }: { memory: Memory; onClose: () => void }) {
  const [tab, setTab] = useState<ActTab>('replies')
  const data = useAsync(async () => {
    const sel = 'profiles:viewer(id,username,display_name,avatar_path)'
    const [v, r, p] = await Promise.all([
      supabase.from('memory_views').select(`viewer,viewed_at,${sel}`).eq('memory_id', memory.id).order('viewed_at', { ascending: false }).limit(200),
      supabase.from('memory_reactions').select('user_id,emoji,created_at,profiles:user_id(id,username,display_name,avatar_path)').eq('memory_id', memory.id).order('created_at', { ascending: false }).limit(200),
      supabase.from('memory_replies').select('*,profiles:author(id,username,display_name,avatar_path)').eq('memory_id', memory.id).order('created_at', { ascending: false }).limit(100),
    ])
    for (const x of [v, r, p]) if (x.error) throw x.error
    return {
      views: (v.data ?? []) as unknown as { viewer: string; viewed_at: string; profiles: PublicProfile }[],
      reactions: (r.data ?? []) as unknown as { user_id: string; emoji: ReactionKey; created_at: string; profiles: PublicProfile }[],
      replies: (p.data ?? []) as unknown as { id: string; body: string; audio_path: string | null; audio_ms: number | null; video_path?: string | null; video_ms?: number | null; created_at: string; profiles: PublicProfile }[],
    }
  }, [memory.id])
  const d = data.data
  const tabs: { id: ActTab; label: string; n: number }[] = [
    { id: 'replies', label: 'Replies', n: d?.replies.length ?? 0 },
    { id: 'reactions', label: 'Reactions', n: d?.reactions.length ?? 0 },
    { id: 'seen', label: 'Seen by', n: d?.views.length ?? 0 },
  ]
  const who = (p?: PublicProfile) => p?.display_name || p?.username || 'Someone'
  return (
    <Sheet title="Memory activity" onClose={onClose}>
      {data.loading ? <Spinner /> : data.error || !d ? <p className="error" role="alert">{data.error}</p> : (
        <>
          <div className="act-tabs" role="tablist" aria-label="Memory activity">
            {tabs.map(t => (
              <button key={t.id} role="tab" id={`act-${t.id}`} aria-selected={tab === t.id} aria-controls="act-panel" className="act-tab" onClick={() => setTab(t.id)}>
                {t.label}<b>{t.n}</b>
              </button>
            ))}
          </div>
          <div className="act-list" id="act-panel" role="tabpanel" aria-labelledby={`act-${tab}`}>
            {tab === 'replies' && (d.replies.length === 0 ? <p className="act-empty">No replies yet.</p> : d.replies.map(r => (
              <div key={r.id} className="act-row top">
                <Avatar size="sm" path={r.profiles?.avatar_path} name={who(r.profiles)} />
                <div className="grow">
                  <div className="act-name">{who(r.profiles)}<span>{timeAgo(r.created_at)}</span></div>
                  {r.body && <p className="act-bubble">{r.body}</p>}
                  {r.audio_path && r.audio_ms && <VoiceNote path={r.audio_path} ms={r.audio_ms} />}
                  {r.video_path && <VideoNotePlayer path={r.video_path} ms={r.video_ms ?? null} />}
                </div>
              </div>)))}
            {tab === 'reactions' && (d.reactions.length === 0 ? <p className="act-empty">No reactions yet.</p> : d.reactions.map(r => (
              <div key={r.user_id} className="act-row">
                <Avatar size="sm" path={r.profiles?.avatar_path} name={who(r.profiles)} />
                <div className="grow"><div className="act-name">{who(r.profiles)}<span>{timeAgo(r.created_at)}</span></div></div>
                <Emoji k={r.emoji} size="1.6rem" idle />
              </div>)))}
            {tab === 'seen' && (d.views.length === 0 ? <p className="act-empty">No views yet.</p> : d.views.map(v => (
              <div key={v.viewer} className="act-row">
                <Avatar size="sm" path={v.profiles?.avatar_path} name={who(v.profiles)} />
                <div className="grow"><div className="act-name">{who(v.profiles)}<span>{timeAgo(v.viewed_at)}</span></div></div>
              </div>)))}
          </div>
        </>
      )}
    </Sheet>
  )
}

const firstName = (p?: PublicProfile | null) => (p?.display_name || '').trim().split(/\s+/)[0] || (p?.username ? `@${p.username}` : 'them')

/**
 * The heart: a tap loves the memory (or takes your reaction away), and a press and hold opens every reaction to choose from,
 * as on posts in other apps. A right click or the context-menu key opens them too, so a mouse or keyboard can reach them.
 */
function ReactButton({ my, open, setOpen, onReact, burst }: { my: ReactionKey | null; open: boolean; setOpen: (o: boolean) => void; onReact: (k: ReactionKey) => void; burst: { k: ReactionKey; n: number } }) {
  const timer = useRef<number | null>(null)
  const held = useRef(false)
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (open) first.current?.focus() }, [open])
  const clear = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null }
  useEffect(() => clear, [])
  const label = my ? `${REACTIONS.find(r => r.key === my)?.label ?? 'Reacted'}. Tap to take it back, hold for more reactions` : 'Love. Hold for more reactions'
  return (
    <div className="mvw-react">
      {open && <>
        <div className="mvw-react-shade" onPointerDown={e => { e.stopPropagation(); setOpen(false) }} aria-hidden />
        <div className="mvw-picker" role="menu" aria-label="Reactions" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }}>
          {REACTIONS.map((r, k) => <button key={r.key} ref={k === 0 ? first : undefined} role="menuitemradio" aria-checked={my === r.key} aria-label={r.label} className={`mvw-emo${my === r.key ? ' on' : ''}`} onClick={() => onReact(r.key)}><Emoji k={r.key} idle={my === r.key} /></button>)}
        </div>
      </>}
      <button className={`mvw-heart${my ? ' on' : ''}`} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        onPointerDown={() => { held.current = false; clear(); timer.current = window.setTimeout(() => { held.current = true; navigator.vibrate?.(12); setOpen(true) }, 420) }}
        onPointerUp={clear} onPointerLeave={clear} onPointerCancel={clear}
        onContextMenu={e => { e.preventDefault(); clear(); held.current = true; setOpen(true) }}
        onClick={() => { if (held.current) { held.current = false; return } onReact(my ?? 'heart') }}>
        {my && my !== 'heart' ? <Emoji k={my} size="1.7rem" idle /> : <Heart size={28} fill={my ? 'currentColor' : 'none'} aria-hidden />}
      </button>
      <Burst k={burst.k} n={burst.n} />
    </div>
  )
}
