import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Clock3, GitBranch, Hourglass, ListOrdered, Bell } from 'lucide-react'
import { Sheet, errMsg, toast } from '../ui'
import { compactNumber } from '../lib/social'
import { fetchPosts } from '../lib/posts'
import type { Post } from '../lib/types'
import { REACTIONS, chain, followStory, reactionOf, setAnswer, timeLeft, vote, POLL_KINDS, type Extras, type PollState, type ReactionKind } from '../lib/postExtras'

/** A poll, VYBE Choose, prediction or quiz inside a post. Results show once you've voted, it has closed, or it's yours. */
export function PollBox({ postId, poll, mine }: { postId: string; poll: PollState; mine: boolean }) {
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<number | null>(null)
  const show = poll.counts !== undefined
  const total = poll.counts?.reduce((a, b) => a + b, 0) ?? 0
  const canVote = !mine && !poll.closed && poll.mine === undefined && poll.ready
  const doVote = async (i: number) => {
    if (!canVote || busy) return
    setBusy(true)
    try { await vote(postId, i) } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const reveal = async () => {
    if (pick === null) return
    setBusy(true)
    try { await setAnswer(postId, pick); toast(poll.kind === 'quiz' ? 'Answer saved. People can play now.' : 'Outcome revealed to everyone who predicted.') } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const needsAnswer = mine && poll.answer === undefined && (poll.kind === 'quiz' || (poll.kind === 'prediction' && poll.closed))
  return (
    <section className="pollx" aria-label={POLL_KINDS[poll.kind].label}>
      <p className="pollx-k">{POLL_KINDS[poll.kind].label}</p>
      <p className="pollx-q">{poll.question}</p>
      <ul className="pollx-opts">
        {poll.options.map((o, i) => {
          const n = poll.counts?.[i] ?? 0, pct = total ? Math.round((n / total) * 100) : 0
          const right = poll.answer === i, chosen = poll.mine === i
          return (
            <li key={i}>
              <button className={`pollx-opt${chosen ? ' mine' : ''}${right ? ' right' : ''}`} disabled={!canVote || busy} aria-pressed={chosen}
                onClick={() => void doVote(i)} aria-label={show ? `${o}, ${pct}%` : o}>
                {show && <i style={{ width: `${pct}%` }} aria-hidden />}
                <span className="grow">{o}</span>
                {right && <Check size={16} aria-label="Correct answer" />}
                {show && <b>{pct}%</b>}
              </button>
            </li>)
        })}
      </ul>
      <p className="t-meta pollx-meta">
        {compactNumber(poll.voters)} {poll.voters === 1 ? 'vote' : 'votes'} · {poll.closed ? 'Closed' : timeLeft(poll.closes_at)}
        {!poll.ready && !mine && ' · Not open yet'}
        {canVote && ' · Results show after you vote'}
      </p>
      {needsAnswer && (
        <div className="pollx-answer">
          <label className="t-meta" htmlFor={`ans-${postId}`}>{poll.kind === 'quiz' ? 'Pick the right answer so people can play' : 'It has closed: reveal what happened'}</label>
          <div className="row" style={{ gap: 8 }}>
            <select id={`ans-${postId}`} className="input" value={pick ?? ''} onChange={e => setPick(e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">Choose…</option>
              {poll.options.map((o, i) => <option key={i} value={i}>{o}</option>)}
            </select>
            <button className="btn sm primary" disabled={pick === null || busy} onClick={() => void reveal()}>{poll.kind === 'quiz' ? 'Save answer' : 'Reveal'}</button>
          </div>
        </div>
      )}
    </section>
  )
}

/** "Inspired by @name" on a ripple, or "Update 2 to …" on an update. */
export function PostLinks({ x }: { x: Extras }) {
  return <>
    {x.ripple_of && ('unavailable' in x.ripple_of
      ? <p className="postx-link"><GitBranch size={14} aria-hidden /> Inspired by a post that’s no longer available</p>
      : <p className="postx-link"><GitBranch size={14} aria-hidden /> Inspired by <Link to={`/app/posts/${x.ripple_of.id}`}>{x.ripple_of.display_name || `@${x.ripple_of.username}`}</Link></p>)}
    {x.follow_up_of && (
      <p className="postx-link"><ListOrdered size={14} aria-hidden /> Update {x.follow_up_of.number}{x.follow_up_of.available
        ? <> to <Link to={`/app/posts/${x.follow_up_of.id}`}>{x.follow_up_of.excerpt || 'the original post'}</Link></>
        : ' to a post you can’t see'}</p>)}
    {x.release_at && <p className="postx-link capsule"><Hourglass size={14} aria-hidden /> Time capsule · opens {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(x.release_at))}. Only you can see it until then.</p>}
  </>
}

/** Ripples and updates of a post, and following its story. */
export function StoryRow({ postId, x, uid, mine }: { postId: string; x: Extras; uid: string | null; mine: boolean }) {
  const [list, setList] = useState<'ripples' | 'updates' | null>(null)
  const canFollow = !mine && uid && !x.follow_up_of && x.following !== undefined
  if (!x.ripples && !x.updates && !canFollow) return null
  const toggle = async () => { try { await followStory(uid!, postId, !x.following); toast(x.following ? 'You’ll stop hearing about this story.' : 'Following. You’ll hear when there’s an update.') } catch (e) { toast(errMsg(e)) } }
  return <>
    <div className="postx-story">
      {!!x.updates && <button className="postx-pill" onClick={() => setList('updates')}><ListOrdered size={14} aria-hidden /> {x.updates} {x.updates === 1 ? 'update' : 'updates'}</button>}
      {!!x.ripples && <button className="postx-pill" onClick={() => setList('ripples')}><GitBranch size={14} aria-hidden /> {x.ripples} {x.ripples === 1 ? 'ripple' : 'ripples'}</button>}
      {canFollow && <button className="postx-pill" aria-pressed={x.following} onClick={() => void toggle()}>{x.following ? <><Check size={14} aria-hidden /> Following story</> : <><Bell size={14} aria-hidden /> Follow story</>}</button>}
    </div>
    {list && <ChainSheet postId={postId} kind={list} onClose={() => setList(null)} uid={uid} />}
  </>
}

function ChainSheet({ postId, kind, onClose, uid }: { postId: string; kind: 'ripples' | 'updates'; onClose: () => void; uid: string | null }) {
  const [posts, setPosts] = useState<Post[] | null>(null)
  useEffect(() => {
    let on = true
    chain(postId, kind).then(ids => (ids.length && uid ? fetchPosts({ uid, ids }) : [])).then(p => { if (on) setPosts(p) }, e => { if (on) { setPosts([]); toast(errMsg(e)) } })
    return () => { on = false }
  }, [postId, kind, uid])
  return (
    <Sheet title={kind === 'updates' ? 'Updates to this story' : 'Ripples of this post'} onClose={onClose}>
      {!posts ? <p className="t-support">Loading…</p> : !posts.length ? <p className="t-support">Nothing to show yet.</p> : (
        <ul className="postx-chain">
          {posts.map((p, i) => (
            <li key={p.id}><Link to={`/app/posts/${p.id}`} onClick={onClose}>
              <span className="t-meta">{kind === 'updates' ? `Update ${i + 1}` : `${p.profiles.display_name || '@' + p.profiles.username}`} · <Clock3 size={11} aria-hidden /> {new Date(p.created_at).toLocaleDateString()}</span>
              <span className="clamp-2">{p.body || (p.media_path || p.post_media?.length ? 'Photo or video' : 'Poll')}</span>
            </Link></li>))}
        </ul>)}
    </Sheet>
  )
}

/** The Reaction Spectrum: one reaction per person, chosen from a wider range than a like. */
export function ReactionSheet({ current, onPick, onClose }: { current: ReactionKind | null; onPick: (k: ReactionKind | null) => void; onClose: () => void }) {
  return (
    <Sheet title="React" onClose={onClose}>
      <div className="reactx-grid" role="group" aria-label="Reactions">
        {REACTIONS.map(([k, emoji, label]) => (
          <button key={k} className={`reactx${current === k ? ' on' : ''}`} aria-pressed={current === k} onClick={() => onPick(current === k ? null : k)}>
            <span aria-hidden>{emoji}</span><small>{label}</small>
          </button>))}
      </div>
    </Sheet>
  )
}
/** The top reactions under a post, e.g. "💡 3 · ❤️ 2". */
export function ReactionSummary({ counts, hidden }: { counts?: Extras['reactions']; hidden: boolean }) {
  if (!counts || hidden) return null
  const top = Object.entries(counts).filter(([, n]) => (n ?? 0) > 0).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0)).slice(0, 3)
  if (top.length < 2 && (top[0]?.[0] ?? 'like') === 'like') return null       // a plain like count is already on the heart
  return <p className="reactx-sum" aria-label="Reactions">{top.map(([k, n]) => <span key={k}>{reactionOf(k)?.[1]} {compactNumber(n ?? 0)}</span>)}</p>
}
