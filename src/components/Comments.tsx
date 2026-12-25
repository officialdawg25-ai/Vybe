import { screenNow } from '../lib/intelligence'
import { Emoji } from './Emoji'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { X, Star, EyeOff, UserPlus, Search, ChevronDown, Share2, CalendarDays, Sparkles, ImagePlus, CheckCircle2, AtSign, MoreHorizontal } from 'lucide-react'
import { REACTIONS, type ReactionKey } from '../lib/social'
import { NameTick } from './VerifiedBadge'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { Avatar, Sheet, Spinner, errMsg, toast, useSigned } from '../ui'
import { MediaViewer } from './MediaViewer'
import { timeAgo } from '../lib/format'
import { ReportSheet } from './Report'
import { VoiceNote, VoiceRecorder } from './VoiceNote'
import { VideoNoteButton, VideoNotePlayer } from './VideoNote'
import { uploadMedia, uploadToR2, discardUploads } from '../lib/media'
import { playSound } from '../lib/sounds'
import { isMissingSchema } from '../lib/tickets'
import type { PublicProfile } from '../lib/types'
import { useLiveProfiles } from '../lib/liveProfiles'
import { replyStarters } from '../lib/reactionContext'
import { friendsList, personName, type Friend } from '../lib/friends'
import { pieces, mentionAt, insertMention, KINDS, digest, invitable, loadDraft, saveDraft, searchComments, sortExplain, sortLabel, sortModes, sortRoots, STATE_LABEL, conversationPeople, cancelInvite, myInvite, respondInvite, type ConvoKind, type SortMode, type Person } from '../lib/conversation'
import { sharePost } from '../lib/posts'
import { assist, AiRefused, type Highlights } from '../lib/intelligence'
import { WriteHelp } from './WriteHelp'

interface C { id: string; author: string; parent_id: string | null; body: string; audio_path: string | null; audio_ms: number | null; video_path?: string | null; video_ms?: number | null; created_at: string; edited_at: string | null; profiles: PublicProfile
  /** Update 95: the post's author highlighted it (shown first) or hid it (seen only by them, its writer and staff). */
  highlighted_at?: string | null; hidden_at?: string | null
  /** Update 115: a picture or GIF, and the author's answer mark. */
  image_path?: string | null; answered_at?: string | null
  /** Reactions (update 41): who reacted and with what. */
  rx?: { user_id: string; reaction: ReactionKey }[]
  /** Likes (update 32): a count, and whether I liked it. Only on a server before update 41. */
  likes?: { count: number }[]; mine_like?: { user_id: string }[] }

export type CommentAudience = 'everyone' | 'followers' | 'friends'
const AUDIENCE_NOTE: Record<CommentAudience, string> = { everyone: '', followers: 'Only people who follow the author (and their friends) can comment.', friends: 'Only the author’s friends can comment.' }
/** Replies nest up to this depth on screen; deeper replies line up under the last level so threads stay readable on a phone. */
const MAX_DEPTH = 2
/** Comments loaded at a time (newest first); "Show earlier comments" loads the next page by cursor. */
const PAGE = 150
/** Replies shown under a comment before "View more replies". */
const SHOW_REPLIES = 2

/** `dock`: on a phone the comment box sits directly on top of the bottom navigation (the post page). */
/** Loads one page of comments, newest first, older than `before` (created_at|id) when given. */
async function loadPage(postId: string, uid: string | null, before?: { at: string; id: string }) {
  const run = (cols: string, likes: 'kinds' | 'count' | false = 'kinds') => {
    let q = supabase.from('comments').select(`*, profiles:author(${cols})${likes === 'kinds' ? ', rx:comment_reactions(user_id,reaction)' : likes === 'count' ? ', likes:comment_reactions(count), mine_like:comment_reactions(user_id)' : ''}`).eq('post_id', postId)
    if (likes === 'count') q = q.eq('mine_like.user_id', uid!)
    if (before) q = q.or(`created_at.lt."${before.at}",and(created_at.eq."${before.at}",id.lt.${before.id})`)
    return q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(PAGE)
  }
  let { data, error } = await run('id,username,display_name,avatar_path,verified_until')
  if (error && isMissingSchema(error)) ({ data, error } = await run('id,username,display_name,avatar_path,verified_until', 'count'))
  if (error && isMissingSchema(error)) ({ data, error } = await run('id,username,display_name,avatar_path,verified_until', false))
  if (error && isMissingSchema(error)) ({ data, error } = await run('id,username,display_name,avatar_path', false))
  if (error) throw error
  return ((data ?? []) as unknown as C[]).reverse()
}

/**
 * `dock`: on a phone the comment box sits directly on top of the bottom navigation (the post page).
 * `space`: inside the Conversation Space panel, where the list scrolls in the panel and the box sits at its foot.
 * `kind`: what kind of conversation this is (lib/conversation), for the default order and the box's prompt.
 */
export function Comments({ postId, postAuthor, dock = false, space = false, off = false, body: postBody = '', event = false, audience = 'everyone', kind = 'general', planId = null, autoFocus = false, aiOff = false, onSeek, seed, extraTools }: { onSeek?: (s: number) => void; seed?: { text: string; n: number; pic?: File }; extraTools?: ReactNode; postId: string; postAuthor: string; dock?: boolean; space?: boolean; off?: boolean; body?: string; event?: boolean; audience?: CommentAudience; kind?: ConvoKind; planId?: string | null; autoFocus?: boolean; aiOff?: boolean }) {
  const { uid } = useAuth()
  const live = useLiveProfiles()
  const box = useRef<HTMLTextAreaElement>(null)
  const { data: page, loading, error: loadError, reload } = useAsync(() => loadPage(postId, uid), [postId])
  // Earlier pages, loaded on request and kept across reloads of the newest page.
  const [earlier, setEarlier] = useState<C[]>([])
  const [more, setMore] = useState<boolean | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  useEffect(() => { setEarlier([]); setMore(null) }, [postId])
  const data = (() => { const seen = new Set<string>(); return [...earlier, ...(page ?? [])].filter(c => !seen.has(c.id) && (seen.add(c.id), true)) })()
  const hasMore = more ?? (page?.length === PAGE)
  const showEarlier = async () => {
    const first = data[0]; if (!first) return
    setLoadingMore(true)
    try { const older = await loadPage(postId, uid, { at: first.created_at, id: first.id }); setEarlier(e => [...older, ...e]); setMore(older.length === PAGE) }
    catch (e) { toast(errMsg(e)) }
    finally { setLoadingMore(false) }
  }
  const modes = sortModes(kind)
  const [mode, setMode] = useState<SortMode>(modes[0])
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [editBody, setEditBody] = useState('')
  const [invite, setInvite] = useState<Awaited<ReturnType<typeof myInvite>>>(null)
  // AI highlights (VYBE Intelligence): only when asked, never on open; kept for this session per post and comment count.
  const [hl, setHl] = useState<{ at: number; v: Highlights } | null>(null)
  const [hlBusy, setHlBusy] = useState(false)
  const [hlErr, setHlErr] = useState('')
  const askHighlights = async () => {
    const key = `vybe:hl:${postId}:${data.length}`
    try { const kept = sessionStorage.getItem(key); if (kept) { setHl({ at: data.length, v: JSON.parse(kept) as Highlights }); return } } catch { /* not kept */ }
    setHlBusy(true); setHlErr('')
    try {
      const v = await assist('conversation_highlights', postId)
      setHl({ at: data.length, v })
      try { sessionStorage.setItem(key, JSON.stringify(v)) } catch { /* fine */ }
    } catch (e) {
      setHlErr(e instanceof AiRefused ? (e.code === 'no_access' ? 'Highlights aren’t available for this conversation.' : e.message) : 'VYBE Intelligence couldn’t finish that. Try again.')
    } finally { setHlBusy(false) }
  }
  useEffect(() => { let on = true; if (uid && uid !== postAuthor) void myInvite(uid, postId).then(i => on && setInvite(i)); return () => { on = false } }, [uid, postId, postAuthor])
  const [body, setBodyRaw] = useState(() => loadDraft(uid, postId))
  // The composer folds to one row when idle, so the conversation gets the room; it opens on a tap, a reply or a seed.
  const [composing, setComposing] = useState(false)
  // Opening asks for focus; it is given once the box is on screen with its text, the caret after the words.
  const wantFocus = useRef(false)
  const expand = () => { wantFocus.current = true; setComposing(true) }
  useLayoutEffect(() => {
    const el = box.current
    if (!wantFocus.current || !el) return
    wantFocus.current = false
    el.focus(); el.setSelectionRange(el.value.length, el.value.length)
  })
  const setBody = (v: string) => { setBodyRaw(v); saveDraft(uid, postId, v) }
  // Something outside asks to start a comment with these words (the video viewer's "Comment at 0:42") and/or this picture
  // (the photo viewer's "Ask about this detail"). It only fills the composer: nothing is sent until Send.
  useEffect(() => {
    if (!seed || (!seed.text && !seed.pic)) return
    if (seed.text) setBodyRaw(b => { const v = b.includes(seed.text) ? b : `${seed.text} ${b}`.trimEnd() + ' '; saveDraft(uid, postId, v); return v })
    if (seed.pic) choosePic(seed.pic)
    expand()
  }, [seed?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  // Live: while this conversation is open, new and changed comments arrive by themselves (update 115). Each member only
  // receives what their policies let them read; the list then reloads through the normal query.
  const reloadRef = useRef(reload); reloadRef.current = reload
  useEffect(() => {
    if (!uid || typeof supabase.channel !== 'function') return
    let t: number | undefined
    const ch = supabase.channel(`comments:${postId}`)
      .on('postgres_changes' as never, { event: '*', schema: 'public', table: 'comments', filter: `post_id=eq.${postId}` }, () => { window.clearTimeout(t); t = window.setTimeout(() => reloadRef.current(), 700) })
      .subscribe()
    return () => { window.clearTimeout(t); void supabase.removeChannel(ch) }
  }, [postId, uid])
  // @mentions: people in this conversation first, then friends, as the name is typed.
  const [at, setAt] = useState<{ start: number; q: string } | null>(null)
  const [found2, setFound2] = useState<{ id: string; username: string; display_name: string | null; avatar_path: string | null }[]>([])
  useEffect(() => {
    if (!at || !uid) { setFound2([]); return }
    const q = at.q.toLowerCase()
    const here = new Map<string, { id: string; username: string; display_name: string | null; avatar_path: string | null }>()
    for (const c of data) if (c.author !== uid && (!q || c.profiles.username.toLowerCase().startsWith(q) || (c.profiles.display_name ?? '').toLowerCase().includes(q))) here.set(c.author, { id: c.author, username: c.profiles.username, display_name: c.profiles.display_name, avatar_path: c.profiles.avatar_path })
    setFound2([...here.values()].slice(0, 6))
    let on = true
    const k = window.setTimeout(() => {
      void friendsList(uid, { q: at.q, limit: 6 }).then(fr => { if (!on) return; for (const f of fr) if (!here.has(f.id)) here.set(f.id, f); setFound2([...here.values()].slice(0, 6)) }).catch(() => {})
    }, 180)
    return () => { on = false; window.clearTimeout(k) }
  }, [at?.q, at?.start, uid]) // eslint-disable-line react-hooks/exhaustive-deps
  /** The @ button: puts an @ at the caret (with a space before it when needed) and opens the suggestions. */
  const startMention = () => {
    const el = box.current; if (!el) return
    const at0 = el.selectionStart ?? body.length, before = body.slice(0, at0)
    const ins = before && !/\s$/.test(before) ? ' @' : '@'
    const next = before + ins + body.slice(el.selectionEnd ?? at0)
    const caret = at0 + ins.length
    setBody(next); setAt({ start: caret - 1, q: '' })
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caret, caret) })
  }
  const pickMention = (username: string) => {
    if (!at) return
    const r = insertMention(body, at, username)
    setBody(r.text); setAt(null)
    setComposing(true); requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(r.caret, r.caret) })
  }
  // A picture or GIF from the device, sent with the words (update 115). Checked by the safety check before others see it.
  const [pic, setPic] = useState<{ file: File; url: string } | null>(null)
  useEffect(() => () => { if (pic) URL.revokeObjectURL(pic.url) }, [pic])
  const picInput = useRef<HTMLInputElement>(null)
  const choosePic = (f: File | undefined) => {
    if (!f) return
    if (!/^image\/(jpeg|png|webp|gif)$/.test(f.type)) return toast('Choose a photo or a GIF.')
    if (f.size > 15 * 1024 * 1024) return toast('That picture is too large (15 MB at most).')
    setPic({ file: f, url: URL.createObjectURL(f) }); setComposing(true)
  }
  useEffect(() => { if (autoFocus && !off && matchMedia('(pointer: fine)').matches) expand() }, [autoFocus, off]) // eslint-disable-line react-hooks/exhaustive-deps
  const [replyTo, setReplyTo] = useState<C | null>(null)
  const [reporting, setReporting] = useState<string | null>(null)
  const [busy, submit] = useSubmit()
  const [inviting, setInviting] = useState(false)
  const isAuthor = Boolean(uid) && postAuthor === uid
  const starters = replyStarters({ body: postBody, event })
  /** The post asks something, so its author can mark answers. */
  const asks = postBody.includes('?') || kind === 'ideas'
  /** Highlight or hide a comment on my post (update 95). The server checks that I wrote the post. */
  const flag = async (c: C, kind: 'highlight' | 'hide' | 'answer', on: boolean) => {
    const { error } = await supabase.rpc('comment_set_flag', { p_comment: c.id, p_flag: kind, p_on: on })
    if (error) return toast(isMissingSchema(error) ? 'This needs the latest VYBE update on the server.' : errMsg(error))
    toast(kind === 'answer' ? (on ? 'Marked as an answer: shown first' : 'No longer marked as an answer') : kind === 'highlight' ? (on ? 'Highlighted: shown first to everyone' : 'No longer highlighted') : (on ? 'Hidden. Only you and its writer can see it.' : 'Shown again'))
    reload()
  }
  // My reaction on each comment as I change it, over what the server sent (optimistic; rolled back if the write fails).
  const [mineKey, setMineKey] = useState<Record<string, ReactionKey | null>>({})
  const [picking, setPicking] = useState<string | null>(null)
  useEffect(() => {
    if (!picking) return
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.cmt-pick, .cmt-react')) setPicking(null) }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPicking(null)
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc) }
  }, [picking])
  // The "more" menu of a comment: Answer, Highlight, Hide, Edit, Delete and Report, so the row under it stays on one line.
  const [moreOf, setMoreOf] = useState<string | null>(null)
  const [moreDown, setMoreDown] = useState(false)
  useEffect(() => {
    if (!moreOf) return
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.cmt-menu, .cmt-more-btn')) setMoreOf(null) }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMoreOf(null)
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc) }
  }, [moreOf])
  const myServerKey = (c: C): ReactionKey | null => c.rx ? (c.rx.find(r => r.user_id === uid)?.reaction ?? null) : c.mine_like?.length ? 'heart' : null
  /** Choose a reaction, or choose the same one again to take it back. */
  const react = async (c: C, key: ReactionKey) => {
    if (!uid) return
    setPicking(null)
    const was = c.id in mineKey ? mineKey[c.id] : myServerKey(c), want = was === key ? null : key
    setMineKey(m => ({ ...m, [c.id]: want })); playSound(want ? 'like' : 'unlike')
    const q = supabase.from('comment_reactions')
    const { error } = want === null ? await q.delete().eq('comment_id', c.id).eq('user_id', uid)
      : was === null ? await q.insert({ comment_id: c.id, user_id: uid, reaction: want })
      : await q.update({ reaction: want }).eq('comment_id', c.id).eq('user_id', uid)
    if (error && error.code !== '23505') { setMineKey(m => ({ ...m, [c.id]: was })); toast(isMissingSchema(error) ? 'Reacting to comments needs the latest update.' : errMsg(error)) }
  }

  const send = () => submit(async () => {
    let image_path: string | undefined
    if (pic) { try { image_path = await uploadToR2(uid!, pic.file, {}, 'image') } catch (e) { return toast(errMsg(e)) } }
    const { data, error } = await supabase.from('comments').insert({ post_id: postId, author: uid, body: body.trim(), parent_id: replyTo?.id ?? null, ...(image_path ? { image_path } : {}) }).select('id').single()
    if (error) {
      if (image_path) discardUploads('media', [image_path])
      return toast(image_path && isMissingSchema(error) ? 'Pictures in comments need the latest VYBE update on the server.' : error.message.includes('rate limit') ? 'Slow down a little.' : errMsg(error))
    }
    screenNow(data?.id)
    playSound('comment'); setBody(''); setPic(null); setAt(null); setReplyTo(null); setComposing(false); reload()
    window.dispatchEvent(new Event('vybe:comment-sent'))
  })
  const sendVoice = async (a: { path: string; ms: number }) => {
    const { data, error } = await supabase.from('comments').insert({ post_id: postId, author: uid, body: '', audio_path: a.path, audio_ms: a.ms, parent_id: replyTo?.id ?? null }).select('id').single()
    if (error) throw new Error(error.message.includes('rate limit') ? 'Slow down a little.' : error.message)
    screenNow(data?.id)
    playSound('comment'); setReplyTo(null); reload()
  }
  // Video notes go to the author's own folder like any upload, then the comment points at them.
  const sendVideo = async (clip: { blob: Blob; mime: string; ms: number }) => {
    const file = new File([clip.blob], `note.${clip.mime === 'video/mp4' ? 'mp4' : 'webm'}`, { type: clip.mime })
    const up = await uploadMedia(uid!, file)
    const { data, error } = await supabase.from('comments').insert({ post_id: postId, author: uid, body: '', video_path: up.path, video_ms: Math.max(500, Math.round(clip.ms)), parent_id: replyTo?.id ?? null }).select('id').single()
    if (!error) screenNow(data?.id)
    if (error) { discardUploads('media', [up.path]); throw new Error(isMissingSchema(error) ? 'Video notes need the latest database update.' : error.message.includes('rate limit') ? 'Slow down a little.' : error.message) }
    playSound('comment'); setReplyTo(null); reload()
  }
  /** Edit my own written comment. The server re-checks it like a new one (moderation runs again). */
  const saveEdit = async (c: C) => {
    const next = editBody.trim()
    if (!next || next === c.body) { setEditing(null); return }
    // Only the text: the server stamps edited_at itself (update 112).
    const { error } = await supabase.from('comments').update({ body: next }).eq('id', c.id).eq('author', uid!)
    if (error) return toast(errMsg(error))
    setEditing(null); reload()
  }
  const answerInvite = async (accept: boolean) => {
    if (!invite) return
    try {
      const s = await respondInvite(invite.id, accept)
      setInvite(null)
      if (s === 'accepted') { toast('You’re in. Say hello.'); expand() } else if (s === 'expired') toast('That invitation has expired.')
    } catch (e) { toast(isMissingSchema(e as { code?: string; message?: string }) ? 'This needs the latest VYBE update on the server.' : errMsg(e)) }
  }
  /** Scroll to a comment (the first of several) and mark each one for a moment, opening the branches they sit in. */
  const jump = (which: string | string[]) => {
    const ids = Array.isArray(which) ? which : [which]
    setSearching(false); setQ('')
    const parents = ids.map(id => data.find(c => c.id === id)?.parent_id).filter((x): x is string => Boolean(x))
    if (parents.length) setOpen(o => { const n = new Set(o); parents.forEach(p => n.add(p)); return n })
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const els = ids.map(id => document.getElementById(`cmt-${id}`)).filter((x): x is HTMLElement => Boolean(x))
      els[0]?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
      els.forEach(el => el.classList.add('cmt-flash')); setTimeout(() => els.forEach(el => el.classList.remove('cmt-flash')), 2200)
    }))
  }
  const remove = async (c: C) => {
    if (!confirm('Delete this comment?')) return
    const { error } = await supabase.from('comments').delete().eq('id', c.id)
    if (error) return toast(errMsg(error))
    const files = [c.audio_path, c.video_path, c.image_path].filter((x): x is string => Boolean(x))
    if (files.length && c.author === uid) discardUploads('media', files)
    reload()
  }

  // A reply whose comment is on an earlier, unloaded page is shown at the top level so it is never lost.
  const ids = new Set(data.map(c => c.id))
  const roots = sortRoots(data.filter(c => !c.parent_id || !ids.has(c.parent_id)), mode, kind)
  const kids = (id: string) => data.filter(c => c.parent_id === id).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
  const dg = digest(data, postAuthor)
  const found = searching ? searchComments(data, q) : []
  const nameOf = (id: string) => { const c = data.find(x => x.id === id); return c ? (c.profiles.display_name || c.profiles.username) : '' }
  const Item = ({ c: raw, depth }: { c: C; depth: number }) => {
    const c = { ...raw, profiles: live(raw.profiles) }
    const server = myServerKey(c), mine = c.id in mineKey ? mineKey[c.id] : server
    // Everyone's reactions, with mine counted as I have it now.
    const counts = new Map<ReactionKey, number>()
    for (const r of c.rx ?? []) if (r.user_id !== uid) counts.set(r.reaction, (counts.get(r.reaction) ?? 0) + 1)
    if (!c.rx && (c.likes?.[0]?.count ?? 0) - (server ? 1 : 0) > 0) counts.set('heart', (c.likes![0].count) - (server ? 1 : 0))
    if (mine) counts.set(mine, (counts.get(mine) ?? 0) + 1)
    const total = [...counts.values()].reduce((a, b) => a + b, 0)
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
    return (
    <li id={`cmt-${c.id}`} className={`cmt${depth ? ' reply' : ''}${c.highlighted_at ? ' cmt-is-hl' : ''}${c.hidden_at ? ' cmt-is-hid' : ''}${moreOf === c.id || picking === c.id ? ' cmt-up' : ''}`}>
      <Link to={`/app/u/${c.profiles.username}`} aria-label={`${c.profiles.display_name || c.profiles.username} profile`}><Avatar size="sm" path={c.profiles.avatar_path} uid={c.author} name={c.profiles.display_name || c.profiles.username} /></Link>
      <div className="cmt-main">
        <div className="cmt-row">
        <div className={`cmt-bubble${!c.body && !c.image_path && (c.audio_path || c.video_path) && editing !== c.id ? ' note-only' : ''}`}>
          {c.answered_at && <span className="cmt-hl cmt-ans"><CheckCircle2 size={12} aria-hidden /> Marked as an answer by the author</span>}
          {c.highlighted_at && <span className="cmt-hl"><Star size={12} aria-hidden fill="currentColor" /> Highlighted by the author</span>}
          {c.hidden_at && <span className="cmt-hid"><EyeOff size={12} aria-hidden /> Hidden by the author. Only {c.author === uid ? 'you and the author' : isAuthor ? 'you and its writer' : 'the author and its writer'} can see it.</span>}
          <Link to={`/app/u/${c.profiles.username}`} className="cmt-name"><NameTick name={c.profiles.display_name || c.profiles.username} profile={c.profiles} size={14} /></Link>
          {depth === 0 && c.parent_id && <span className="cmt-earlier">Reply to an earlier comment</span>}
          {editing === c.id ? <div className="cmt-edit">
            <textarea className="cmt-input" aria-label="Edit your comment" value={editBody} maxLength={2000} rows={2} autoFocus onChange={e => setEditBody(e.target.value)} />
            <div className="cmt-edit-acts"><button className="btn ghost sm" onClick={() => setEditing(null)}>Cancel</button><button className="btn primary sm" disabled={!editBody.trim()} onClick={() => void saveEdit(c)}>Save</button></div>
          </div> : c.body && <p className="cmt-text"><Words body={c.body} onSeek={onSeek} /></p>}
          {c.image_path && <CommentPicture path={c.image_path} />}
          {c.audio_path && c.audio_ms && <VoiceNote path={c.audio_path} ms={c.audio_ms} />}
          {c.video_path && <VideoNotePlayer path={c.video_path} ms={c.video_ms} />}
        </div>
        </div>
        <div className="cmt-actions">
          <span>{timeAgo(c.created_at)}{c.edited_at ? ' · edited' : ''}{c.author === uid && (c as { moderation_state?: string }).moderation_state === 'pending' ? ' · checking, only you see this' : c.author === uid && (c as { moderation_state?: string }).moderation_state === 'removed' ? ' · removed' : ''}</span>
          <span className="cmt-react-wrap">
            <button className={`cmt-react${mine ? ' on' : ''}`} aria-haspopup="true" aria-expanded={picking === c.id} onClick={() => setPicking(p => (p === c.id ? null : c.id))}>
              {mine ? <><Emoji k={mine} size={15} label="" /> {REACTIONS.find(r => r.key === mine)!.label}</> : <>React</>}
            </button>
            {picking === c.id && (
              <div className="cmt-pick" role="group" aria-label="Choose a reaction">
                {REACTIONS.map(r => <button key={r.key} className={mine === r.key ? 'on' : ''} aria-pressed={mine === r.key} aria-label={r.label} onClick={() => void react(c, r.key)}><Emoji k={r.key} size={26} /></button>)}
              </div>
            )}
          </span>
          {!off && <button onClick={() => { setReplyTo(c); expand() }}>Reply</button>}
          <span className="cmt-more-wrap">
              <button className="cmt-more-btn" aria-label="More actions" aria-expanded={moreOf === c.id} onClick={e => { setMoreDown(e.currentTarget.getBoundingClientRect().top < 300); setMoreOf(m => (m === c.id ? null : c.id)) }}><MoreHorizontal size={16} aria-hidden /></button>
              {moreOf === c.id && <div className={`cmt-menu${moreDown ? ' down' : ''}`} role="group" aria-label="Comment actions">
                {isAuthor && asks && !c.hidden_at && c.author !== uid && <button onClick={() => { setMoreOf(null); void flag(c, 'answer', !c.answered_at) }}>{c.answered_at ? 'Unmark answer' : 'Answer'}</button>}
                {isAuthor && !c.hidden_at && <button onClick={() => { setMoreOf(null); void flag(c, 'highlight', !c.highlighted_at) }}>{c.highlighted_at ? 'Unhighlight' : 'Highlight'}</button>}
                {isAuthor && c.author !== uid && <button onClick={() => { setMoreOf(null); void flag(c, 'hide', !c.hidden_at) }}>{c.hidden_at ? 'Unhide' : 'Hide'}</button>}
                {c.author === uid && c.body && !c.audio_path && !c.video_path && editing !== c.id && <button onClick={() => { setMoreOf(null); setEditing(c.id); setEditBody(c.body) }}>Edit</button>}
                {(c.author === uid || postAuthor === uid) && <button className="danger" onClick={() => { setMoreOf(null); remove(c) }}>Delete</button>}
                {c.author !== uid && <button onClick={() => { setMoreOf(null); setReporting(c.id) }}>Report</button>}
              </div>}
          </span>
          {total > 0 && <span className="cmt-rx" aria-label={`${total} ${total === 1 ? 'reaction' : 'reactions'}: ${top.map(([k, n]) => `${n} ${REACTIONS.find(r => r.key === k)!.label}`).join(', ')}`}>{top.map(([k]) => <Emoji key={k} k={k} size={14} />)}<b>{total}</b></span>}
        </div>
        {(() => {
          const all = kids(c.id); if (!all.length) return null
          const expanded = open.has(c.id) || all.length <= SHOW_REPLIES + 1
          const shown = expanded ? all : all.slice(0, SHOW_REPLIES)
          return <>
            <ul className={`cmt-list nested${depth >= MAX_DEPTH ? ' flat' : ''}`}>{shown.map(k => <Item key={k.id} c={k} depth={Math.min(depth + 1, MAX_DEPTH)} />)}</ul>
            {!expanded && <button className="cmt-more" aria-expanded={false} onClick={() => setOpen(o => new Set(o).add(c.id))}><ChevronDown size={14} aria-hidden /> View {all.length - SHOW_REPLIES} more {all.length - SHOW_REPLIES === 1 ? 'reply' : 'replies'}</button>}
            {open.has(c.id) && all.length > SHOW_REPLIES + 1 && <button className="cmt-more" aria-expanded onClick={() => setOpen(o => { const n = new Set(o); n.delete(c.id); return n })}>Hide replies</button>}
          </>
        })()}
      </div>
    </li>
  ) }

  return (
    <section aria-label="Comments" className={`cmts${dock ? ' dock' : ''}${space ? ' in-space' : ''}`}>
      <div className="cmts-head">
        <h2 className="t-section">Comments{data.length ? ` (${data.length}${hasMore ? '+' : ''})` : ''}</h2>
        <div className="cmts-tools">
          {data.length > 3 && <button className={`icon-btn${searching ? ' on' : ''}`} aria-label="Search comments" aria-pressed={searching} onClick={() => { setSearching(s => !s); setQ('') }}><Search size={18} /></button>}
          {uid && !off && <button className="btn ghost sm" onClick={() => setInviting(true)}><UserPlus size={16} aria-hidden /> Bring people in</button>}
        </div>
      </div>
      {invite && <div className="cmt-invite" role="status">
        <p><b>{invite.inviter?.display_name || invite.inviter?.username || 'A friend'}</b> invited you into this conversation.</p>
        <div><button className="btn ghost sm" onClick={() => void answerInvite(false)}>Not now</button><button className="btn primary sm" onClick={() => void answerInvite(true)}>Join in</button></div>
      </div>}
      {searching && <div className="cmt-search">
        <input className="input" type="search" autoFocus aria-label="Search the comments" placeholder="Search words or names" value={q} onChange={e => setQ(e.target.value)} />
        {q.trim() && <p className="t-meta">{found.length ? `${found.length} ${found.length === 1 ? 'match' : 'matches'}` : 'No matches'} in the {data.length} comments loaded{hasMore ? ' (load earlier comments to search them too)' : ''}</p>}
        {found.length > 0 && <ul className="cmt-found">{found.slice(0, 30).map(c => <li key={c.id}><button onClick={() => jump(c.id)}><b>{c.profiles.display_name || c.profiles.username}</b>{c.parent_id && nameOf(c.parent_id) ? <span className="t-meta"> replying to {nameOf(c.parent_id)}</span> : null}<span className="cmt-found-t">{c.body || (c.audio_path ? 'Voice note' : c.image_path ? 'Picture' : 'Video note')}</span></button></li>)}</ul>}
      </div>}
      {!searching && dg.comments >= 5 && <div className="cmt-digest" aria-label="The conversation so far">
        <p className="t-meta">{dg.people} {dg.people === 1 ? 'person' : 'people'} · {dg.comments} comments{dg.ideas ? ` · ${dg.ideas} ${dg.ideas === 1 ? 'idea' : 'ideas'}` : ''}{dg.authorReplies ? ` · the author replied ${dg.authorReplies} ${dg.authorReplies === 1 ? 'time' : 'times'}` : ''}</p>
        {(dg.highlighted.length > 0 || dg.mostReacted) && <div className="cmt-digest-links">
          {dg.highlighted.map(id => <button key={id} className="chip" onClick={() => jump(id)}><Star size={12} aria-hidden fill="currentColor" /> {nameOf(id)}’s comment</button>)}
          {dg.mostReacted && !dg.highlighted.includes(dg.mostReacted.id) && <button className="chip" onClick={() => jump(dg.mostReacted!.id)}>Most reactions: {nameOf(dg.mostReacted.id)} ({dg.mostReacted.count})</button>}
        </div>}
        {uid && !aiOff && !hl && <button className="cmt-ai-btn" disabled={hlBusy} onClick={() => void askHighlights()}><Sparkles size={14} aria-hidden /> {hlBusy ? 'Reading the comments…' : 'Highlights with VYBE Intelligence'}</button>}
        {hlErr && <p className="t-meta" role="alert">{hlErr}</p>}
        {hl && <div className="cmt-ai" aria-label="AI highlights">
          <p className="cmt-ai-tag"><Sparkles size={12} aria-hidden /> AI highlights{hl.at !== data.length ? ' · from an earlier moment of the conversation' : ''}. They can be wrong: open the comments each point comes from.</p>
          {hl.v.overview && <p className="cmt-ai-o">{hl.v.overview}</p>}
          <ul>{hl.v.points.map((p, i) => {
            const here = p.ids.filter(id => data.some(c => c.id === id))
            return <li key={i}><span>{p.text}</span>{here.length > 0 && <button className="link" onClick={() => jump(here)}>{here.length === 1 ? 'See the comment' : `See ${here.length} comments`}</button>}</li>
          })}</ul>
          <button className="link" onClick={() => setHl(null)}>Hide highlights</button>
        </div>}
      </div>}
      {!searching && data.length > 1 && <div className="cmt-sort">
        <div className="seg" role="radiogroup" aria-label="Order comments">{modes.map(m => <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{sortLabel(m, kind)}</button>)}</div>
        <p className="t-meta">{sortExplain(mode, kind)}</p>
      </div>}
      {hasMore && !loading && <button className="cmt-more cmt-earlier-btn" disabled={loadingMore} onClick={() => void showEarlier()}>{loadingMore ? 'Loading…' : 'Show earlier comments'}</button>}
      {loading && !page ? <Spinner /> : loadError && !page ? <p className="t-support" role="alert">Comments didn’t load. <button className="link" onClick={reload}>Try again</button></p>
        : roots.length === 0 ? <p className="t-support" style={{ padding: '12px 0' }}>No comments yet. Start the conversation.</p>
        : <ul className="cmt-list">{roots.map(c => <Item key={c.id} c={c} depth={0} />)}</ul>}
      {off ? <p className="cmt-off" role="status">The author turned off commenting on this post.</p> : <div className="cmt-composer">
        {audience !== 'everyone' && <p className="cmt-aud t-support">{AUDIENCE_NOTE[audience]}</p>}
        {composing && !body && !replyTo && <div className="cmt-starters" role="group" aria-label="Ways to start a reply">{starters.map(t => <button key={t} type="button" onClick={() => { setBody(t); expand() }}>{t.trim()}</button>)}</div>}
        {!composing ? (
          /* Folded: one quiet row. A tap opens the full composer; voice and video notes start straight from here. */
          <div className="cmt-fold">
            <button type="button" className="cmt-fold-open" onClick={expand} aria-label={body.trim() ? `Continue your draft: ${body.trim()}` : undefined}>   {/* otherwise its name is the words it shows (label in name) */}
              <span className={body.trim() ? 'draft' : ''}>{body.trim() ? body.trim() : replyTo ? `Reply to ${replyTo.profiles.display_name || replyTo.profiles.username}…` : 'Join the conversation…'}</span>
            </button>
            <VoiceRecorder uid={uid!} onSend={sendVoice} disabled={busy} />
            <VideoNoteButton onSend={sendVideo} disabled={busy} />
          </div>
        ) : (
        /* One composed box: what you are doing, the words, then how to add to them (format comes second to writing). */
        <div className="cmt-box" onBlur={e => {
          // Leaving an empty composer folds it again (never while a voice note is being recorded in it).
          const box2 = e.currentTarget
          if (box2.contains(e.relatedTarget as Node | null) || body.trim() || pic || replyTo || box2.querySelector('.voice-rec') || document.querySelector('.vn-sheet')) return
          window.setTimeout(() => { if (!box2.contains(document.activeElement) && !document.querySelector('.vn-sheet')) setComposing(false) }, 120)
        }}>
          {at && found2.length > 0 && <ul className="cmt-mention" role="listbox" aria-label="People to mention">{found2.map(p => (
            <li key={p.id}><button type="button" role="option" aria-selected={false} onMouseDown={e => e.preventDefault()} onClick={() => pickMention(p.username)}>
              <Avatar size="sm" path={p.avatar_path} uid={p.id} name={p.display_name || p.username} /><span className="cmt-mention-n"><b>{p.display_name || p.username}</b><span className="t-meta">@{p.username}</span></span></button></li>))}</ul>}
          {replyTo
            ? <p className="cmt-box-h cmt-replying">Replying to <b>{replyTo.profiles.display_name || replyTo.profiles.username}</b><button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply"><X size={14} /></button></p>
            : <p className="cmt-box-h">Join the conversation<button type="button" className="cmt-fold-btn" onMouseDown={e => e.preventDefault()} onClick={() => setComposing(false)} aria-label="Fold the composer"><ChevronDown size={16} /></button></p>}
          {pic && <div className="cmt-pic-pre"><img src={pic.url} alt="Picture to send" /><button type="button" aria-label="Remove the picture" onClick={() => setPic(null)}><X size={16} /></button></div>}
          <textarea ref={box} className="cmt-input" aria-label="Write a comment" rows={1} value={body} maxLength={2000} placeholder={replyTo ? `Reply to ${replyTo.profiles.display_name || replyTo.profiles.username}…` : KINDS[kind].prompt || 'Share your perspective…'}
            onKeyDown={e => { if (at && found2.length && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); pickMention(found2[0].username) } else if (at && e.key === 'Escape') { e.stopPropagation(); setAt(null) } }}
            onBlur={() => window.setTimeout(() => setAt(null), 150)}
            onChange={e => { setBody(e.target.value); setAt(mentionAt(e.target.value, e.target.selectionStart ?? e.target.value.length)); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px` }} />
          <div className="cmt-tools">
            <button type="button" className="icon-btn cmt-tool" aria-label="Add a photo or GIF" title="Add a photo or GIF" disabled={busy} onClick={() => picInput.current?.click()}><ImagePlus size={20} /></button>
            <input ref={picInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={e => { choosePic(e.target.files?.[0]); e.target.value = '' }} />
            <VoiceRecorder uid={uid!} onSend={sendVoice} disabled={busy} />
            <VideoNoteButton onSend={sendVideo} disabled={busy} />
            <button type="button" className="icon-btn cmt-tool" aria-label="Mention someone" title="Mention someone" disabled={busy} onMouseDown={e => e.preventDefault()} onClick={startMention}><AtSign size={20} /></button>
            {body.trim().length > 3 && <WriteHelp value={body} onChange={setBody} context="comment" max={2000} compact />}
            {extraTools}
            <span className="grow" />
            <button className="cmt-send" aria-label="Post reply" onMouseDown={e => e.preventDefault()}   /* keeps the keyboard up: on a phone, losing it moved the button out from under the tap */ disabled={busy || (!body.trim() && !pic)} onClick={send}>{busy ? 'Sending…' : 'Reply'}</button>
          </div>
        </div>
        )}
      </div>}
      {inviting && <InviteSheet postId={postId} body={postBody} planId={planId} onClose={() => setInviting(false)} />}
      {reporting && <ReportSheet target={{ type: 'comment', id: reporting }} onClose={() => setReporting(null)} />}
    </section>
  )
}

/** A comment's words with @mentions as links to the person and, in a video's conversation, times that jump the video there. */
export function Words({ body, onSeek }: { body: string; onSeek?: (s: number) => void }) {
  return <>{pieces(body).map((p, i) => p.t === 'mention' ? <Link key={i} className="cmt-at" to={`/app/u/${p.user}`}>{p.v}</Link>
    : p.t === 'time' && onSeek ? <button key={i} type="button" className="cmt-time" aria-label={`Play from ${p.v}`} onClick={() => onSeek(p.s)}>{p.v}</button>
    : <span key={i}>{p.v}</span>)}</>
}

/** A comment's picture or GIF, at most a phone-screen tall; a tap opens it full screen. */
function CommentPicture({ path }: { path: string }) {
  const url = useSigned(path)
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="cmt-pic" aria-label="Open the picture" onClick={() => setOpen(true)}>{url ? <img src={url} alt="" loading="lazy" decoding="async" /> : <span className="cmt-pic-ph" />}</button>
    {open && <MediaViewer paths={[path]} start={0} onClose={() => setOpen(false)} />}
  </>
}

/**
 * Bring the right people in: three separate actions. Invite to the conversation (update 111: each friend with their real
 * state and the true reason they are suggested; nothing is sent until "Invite" and the count shown is the server's),
 * Invite to the plan (the plan's own invite flow), and Share (the system share sheet or a copied link).
 * On a server without update 111 it falls back to the plain friends list (update 95).
 */
function InviteSheet({ postId, body, planId, onClose }: { postId: string; body: string; planId: string | null; onClose: () => void }) {
  const { uid } = useAuth()
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const { data, loading, error, reload } = useAsync(async (): Promise<{ rich: boolean; list: Person[] }> => {
    const rich = await conversationPeople(postId, q)
    if (rich) return { rich: true, list: rich }
    const plain = await friendsList(uid!, { q, limit: 50 })
    return { rich: false, list: plain.map((f: Friend) => ({ id: f.id, username: f.username, display_name: f.display_name, avatar_path: f.avatar_path, state: 'available' as const, invite_id: null, reason: '' })) }
  }, [q])
  const [busy, submit] = useSubmit()
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else if (n.size < 20) n.add(id); return n })
  const send = () => submit(async () => {
    const { data: n, error } = await supabase.rpc('discussion_invite', { p_post: postId, p_users: [...picked] })
    if (error) return toast(isMissingSchema(error) ? 'This needs the latest VYBE update on the server.' : errMsg(error))
    const sent = Number(n) || 0
    toast(sent === picked.size ? `Invited ${sent} ${sent === 1 ? 'person' : 'people'}` : sent ? `Invited ${sent} of ${picked.size}. The others can’t be invited right now.` : 'Nobody was invited: they can’t see this post, or were already invited.')
    setPicked(new Set())
    if (data?.rich) reload(); else onClose()
  })
  const cancel = (p: Person) => submit(async () => {
    try { const s = await cancelInvite(p.invite_id!); toast(s === 'cancelled' ? `Invitation to ${personName(p)} cancelled` : `That invitation is already ${s}.`); reload() }
    catch (e) { toast(errMsg(e)) }
  })
  const share = async () => { onClose(); const r = await sharePost(postId, body.slice(0, 120)); if (r === 'copied') toast('Link copied') }
  return (
    <Sheet title="Bring people in" onClose={onClose}>
      <div className="inv-acts">
        <button className="btn sm" onClick={() => void share()}><Share2 size={16} aria-hidden /> Share</button>
        {planId && <Link className="btn sm" to={`/app/plans/${planId}`}><CalendarDays size={16} aria-hidden /> Invite to the plan</Link>}
      </div>
      <h3 className="t-section">Invite to this conversation</h3>
      <p className="t-support">Friends who can see the post get one notification that brings them here. Joining gives them no extra access.</p>
      <input className="input" type="search" aria-label="Search friends" placeholder="Search friends" value={q} onChange={e => setQ(e.target.value)} />
      {loading ? <Spinner /> : error ? <p className="t-support" role="alert">{error}</p> : !data?.list.length ? <p className="t-support">{q ? 'No friends match.' : 'Add friends to invite them into conversations.'}</p> : (
        <ul className="inv-list">{data.list.map(p => {
          const can = invitable(p.state)
          const label = STATE_LABEL[p.state]
          return (
            <li key={p.id} className={can ? '' : 'inv-off'}>
              <label>
                <input type="checkbox" disabled={!can} checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                <Avatar size="sm" path={p.avatar_path} uid={p.id} name={personName(p)} />
                <span className="inv-who"><span>{personName(p)}</span>{(label || p.reason) && <span className="t-meta">{label && p.state !== 'participating' ? label : p.reason}</span>}</span>
              </label>
              {p.state === 'pending' && p.invite_id && <button className="btn ghost sm" disabled={busy} onClick={() => cancel(p)}>Cancel</button>}
            </li>
          )
        })}</ul>
      )}
      <button className="btn primary block" disabled={busy || !picked.size} onClick={send}>{picked.size ? `Invite ${picked.size}` : 'Choose people to invite'}</button>
    </Sheet>
  )
}
