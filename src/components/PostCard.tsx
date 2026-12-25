import type { CommentAudience } from './Comments'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as RMouseEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Archive, Bookmark, CalendarDays, Compass, ExternalLink, EyeOff, Flag, GitBranch, Heart, Link2, ListOrdered, Maximize2, Megaphone, Globe, HelpCircle, Pencil, ThumbsDown, ThumbsUp, Trash2, MapPin, MessageCircle, MoreHorizontal, Music2, Send, UserPlus, Users, UsersRound, VolumeX, type LucideIcon } from 'lucide-react'
import type { Post } from '../lib/types'
import { isMissingSchema } from '../lib/tickets'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { Avatar, Sheet, errMsg, toast } from '../ui'
import { formatEventTime } from '../lib/format'
import { sharePost } from '../lib/posts'
import { compactNumber, moodOf, moodText } from '../lib/social'
import { useFollowing } from '../lib/followStore'
import { playSound } from '../lib/sounds'
import { PostMedia } from './PostMedia'
import { Marquee } from './Marquee'
import { SPONSORED_LABEL, hideAd, trackAd, whyAd, type AdInfo, type Why } from '../lib/sponsor'
import { ReportSheet } from './Report'
import { hidePost, mutePerson, notInterested } from '../lib/feedPrefs'
import { learn, onScreen, ui, view } from '../lib/engagement'
import { markSeen } from '../lib/feedShuffle'
import { ModStateNote } from './ModStateNote'
import { VerifiedBadge } from './VerifiedBadge'
import { useLiveProfiles } from '../lib/liveProfiles'
import { setFeedClock, useFeedSong } from '../lib/feedSound'
import { brandUrl } from '../lib/social'
import { signedUrl, discardUploads } from '../lib/media'
import { loadExtras, postWhy, reactionOf, refreshExtras, setExtras, useExtras, whyText, type ReactionKind, type WhyReason } from '../lib/postExtras'
import { reactionContext } from '../lib/reactionContext'
import { classify } from '../lib/conversation'
import { PUBLIC_ORIGIN } from '../lib/native'
import { dockUse, noteUse, orderDock, postFacts, type DockId } from '../lib/postOptions'
import { ActionLinks, CollabInvite, CollabSheet, FriendsLine, GoalBar, IdeasBox, PollBox, PostLinks, ReactionSheet, ReactionSummary, StoryRow } from './PostExtras'

const VIS = {
  public: { icon: Globe, label: 'Public' },
  friends: { icon: Users, label: 'Friends' },
  community: { icon: UsersRound, label: 'Community' },
}
const dayLabel = (iso: string) => {
  const d = new Date(iso), now = new Date()
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) }).format(d)
}

/**
 * Instagram-style post card: header (avatar, name, tick, a small "Follow" after the name, song or place underneath, sound,
 * menu), edge-to-edge media at its original size, an actions row with counts, then the caption below the media. The name
 * always keeps its room: it shortens with "…" only when it truly does not fit, and nothing is drawn over it.
 * A post's song plays by itself while the post is on screen, once the feed's sound is on (lib/feedSound).
 */
/** The Conversation Space loads only when a member opens a conversation (it carries the whole comments UI). */
const ConversationSpace = lazy(() => import('./ConversationSpace'))

/** `onComments`: what opening the comments does here (the post page scrolls to them); by default the Conversation Space opens. */
export function PostCard({ post, onChange, onDeleted, ad, onHidden, onMuted, onComments }: { post: Post; onChange: (p: Post) => void; onDeleted: (id: string) => void; ad?: AdInfo; onHidden?: () => void; onMuted?: (author: string) => void; onComments?: () => void }) {
  const [talk, setTalk] = useState(false)
  // A plain click opens the conversation in place; a modified click (new tab) still follows the link to the post page.
  const openTalk = (e: RMouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); if (onComments) onComments(); else setTalk(true) }
  const { uid } = useAuth()
  const live = useLiveProfiles()
  const author = live(post.profiles)
  const following = useFollowing(uid)
  const [menu, setMenu] = useState(false)
  const [report, setReport] = useState(false)
  // Hide / Not interested / Mute (lib/feedPrefs): saved on the server first, then the post leaves the feed.
  const feedAct = async (save: () => Promise<void>, done: string, after: () => void) => {
    setMenu(false)
    try { await save(); toast(done); after() } catch (e) { toast(errMsg(e)) }
  }
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(post.body)
  const [more, setMore] = useState(false)
  const [why, setWhy] = useState<Why | null | 'loading'>(null)
  const [whyPost, setWhyPost] = useState<WhyReason[] | 'loading' | 'error' | null>(null)
  const [picker, setPicker] = useState(false)
  const [collabOpen, setCollabOpen] = useState(false)
  // Polls, ripples, updates, time capsule and the Reaction Spectrum (migration 78), loaded for all cards on screen at once.
  const x = useExtras(post.id)
  // The song, from the moment its author chose (update 32; older posts start at the beginning).
  const songSrc = post.music_track_id && post.track?.preview_path ? post.track.preview_path : null
  const song = useMemo(() => (songSrc || post.music_path
    ? { src: async () => (songSrc ? brandUrl(songSrc) : signedUrl(post.music_path!)), start: (post.music_start_ms ?? 0) / 1000, clip: 30,
        title: post.music_title, artist: post.music_artist, artwork: post.track?.artwork_path ? brandUrl(post.track.artwork_path) : null }
    : null), [songSrc, post.music_path, post.music_start_ms, post.music_title, post.music_artist, post.track?.artwork_path])
  const sound = useFeedSong(post.id, song)
  // A view (migration 75): most of the post on screen for at least a second. Measured on this device only; one number per
  // post per visit goes to the server, which counts a person once a day and never the author.
  useEffect(() => {
    const node = sound.ref.current
    if (!node || ad || post.author === uid || typeof IntersectionObserver !== 'function') return
    let since = 0, total = 0
    const stop = () => { if (since) { total += performance.now() - since; since = 0 } }
    // "Most of it on screen": 60 % of the post, or, for a post taller than the screen (a quiz, a tall photo), most of the screen.
    const most = (e: IntersectionObserverEntry) => e.intersectionRatio >= 0.6 || (e.rootBounds != null && e.intersectionRect.height >= 0.6 * e.rootBounds.height)
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting && most(e)) since ||= performance.now(); else stop() }, { threshold: [0, 0.2, 0.4, 0.6, 0.8, 1] })
    io.observe(node)
    const off = onScreen(() => view(post.id, total + (since ? performance.now() - since : 0)))
    // Read for a second or more: the shuffled feed treats it as seen on this device (lib/feedShuffle), so new posts lead next time.
    return () => { off(); io.disconnect(); stop(); view(post.id, total); if (total >= 1000) markSeen(uid, post.id) }
  }, [post.id, post.author, uid, ad]) // eslint-disable-line react-hooks/exhaustive-deps
  const navigate = useNavigate()
  // An impression counts only once at least half of a sponsored post has been on screen for a full second (the database also
  // caps it at three a day per member).
  useEffect(() => {
    const node = sound.ref.current
    if (!ad || !node || typeof IntersectionObserver === 'undefined') return
    let t: number | undefined
    const io = new IntersectionObserver(([e]) => {
      window.clearTimeout(t)
      if (e.isIntersecting && e.intersectionRatio >= 0.5) t = window.setTimeout(() => { trackAd(ad.id, 'impression'); io.disconnect() }, 1000)
    }, { threshold: [0, 0.5] })
    io.observe(node)
    return () => { window.clearTimeout(t); io.disconnect() }
  }, [ad?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const onClock = useCallback((v: HTMLVideoElement | null) => setFeedClock(post.id, v), [post.id])
  // A reel opens in Reels at the moment it had reached (only reels follow it there). A post's own videos open in place in the
  // post-video viewer (PostMedia, no onOpenVideo), so the feed never leaves for the Reels experience. Back returns here.
  const isReel = Boolean((post as { is_reel?: boolean }).is_reel)
  const openReel = useCallback((_: number, t: number) => navigate(`/app/reels?start=${post.id}${t > 0.5 ? `&t=${t.toFixed(1)}` : ''}`), [navigate, post.id])
  const liked = post.mine_reaction.length > 0
  const saved = post.mine_save.length > 0
  const mine = post.author === uid
  const Vis = VIS[post.visibility]
  const mood = moodOf(post.feeling)
  const gallery = (post.post_media?.length ? [...post.post_media].sort((a, b) => a.sort - b.sort) : post.media_path && post.media_type ? [{ path: post.media_path, type: post.media_type }] : [])
  const tagged = post.tags ?? []
  const likes = post.reactions[0]?.count ?? 0, comments = post.comments[0]?.count ?? 0
  const hideCounts = Boolean(post.hide_counts) && !mine           // the author still sees their own numbers
  const commentsOff = Boolean(post.comments_off)
  const name = post.org ? post.org.name : (author.display_name || author.username)
  const canFollow = !mine && !post.org && following.ready && !following.has(post.author)
  const hasText = Boolean(post.body.trim())
  const long = post.body.length > 140 || post.body.split('\n').length > 2
  const hasMeta = Boolean(mood || tagged.length || (post.place_name && post.music_title))

  // Optimistic toggles with rollback on failure.
  const setLike = async (want: boolean) => {
    if (want === liked) return
    if (want && post.author !== uid) learn('creator', post.author, 1)          // a like teaches the feed (migration 75)
    const prev = post
    playSound(want ? 'like' : 'unlike')
    onChange({ ...post, mine_reaction: want ? [{ user_id: uid! }] : [], reactions: [{ count: Math.max(0, likes + (want ? 1 : -1)) }] })
    const { error } = want ? await supabase.from('reactions').insert({ post_id: post.id, user_id: uid }) : await supabase.from('reactions').delete().eq('post_id', post.id).eq('user_id', uid!)
    if (error && error.code !== '23505') { onChange(prev); toast(errMsg(error)) } else loadExtras(post.id, true)
  }
  /** Pick a reaction from the spectrum (or take yours back): still one reaction per person, counted on the heart. */
  const [picked, setPicked] = useState<ReactionKind | null>(null)
  const setReaction = async (k: ReactionKind | null) => {
    setPicker(false); setPicked(k)
    if (!k) return setLike(false)
    if (!liked) { if (post.author !== uid) learn('creator', post.author, 1); playSound('like'); onChange({ ...post, mine_reaction: [{ user_id: uid! }], reactions: [{ count: likes + 1 }] }) }
    if (x) setExtras(post.id, { ...x, my_reaction: k })
    const { error } = liked ? await supabase.from('reactions').update({ kind: k }).eq('post_id', post.id).eq('user_id', uid!)
      : await supabase.from('reactions').insert({ post_id: post.id, user_id: uid, kind: k })
    if (error) toast(isMissingSchema(error) || /reactions_kind_check/.test(error.message) ? 'This needs the latest VYBE update on the server.' : errMsg(error))
    loadExtras(post.id, true)
  }
  const myReaction = liked ? reactionOf(picked ?? x?.my_reaction) : null
  // The heart is always the first button: one tap likes. Holding opens the reactions that fit this post (what it is and what it says).
  const rctx = useMemo(() => reactionContext({
    body: post.body, media: gallery.map(g => g.type as 'image' | 'video'), song: Boolean(post.music_title || post.music_path), reel: isReel,
    poll: Boolean(x?.poll), ideas: Boolean(x?.ideas), goal: Boolean(x?.goal), opportunity: Boolean(x?.opportunity), event: Boolean(post.event_id), challenge: Boolean(x?.challenge),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [post.body, post.music_title, post.music_path, post.event_id, isReel, gallery.length, x?.poll, x?.ideas, x?.goal, x?.opportunity, x?.challenge])
  const lead = reactionOf(rctx.lead)!
  const [strip, setStrip] = useState(false)
  useEffect(() => { if (!strip) return; const t = window.setTimeout(() => setStrip(false), 5000); return () => window.clearTimeout(t) }, [strip])
  const holdRef = useRef<{ t?: number; held?: boolean }>({})
  const quickReact = () => { if (liked) void setReaction(null); else void setReaction('like') }
  /** The author's controls (update 39): optimistic, rolled back with the reason if the server refuses. */
  const setControl = async (change: { comments_off?: boolean; hide_counts?: boolean; allow_ripples?: boolean; comment_audience?: CommentAudience; discussion_discoverable?: boolean }) => {
    const prev = post
    onChange({ ...post, ...change })
    const { error } = await supabase.from('posts').update(change).eq('id', post.id).eq('author', uid!)
    if (error) { onChange(prev); toast(isMissingSchema(error) ? 'This needs the latest VYBE update on the server.' : errMsg(error)) }
    return !error
  }
  const toggleSave = async () => {
    const prev = post
    onChange({ ...post, mine_save: saved ? [] : [{ user_id: uid! }] })
    const { error } = saved ? await supabase.from('saves').delete().eq('post_id', post.id).eq('user_id', uid!) : await supabase.from('saves').insert({ post_id: post.id, user_id: uid })
    if (error && error.code !== '23505') { onChange(prev); toast(errMsg(error)) } else toast(saved ? 'Removed from saved' : 'Saved privately')
  }
  const share = async () => { const r = await sharePost(post.id, post.body.slice(0, 120), { kind: isReel ? 'reel' : gallery.length === 1 ? (gallery[0].type === 'video' ? 'video' : 'photo') : 'post' }); playSound('share'); if (r === 'copied') toast('Link copied') }
  const follow = async () => { try { await following.toggle(post.author, true); toast(`Following ${author.display_name || author.username}`) } catch (e) { toast(errMsg(e)) } }
  const remove = async () => {
    setMenu(false)
    if (!confirm('Delete this post?')) return
    const { error } = await supabase.from('posts').delete().eq('id', post.id)
    if (error) return toast(errMsg(error))
    const paths = [...new Set([post.media_path, ...(post.post_media ?? []).flatMap(m => [m.path, m.poster_path, m.display_path])].filter((x): x is string => Boolean(x)))]
    if (paths.length) discardUploads('media', paths)
    refreshExtras(); onDeleted(post.id)
  }
  const archive = async () => {
    setMenu(false)
    const { error } = await supabase.rpc('post_archive', { p_post: post.id, p_on: true })
    if (error) return toast(errMsg(error))
    toast('Archived. Restore it in Profile settings')
    refreshExtras(); onDeleted(post.id)
  }
  const saveEdit = async () => {
    const body = draft.trim()
    if (!body && !post.media_path && !post.post_media?.length) return
    const { error } = await supabase.from('posts').update({ body }).eq('id', post.id)
    if (error) return toast(errMsg(error))
    onChange({ ...post, body, edited_at: new Date().toISOString() })
    setEditing(false)
  }

  return (
    <article className="igp" aria-label={`Post by ${name}`} ref={sound.ref} data-song-post={song ? post.id : undefined}>
      <header className="igp-h">
        <Link to={`/app/u/${author.username}`} aria-label={`${author.display_name || author.username} profile`}><Avatar path={author.avatar_path} uid={author.id} name={author.display_name || author.username} /></Link>
        <div className="igp-who">
          <div className="igp-line">
            <Link to={`/app/u/${author.username}`} className="igp-name"><span className="igp-name-t">{name}</span>{!post.org && <VerifiedBadge profile={author} />}</Link>
            {canFollow && <><span className="igp-dot" aria-hidden>•</span><button className="igp-follow" onClick={follow} aria-label={`Follow ${author.display_name || author.username}`}>Follow</button></>}
          </div>
          {ad
            ? <span className="igp-sub"><span className="igp-spons">{SPONSORED_LABEL}</span>{post.music_title && <><span aria-hidden>·</span><Music2 size={12} aria-hidden /><Marquee className="igp-sub-t">{`${post.music_artist ? `${post.music_artist} · ` : ''}${post.music_title}`}</Marquee></>}</span>
            : post.music_title
            ? <span className="igp-sub"><Music2 size={12} aria-hidden /> <Marquee className="igp-sub-t">{`${post.music_artist ? `${post.music_artist} · ` : ''}${post.music_title}`}</Marquee></span>
            : post.place_name ? <span className="igp-sub"><MapPin size={12} aria-hidden /> <span className="igp-sub-t">{post.place_name}</span></span>
            : post.org ? <span className="igp-sub"><span className="igp-sub-t">Page · @{author.username}</span></span> : null}
        </div>
        <button className="icon-btn igp-menu" aria-label="More options" aria-haspopup="dialog" onClick={() => setMenu(true)}><MoreHorizontal size={22} /></button>
      </header>
      {mine && <ModStateNote state={post.moderation_state} />}
      {x && <PostLinks x={x} />}
      {x?.my_collab === 'invited' && <CollabInvite postId={post.id} />}

      {gallery.length > 0
        ? <PostMedia items={gallery} liked={liked} onDoubleTap={() => { if (!liked) void setReaction('like') }} silent={Boolean(song)} onClock={song ? onClock : undefined} onOpenVideo={isReel ? openReel : undefined}
            talk={uid && !ad ? { postId: post.id, postAuthor: post.author, body: post.body, count: comments, off: commentsOff, hideCounts, liked, likes, saved, onLike: quickReact, onSave: () => void toggleSave(), onShare: () => void share(),
              kind: classify(post).kind, planId: post.event_id ?? null, aiOff: Boolean(post.ai_summary_off), audience: post.comment_audience ?? 'everyone',
              author: { username: author.username, display_name: author.display_name, avatar_path: author.avatar_path } } : undefined} />
        : hasText && !editing && <div className="igp-text" onDoubleClick={() => { if (!liked) void setReaction('like') }}><p>{post.body}</p></div>}
      {x?.poll && <PollBox postId={post.id} poll={x.poll} mine={mine} />}
      {x?.ideas && <IdeasBox postId={post.id} x={x} uid={uid} mine={mine} />}
      {x?.goal && <GoalBar goal={x.goal} />}
      {x && !ad && <ActionLinks x={x} mine={mine} />}

      {ad && ad.goal !== 'engage' && <AdCta ad={ad} post={post} />}

      <div className="igp-actions">
        <span className="rctx">
          <button className={`igp-act rctx-btn${liked ? ' on' : ''}`} aria-pressed={liked}
            aria-label={liked ? `Your reaction: ${(myReaction ?? reactionOf('like')!)[2]}. Tap to remove, hold to change` : `Like. Hold for reactions that fit this post, like ${lead[2]}`}
            onPointerDown={() => { holdRef.current.held = false; holdRef.current.t = window.setTimeout(() => { holdRef.current.held = true; setStrip(true) }, 420) }}
            onPointerUp={() => window.clearTimeout(holdRef.current.t)} onPointerLeave={() => window.clearTimeout(holdRef.current.t)}
            onContextMenu={e => { e.preventDefault(); setStrip(true) }}
            onClick={() => { if (holdRef.current.held) { holdRef.current.held = false; return } quickReact() }}>
            {!liked || !myReaction || myReaction[0] === 'like'
              ? <Heart size={26} className={`rctx-heart${liked ? ' heart-pop' : ''}`} key={liked ? 'on' : 'off'} fill={liked ? 'currentColor' : 'none'} aria-hidden />
              : <span className="rctx-emoji heart-pop" key={myReaction[0]} aria-hidden>{myReaction[1]}</span>}
            {likes > 0 && !hideCounts && <span>{compactNumber(likes)}</span>}
          </button>
          {strip && (
            <span className="rctx-strip" role="group" aria-label="Reactions for this post">
              {rctx.offer.map(k => { const r = reactionOf(k)!; const on = myReaction?.[0] === k
                return <button key={k} className={`rctx-pick${on ? ' on' : ''}`} aria-pressed={on} aria-label={r[2]} title={r[2]} onClick={() => { setStrip(false); void setReaction(on ? null : k) }}><span aria-hidden>{r[1]}</span></button> })}
              <button className="rctx-pick more" aria-label="All reactions" onClick={() => { setStrip(false); setPicker(true) }}>···</button>
            </span>
          )}
        </span>
        <Link className="igp-act" aria-label={commentsOff ? 'Comments are turned off' : hideCounts ? 'Comments' : `Comments, ${comments}`} to={`/app/posts/${post.id}`} onClick={openTalk} aria-haspopup="dialog"><MessageCircle size={26} />{comments > 0 && !hideCounts && <span>{compactNumber(comments)}</span>}</Link>
        <button className="igp-act" aria-label="Share" onClick={share}><Send size={25} /></button>
        <span className="grow" />
        <button className="igp-act" aria-pressed={saved} aria-label={saved ? 'Unsave' : 'Save'} onClick={toggleSave}><Bookmark size={26} fill={saved ? 'currentColor' : 'none'} /></button>
      </div>

      <ReactionSummary counts={x?.reactions} hidden={hideCounts} />
      {x && !ad && <FriendsLine x={x} />}
      <div className="igp-body">
        {editing ? (
          <div className="stack" style={{ gap: 8 }}>
            <textarea className="textarea" aria-label="Edit post" value={draft} onChange={e => setDraft(e.target.value)} maxLength={5000} />
            <div className="row"><button className="btn sm primary" onClick={saveEdit}>Save</button><button className="btn sm" onClick={() => { setEditing(false); setDraft(post.body) }}>Cancel</button></div>
          </div>
        ) : hasText && gallery.length > 0 && (
          <p className={`igp-caption${more ? '' : ' clamp'}`}><Link to={`/app/u/${author.username}`} className="igp-cap-name">{name}</Link> {post.body}{long && !more && <button className="igp-more" onClick={() => setMore(true)}>… more</button>}</p>
        )}
        {hasMeta && (
          <p className="post-with">
            {mood && <span>{mood.emoji} {moodText(mood)}</span>}
            {post.place_name && post.music_title && <span><MapPin size={13} aria-hidden /> {post.place_name}</span>}
            {tagged.length > 0 && <span>with {tagged.slice(0, 2).map((t, i) => <span key={t.profiles.id}>{i > 0 && ', '}<Link to={`/app/u/${t.profiles.username}`}>{live(t.profiles).display_name || t.profiles.username}</Link></span>)}{tagged.length > 2 ? ` and ${tagged.length - 2} ${tagged.length === 3 ? 'other' : 'others'}` : ''}</span>}
          </p>
        )}
        {post.event && post.event.status === 'active' && (
          <Link to={`/app/plans/${post.event.id}`} className="shared-plan">
            <CalendarDays size={20} aria-hidden /><span className="grow"><span className="t-name clamp-1" style={{ display: 'block' }}>{post.event.title}</span>
              <span className="t-meta clamp-1" style={{ display: 'block' }}>{formatEventTime(post.event.starts_at, post.event.timezone)}{post.event.venue || post.event.city ? ` · ${[post.event.venue, post.event.city].filter(Boolean).join(', ')}` : ''}</span></span>
            <span className="btn sm">View plan</span>
          </Link>
        )}
        {x && !ad && <StoryRow postId={post.id} x={x} uid={uid} mine={mine} />}
        {commentsOff ? <p className="igp-all off">Comments are turned off</p>
          : comments > 0 && <Link to={`/app/posts/${post.id}`} className="igp-all" onClick={openTalk} aria-haspopup="dialog">{hideCounts ? 'View comments' : `View ${comments === 1 ? '1 comment' : `all ${compactNumber(comments)} comments`}`}</Link>}
        <p className="igp-date"><Link to={`/app/posts/${post.id}`}>{dayLabel(post.created_at)}</Link>{post.edited_at ? ' · edited' : ''} · <span title={`Visible to: ${Vis.label}`}><Vis.icon size={11} aria-hidden style={{ verticalAlign: '-1px' }} /> {Vis.label}</span></p>
      </div>

      {menu && (() => {
        // The sheet is organised by intent: what this post is, quick actions (most used first on this device), shaping
        // the feed, the author's own tools and conversation controls, then the quieter actions (follow, report, delete).
        const live = (post.moderation_state ?? 'published') === 'published'
        const canRipple = !mine && !ad && Boolean(x?.allow_ripples) && !x?.release_at && live
        const dock = orderDock<{ id: DockId; icon: LucideIcon; label: string; on?: boolean; run: () => void }>([
          ...(uid ? [{ id: 'save' as DockId, icon: Bookmark, label: saved ? 'Saved' : 'Save', on: saved, run: () => void toggleSave() }] : []),
          { id: 'share' as DockId, icon: Send, label: 'Share', run: () => void share() },
          { id: 'copy' as DockId, icon: Link2, label: 'Copy link', run: () => { void navigator.clipboard?.writeText(`${PUBLIC_ORIGIN}/app/posts/${post.id}`).then(() => toast('Link copied'), () => toast('Couldn’t copy the link')) } },
          ...(!commentsOff ? [{ id: 'comments' as DockId, icon: MessageCircle, label: 'Comments', run: () => { if (onComments) onComments(); else setTalk(true) } }] : []),
          ...(post.event && post.event.status === 'active' ? [{ id: 'plan' as DockId, icon: CalendarDays, label: 'View plan', run: () => navigate(`/app/plans/${post.event!.id}`) }] : []),
          ...(canRipple ? [{ id: 'ripple' as DockId, icon: GitBranch, label: 'Ripple', run: () => navigate(`/app/create?ripple=${post.id}`) }] : []),
          { id: 'open' as DockId, icon: Maximize2, label: 'Open post', run: () => navigate(`/app/posts/${post.id}`) },
        ], dockUse())
        const facts = postFacts({ media: gallery.length, video: gallery.some(g => g.type === 'video'), song: post.music_title, plan: post.event?.title, poll: Boolean(x?.poll), place: post.music_title ? null : post.place_name, reel: isReel })
        const tune = !mine && !ad && uid
        return (
        <Sheet title="Post options" onClose={() => setMenu(false)}>
          <div className="pox">
            <div className="pox-capsule">
              <Avatar size="sm" path={author.avatar_path} uid={author.id} name={name} />
              <div className="pox-cap-t">
                <b className="clamp-1">{mine ? 'Your post' : name}</b>
                <span className="clamp-1">{post.body.trim() ? post.body.trim().split('\n')[0] : facts[0] ?? 'Post'}</span>
              </div>
              <span className="pox-vis" title={`Visible to: ${Vis.label}`}><Vis.icon size={13} aria-hidden /> {Vis.label}</span>
            </div>
            {facts.length > 0 && <div className="pox-facts" aria-label="About this post">{facts.map(f => <span key={f}>{f}</span>)}</div>}

            <div className="pox-dock" role="group" aria-label="Quick actions">
              {dock.map(d => <button key={d.id} className={`pox-orb${d.on ? ' on' : ''}`} aria-pressed={d.on} onClick={() => { noteUse(d.id); setMenu(false); d.run() }}>
                <span className="pox-orb-i"><d.icon size={20} aria-hidden fill={d.on ? 'currentColor' : 'none'} /></span><span className="pox-orb-l">{d.label}</span></button>)}
            </div>

            {post.music_url && <a className="pox-row" href={post.music_url} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={() => setMenu(false)}><Music2 size={18} aria-hidden /><span>Listen to {post.music_title ?? 'the song'}</span><ExternalLink size={15} aria-hidden className="pox-row-end" /></a>}

            {ad && <section className="pox-sec" aria-label="Sponsored">
              <button className="pox-row" onClick={async () => { setMenu(false); setWhy('loading'); setWhy(await whyAd(ad.id).catch(() => null)) }}><Megaphone size={18} aria-hidden /><span>Why am I seeing this ad?</span></button>
              <button className="pox-row" onClick={async () => { setMenu(false); try { await hideAd(ad.id); toast('Ad hidden. You won’t see this one again.'); onHidden?.() } catch (e) { toast(errMsg(e)) } }}><EyeOff size={18} aria-hidden /><span>Hide this ad</span></button>
            </section>}

            {tune && <section className="pox-sec" aria-label="Shape your feed">
              <h3 className="pox-h">Shape your feed</h3>
              <div className="pox-tuner">
                {onHidden
                  ? <button className="pox-tune less" onClick={() => void feedAct(async () => { await notInterested(uid!, post.id); learn('creator', post.author, -2); ui('home', 'not_interested') }, 'Got it. You’ll see fewer posts like this.', onHidden)}><ThumbsDown size={18} aria-hidden /><span>Not interested</span></button>
                  : <span className="pox-tune less off" aria-hidden><ThumbsDown size={18} /><span>Less</span></span>}
                <span className="pox-tune-mid" aria-hidden />
                <button className="pox-tune more" onClick={() => { setMenu(false); learn('creator', post.author, 2); ui('home', 'more_like_this'); toast('Got it. You’ll see more like this.') }}><ThumbsUp size={18} aria-hidden /><span>More like this</span></button>
              </div>
              <div className="pox-chips">
                <button className="pox-chip" onClick={async () => { setMenu(false); setWhyPost('loading'); try { setWhyPost(await postWhy(post.id)) } catch { setWhyPost('error') } }}><HelpCircle size={15} aria-hidden /> Why am I seeing this?</button>
                {onHidden && <button className="pox-chip" onClick={() => void feedAct(async () => { await hidePost(uid!, post.id); ui('home', 'hide_post') }, 'Post hidden. You won’t see it again.', onHidden)}><EyeOff size={15} aria-hidden /> Hide post</button>}
                {onHidden && onMuted && !post.org && <button className="pox-chip" onClick={() => void feedAct(async () => { await mutePerson(uid!, post.author); ui('home', 'mute') }, `Muted @${author.username}. They aren’t told.`, () => onMuted(post.author))}><VolumeX size={15} aria-hidden /> Mute @{author.username}</button>}
              </div>
            </section>}

            {mine && <section className="pox-sec" aria-label="Your post">
              <h3 className="pox-h">Your post</h3>
              <div className="pox-grid">
                <button className="pox-tile" onClick={() => { setMenu(false); setEditing(true) }}><Pencil size={18} aria-hidden /><span>Edit caption</span></button>
                {x && !x.follow_up_of && post.moderation_state !== 'removed' && <Link className="pox-tile" to={`/app/create?update=${post.id}`} onClick={() => setMenu(false)}><ListOrdered size={18} aria-hidden /><span>Post an update to this</span></Link>}
                {x && uid && !ad && !isReel && !(post as { space_id?: string | null }).space_id && post.moderation_state !== 'removed' && <button className="pox-tile" onClick={() => { setMenu(false); setCollabOpen(true) }}><Users size={18} aria-hidden /><span>Collaborators</span></button>}
                {post.visibility === 'public' && !post.community_id && <Link className="pox-tile" to={`/app/boost/${post.id}`} onClick={() => setMenu(false)}><Megaphone size={18} aria-hidden /><span>Boost post</span></Link>}
              </div>
            </section>}
            {!mine && x && uid && !ad && !isReel && !(post as { space_id?: string | null }).space_id && x.my_collab === 'accepted' && <button className="pox-row" onClick={() => { setMenu(false); setCollabOpen(true) }}><Users size={18} aria-hidden /><span>Collaboration</span></button>}

            {mine && <section className="pox-sec" aria-label="Conversation and reach">
              <h3 className="pox-h">Conversation &amp; reach</h3>
              <div className="pox-switches">
                <button className="pox-sw" role="switch" aria-checked={!commentsOff} onClick={() => { setMenu(false); void setControl({ comments_off: !commentsOff }) }}><MessageCircle size={17} aria-hidden /><span>Commenting</span><i className="pox-knob" aria-hidden /></button>
                {!commentsOff && <div className="who-cmt" role="group" aria-label="Who can comment"><span>Who can comment</span>{(['everyone', 'followers', 'friends'] as const).map(a => <button key={a} className={`chip${(post.comment_audience ?? 'everyone') === a ? ' on' : ''}`} aria-pressed={(post.comment_audience ?? 'everyone') === a} onClick={() => void setControl({ comment_audience: a })}>{a === 'everyone' ? 'Everyone' : a === 'followers' ? 'Followers' : 'Friends'}</button>)}</div>}
                {post.visibility === 'public' && !commentsOff && <button className="pox-sw" role="switch" aria-checked={post.discussion_discoverable !== false} onClick={() => { setMenu(false); void setControl({ discussion_discoverable: post.discussion_discoverable === false }).then(ok => ok && toast(post.discussion_discoverable === false ? 'Its conversation can appear on Discover when people are talking' : 'This conversation won’t be listed on Discover')) }}><Compass size={17} aria-hidden /><span>Conversation can appear on Discover</span><i className="pox-knob" aria-hidden /></button>}
                {x && !x.follow_up_of && <button className="pox-sw" role="switch" aria-checked={Boolean(x.allow_ripples)} onClick={() => { setMenu(false); void setControl({ allow_ripples: !x.allow_ripples }).then(() => loadExtras(post.id, true)) }}><GitBranch size={17} aria-hidden /><span>Ripples (others post inspired by this)</span><i className="pox-knob" aria-hidden /></button>}
                <button className="pox-sw" role="switch" aria-checked={!post.hide_counts} onClick={() => { setMenu(false); void setControl({ hide_counts: !post.hide_counts }) }}><Heart size={17} aria-hidden /><span>Show like and comment counts</span><i className="pox-knob" aria-hidden /></button>
              </div>
            </section>}

            <div className="pox-foot">
              {!mine && !post.org && <button className="pox-chip" onClick={() => { setMenu(false); void follow() }} disabled={!canFollow}><UserPlus size={15} aria-hidden /> {following.has(post.author) ? 'Following' : 'Follow'}</button>}
              {!mine && <button className="pox-chip warn" onClick={() => { setMenu(false); setReport(true) }}><Flag size={15} aria-hidden /> {ad ? 'Report ad' : 'Report post'}</button>}
              {mine && <button className="pox-chip" onClick={archive}><Archive size={15} aria-hidden /> Archive</button>}
              {mine && <button className="pox-chip danger" onClick={remove}><Trash2 size={15} aria-hidden /> Delete post</button>}
              <button className="pox-chip ghost" onClick={() => setMenu(false)}>Close</button>
            </div>
          </div>
        </Sheet>
        )
      })()}
      {whyPost && (
        <Sheet title="Why you’re seeing this" onClose={() => setWhyPost(null)}>
          {whyPost === 'loading' ? <p className="t-support">Checking…</p> : whyPost === 'error' ? <p className="t-support">We couldn’t check right now. Try again in a moment.</p> : (
            <div className="stack" style={{ gap: 12 }}>
              <ul className="why-list">{whyPost.map((r, i) => <li key={i}>{whyText(r)}</li>)}</ul>
              <p className="t-meta">This is worked out from your own connections and activity. Use More like this, Not interested or Mute in the post menu to change what you see.</p>
              <button className="btn" onClick={() => setWhyPost(null)}>Close</button>
            </div>
          )}
        </Sheet>
      )}
      {why && (
        <Sheet title="Why you’re seeing this ad" onClose={() => setWhy(null)}>
          {why === 'loading' ? <p className="t-support">Checking…</p> : (
            <div className="stack" style={{ gap: 10 }}>
              <p>This post is a paid promotion by <b>{why.sponsor_name ?? 'a VYBE member'}</b>. VYBE labels every paid promotion “{SPONSORED_LABEL}”, and reviews it before it runs.</p>
              <p className="t-support">{why.city || why.interests.length
                ? <>The sponsor chose to reach {why.city ? <>people in <b>{why.city}</b></> : 'people'}{why.interests.length ? <> interested in <b>{why.interests.join(', ')}</b></> : ''}. We match this with the city and interests on your profile; the sponsor never sees who you are.</>
                : 'The sponsor chose to reach everyone on VYBE. The sponsor never sees who you are.'}</p>
              <p className="t-meta">You can hide an ad or report it from the ⋯ menu. Change your interests anytime in Edit profile.</p>
              <button className="btn" onClick={() => setWhy(null)}>Close</button>
            </div>)}
        </Sheet>
      )}
      {collabOpen && x && uid && <CollabSheet postId={post.id} uid={uid} mine={mine} x={x} onClose={() => setCollabOpen(false)} />}
      {picker && <ReactionSheet first={rctx.offer} current={myReaction ? myReaction[0] : null} onPick={k => void setReaction(k)} onClose={() => setPicker(false)} />}
      {report && <ReportSheet target={{ type: 'post', id: post.id }} onClose={() => setReport(false)} />}
      {talk && <Suspense fallback={null}><ConversationSpace post={post} onChange={onChange} onClose={() => setTalk(false)} /></Suspense>}
    </article>
  )
}

/** The call-to-action bar under a boosted post's picture (like Instagram's "Learn more" bar). Clicks are counted once a day per member. */
function AdCta({ ad, post }: { ad: AdInfo; post: Post }) {
  const label = ad.cta_label || (ad.goal === 'plan' ? 'View plan' : ad.goal === 'profile' ? 'View profile' : 'Learn more')
  const inner = <><span className="grow">{label}</span><span aria-hidden>›</span></>
  const count = () => trackAd(ad.id, 'click')
  if (ad.goal === 'link' && ad.cta_url) return <a className="igp-cta" href={ad.cta_url} target="_blank" rel="noopener noreferrer nofollow sponsored" onClick={count}>{inner}</a>
  if (ad.goal === 'plan' && post.event_id) return <Link className="igp-cta" to={`/app/plans/${post.event_id}`} onClick={count}>{inner}</Link>
  if (ad.goal === 'profile') return <Link className="igp-cta" to={`/app/u/${post.profiles.username}`} onClick={count}>{inner}</Link>
  return null
}
