import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, CalendarDays, Users, Briefcase, Store, ChevronDown } from 'lucide-react'
import type { Post } from '../lib/types'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { useBackClose } from '../lib/backClose'
import { classify, KINDS, KIND_ORDER, type ConvoKind } from '../lib/conversation'
import { isMissingSchema } from '../lib/tickets'
import { Avatar, errMsg, toast, useSigned } from '../ui'
import { Comments, type CommentAudience } from './Comments'

type SpacePost = Post & { opportunity_id?: string | null; ask_ideas?: boolean | null; goal?: unknown; space_id?: string | null }

/** A small picture of the post for the header: its first photo, or a video's poster. */
function thumbOf(p: SpacePost): string | null {
  const m = [...(p.post_media ?? [])].sort((a, b) => a.sort - b.sort)[0]
  if (m) return m.type === 'image' ? (m.display_path || m.path) : (m.poster_path ?? null)
  return p.media_type === 'image' ? p.media_path : null
}

/**
 * The Conversation Space: a post's comments as a near full-screen layer over whatever was open (the feed keeps its place
 * underneath because nothing navigates). A compact header keeps the post in view; the main navigation is hidden while it is
 * open. It closes with the back arrow, Escape, the Android back button or browser back (one history entry, lib/backClose),
 * or a swipe down on the header. On wide screens the post sits beside the conversation instead of above it.
 */
export default function ConversationSpace({ post: initial, onClose, onChange }: { post: SpacePost; onClose: () => void; onChange?: (p: Post) => void }) {
  const { uid } = useAuth()
  const [post, setPost] = useState(initial)
  const close = useBackClose(onClose)
  const panel = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState(0)
  const start = useRef<number | null>(null)
  const [choosing, setChoosing] = useState(false)
  const mine = Boolean(uid) && post.author === uid
  const c = classify(post)
  const thumb = useSigned(thumbOf(post))
  const author = post.profiles
  const name = post.org ? post.org.name : (author.display_name || author.username)

  // Hide the main navigation and keep the page underneath still; follow the on-screen keyboard (visual viewport).
  useEffect(() => {
    const html = document.documentElement
    html.classList.add('cs-open')
    const vv = window.visualViewport
    const fit = () => { if (vv && panel.current) panel.current.style.setProperty('--cs-h', `${Math.round(vv.height)}px`) }
    fit(); vv?.addEventListener('resize', fit)
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.sheet-backdrop')) close() }
    document.addEventListener('keydown', esc)
    panel.current?.focus()
    return () => { html.classList.remove('cs-open'); vv?.removeEventListener('resize', fit); document.removeEventListener('keydown', esc) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setKind = async (k: ConvoKind | null) => {
    setChoosing(false)
    const before = post.conversation_kind ?? null
    setPost(p => ({ ...p, conversation_kind: k }))
    const { error } = await supabase.from('posts').update({ conversation_kind: k }).eq('id', post.id).eq('author', uid!)
    if (error) { setPost(p => ({ ...p, conversation_kind: before })); return toast(isMissingSchema(error) ? 'This needs the latest VYBE update on the server.' : errMsg(error)) }
    onChange?.({ ...post, conversation_kind: k })
    toast(k ? `Marked as ${KINDS[k].label}` : 'VYBE will work it out from the post')
  }

  const setAiOff = async (off: boolean) => {
    const before = Boolean(post.ai_summary_off)
    setPost(p => ({ ...p, ai_summary_off: off }))
    const { error } = await supabase.from('posts').update({ ai_summary_off: off }).eq('id', post.id).eq('author', uid!)
    if (error) { setPost(p => ({ ...p, ai_summary_off: before })); return toast(isMissingSchema(error) ? 'This needs the latest VYBE update on the server.' : errMsg(error)) }
    onChange?.({ ...post, ai_summary_off: off })
    toast(off ? 'AI highlights are off for this post' : 'AI highlights are allowed on this post')
  }

  const steps: { to: string; label: string; icon: typeof Users }[] = []
  if (post.event_id) steps.push({ to: `/app/plans/${post.event_id}`, label: 'Open the plan', icon: CalendarDays })
  if (post.community_id) steps.push({ to: `/app/communities/${post.community_id}`, label: 'Open the community', icon: Users })
  if (post.opportunity_id) steps.push({ to: `/app/discover/opportunities/${post.opportunity_id}`, label: 'See the opportunity', icon: Briefcase })
  if (post.org) steps.push({ to: `/app/pages/${post.org.slug}`, label: `Visit ${post.org.name}`, icon: Store })

  return (
    <div className="cs-backdrop" onMouseDown={e => e.target === e.currentTarget && close()}>
      <div ref={panel} className="cs" role="dialog" aria-modal="true" aria-label={`Conversation on ${name}’s post`} tabIndex={-1}
        style={drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}>
        <header className="cs-head"
          onPointerDown={e => { if (e.pointerType === 'mouse' || (e.target as HTMLElement).closest('button, a')) return; start.current = e.clientY }}
          onPointerMove={e => { if (start.current != null) setDrag(Math.max(0, e.clientY - start.current)) }}
          onPointerUp={() => { if (start.current != null) { start.current = null; if (drag > 110) close(); else setDrag(0) } }}
          onPointerCancel={() => { start.current = null; setDrag(0) }}>
          <span className="cs-grab" aria-hidden />
          <button className="icon-btn" aria-label="Close the conversation" onClick={close}><ArrowLeft size={22} /></button>
          <div className="cs-ctx">
            <Avatar size="sm" path={post.org ? null : author.avatar_path} uid={post.author} name={name} />
            <span className="cs-ctx-t"><b>{name}</b><span>{post.body?.trim() ? post.body.trim().slice(0, 120) : post.media_type === 'video' ? 'Video' : post.media_type ? 'Photo' : 'Post'}</span></span>
            {thumb && <img className="cs-thumb" src={thumb} alt="" />}
          </div>
        </header>
        <div className="cs-kind">
          {mine ? (
            <button className="chip" aria-expanded={choosing} onClick={() => setChoosing(x => !x)}>{KINDS[c.kind].label} <ChevronDown size={14} aria-hidden /></button>
          ) : c.kind !== 'general' && <span className="chip static">{KINDS[c.kind].label}</span>}
          {c.why && <span className="t-meta">{c.source === 'wording' ? `A guess: ${c.why.charAt(0).toLowerCase()}${c.why.slice(1)}` : c.why}{mine && c.source !== 'creator' ? '. Tap to change.' : ''}</span>}
          {/* replace: the layer's own history entry becomes the new page, so Back returns to where the conversation was opened. */}
          {steps.map(s => <Link key={s.to} className="chip" to={s.to} replace><s.icon size={14} aria-hidden /> {s.label}</Link>)}
        </div>
        {choosing && <div className="cs-kinds" role="group" aria-label="What kind of conversation is this?">
          {KIND_ORDER.map(k => <button key={k} className={`chip${post.conversation_kind === k ? ' on' : ''}`} aria-pressed={post.conversation_kind === k} onClick={() => void setKind(k)}>{KINDS[k].label}</button>)}
          {post.conversation_kind && <button className="chip" onClick={() => void setKind(null)}>Let VYBE decide</button>}
          {/* The author's control over AI highlights on their post (update 112). */}
          <label className="cs-ai-switch"><input type="checkbox" checked={!post.ai_summary_off} onChange={e => void setAiOff(!e.target.checked)} /> Allow AI highlights of this conversation</label>
        </div>}
        {/* Wide screens: the post itself beside the conversation. */}
        <aside className="cs-post" aria-label="The post">
          <div className="cs-post-by"><Avatar path={post.org ? null : author.avatar_path} uid={post.author} name={name} /><b>{name}</b></div>
          {post.body?.trim() && <p className="cs-post-t">{post.body.trim()}</p>}
          {thumb && <img className="cs-post-img" src={thumb} alt="" />}
        </aside>
        <div className="cs-body">
          <Comments postId={post.id} postAuthor={post.author} space autoFocus
            off={Boolean(post.comments_off)} body={post.body} event={Boolean(post.event_id)}
            audience={(post.comment_audience as CommentAudience | undefined) ?? 'everyone'} kind={c.kind} planId={post.event_id} aiOff={Boolean(post.ai_summary_off)} />
        </div>
      </div>
    </div>
  )
}
