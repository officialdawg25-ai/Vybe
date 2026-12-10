import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Clock3, GitBranch, Hourglass, ListOrdered, Bell, Lightbulb, ThumbsUp, Target, Users, ImagePlus, Briefcase, Trophy } from 'lucide-react'
import { Avatar, Sheet, errMsg, toast } from '../ui'
import { compactNumber } from '../lib/social'
import { fetchPosts, friendIds } from '../lib/posts'
import { supabase } from '../lib/supabase'
import { uploadMedia, validateMedia } from '../lib/media'
import type { Post } from '../lib/types'
import { REACTIONS, addIdea, chain, chooseIdea, collab, collaborators, followStory, friendsText, goalText, postIdeas, reactionOf, setAnswer, timeLeft, vote, voteIdea, POLL_KINDS, type Extras, type Goal, type Idea, type PollState, type ReactionKind } from '../lib/postExtras'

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
    {x.collaborators && x.collaborators.length > 0 && <p className="postx-link"><Users size={14} aria-hidden /> With {x.collaborators.map((c, i) => <span key={c.id}>{i > 0 && (i === x.collaborators!.length - 1 ? ' and ' : ', ')}<Link to={`/app/u/${c.username}`}>{c.display_name || `@${c.username}`}</Link></span>)}</p>}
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
export function ReactionSheet({ current, onPick, onClose, first = [] }: { current: ReactionKind | null; onPick: (k: ReactionKind | null) => void; onClose: () => void; first?: readonly ReactionKind[] }) {
  const ordered = [...REACTIONS].sort((a, b) => (first.indexOf(a[0]) + 1 || 99) - (first.indexOf(b[0]) + 1 || 99))
  return (
    <Sheet title="React" onClose={onClose}>
      <div className="reactx-grid" role="group" aria-label="Reactions">
        {ordered.map(([k, emoji, label]) => (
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

// ---------------------------------------------------------------- migration 80
/** Friends who reacted, added an idea or rippled (only friends who share their activity; never members under 18). */
export function FriendsLine({ x }: { x: Extras }) {
  if (!x.friends?.people.length) return null
  return (
    <p className="postx-friends">
      <span className="postx-faces" aria-hidden>{x.friends.people.slice(0, 3).map(p => <Avatar key={p.id} size="sm" path={p.avatar_path} uid={p.id} name={p.display_name || p.username} />)}</span>
      <span>{friendsText(x.friends)}</span>
    </p>
  )
}

/** A goal counted by the server from real, distinct, published records. */
export function GoalBar({ goal }: { goal: Goal }) {
  const pct = Math.min(100, Math.round((Math.min(goal.count, goal.target) / goal.target) * 100))
  return (
    <div className={`postx-goal${goal.reached_at ? ' done' : ''}`}>
      <p className="postx-goal-t"><Target size={14} aria-hidden /> {goalText(goal)}</p>
      <div className="postx-goal-bar" role="progressbar" aria-label="Goal progress" aria-valuemin={0} aria-valuemax={goal.target} aria-valuenow={Math.min(goal.count, goal.target)}><span style={{ width: `${pct}%` }} /></div>
    </div>
  )
}

/** A post that asks for ideas: the leading ideas, a vote on each, adding yours, and the author's pick. */
export function IdeasBox({ postId, x, uid, mine }: { postId: string; x: Extras; uid: string | null; mine: boolean }) {
  const [ideas, setIdeas] = useState<Idea[] | null>(null)
  const [all, setAll] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const info = x.ideas!
  const load = () => postIdeas(postId).then(setIdeas, () => setIdeas([]))
  useEffect(() => { void load() }, [postId, info.count, info.chosen]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggleVote = async (i: Idea) => {
    if (!uid || i.author.id === uid) return
    setIdeas(l => l?.map(y => (y.id === i.id ? { ...y, mine_voted: !i.mine_voted, votes: y.votes + (i.mine_voted ? -1 : 1) } : y)) ?? null)
    try { await voteIdea(uid, i.id, !i.mine_voted) } catch (e) { toast(errMsg(e)); void load() }
  }
  const send = async () => {
    if (!uid || text.trim().length < 2) return
    setBusy(true)
    try { await addIdea(uid, postId, text); setText(''); toast('Idea added. It shows once it has been checked.'); void load() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const pick = async (i: Idea) => {
    if (!confirm(`Choose “${i.body.slice(0, 80)}”? Ideas close, and everyone who took part is told.`)) return
    try { await chooseIdea(postId, i.id); toast('Chosen. Everyone who took part has been told.') } catch (e) { toast(errMsg(e)) }
  }
  const row = (i: Idea) => (
    <li key={i.id} className={`ideax-row${i.chosen ? ' chosen' : ''}`}>
      <span className="grow"><span className="ideax-body">{i.chosen && <Check size={14} aria-hidden />} {i.body}</span>
        <span className="t-meta"> · {i.author.display_name || `@${i.author.username}`}{i.pending ? ' · being checked' : ''}</span></span>
      <button className="ideax-vote" aria-pressed={i.mine_voted} disabled={!uid || i.author.id === uid || i.pending} aria-label={`${i.mine_voted ? 'Remove your vote for' : 'Vote for'} ${i.body.slice(0, 40)}, ${i.votes} votes`} onClick={() => void toggleVote(i)}><ThumbsUp size={14} aria-hidden /> {i.votes}</button>
      {mine && info.open && !i.pending && <button className="btn sm" onClick={() => void pick(i)}>Choose</button>}
    </li>
  )
  const shown = (ideas ?? []).slice(0, 3)
  return (
    <section className="ideax" aria-label="Ideas">
      <p className="ideax-h"><Lightbulb size={16} aria-hidden /> {info.chosen ? 'An idea was chosen' : mine ? 'You asked for ideas' : 'Asking for ideas'}<span className="t-meta"> · {info.count} {info.count === 1 ? 'idea' : 'ideas'}</span></p>
      {shown.length > 0 && <ul className="ideax-list">{shown.map(row)}</ul>}
      {(ideas?.length ?? 0) > 3 && <button className="btn sm" onClick={() => setAll(true)}>See all {ideas!.length} ideas</button>}
      {info.open && uid && !mine && (
        <div className="row" style={{ gap: 6 }}>
          <input className="input grow" aria-label="Your idea" placeholder="Add your idea" maxLength={300} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void send() }} />
          <button className="btn sm primary" disabled={busy || text.trim().length < 2} onClick={() => void send()}>Add</button>
        </div>
      )}
      {all && <Sheet title="Ideas" onClose={() => setAll(false)}><ul className="ideax-list">{(ideas ?? []).map(row)}</ul></Sheet>}
    </section>
  )
}

/** An invitation to collaborate on a post. */
export function CollabInvite({ postId }: { postId: string }) {
  const [busy, setBusy] = useState(false)
  const act = async (a: 'accept' | 'decline') => {
    setBusy(true)
    try { await collab(a, postId); toast(a === 'accept' ? 'You’re a collaborator. You can add photos from the post’s menu.' : 'Invitation declined.') } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="postx-invite" role="group" aria-label="Collaboration invitation">
      <span className="grow"><Users size={14} aria-hidden /> You’re invited to collaborate on this post</span>
      <button className="btn sm primary" disabled={busy} onClick={() => void act('accept')}>Accept</button>
      <button className="btn sm" disabled={busy} onClick={() => void act('decline')}>Decline</button>
    </div>
  )
}

type Friend = { id: string; username: string; display_name: string | null; avatar_path: string | null }
/** The author invites or removes friends; an accepted collaborator adds a photo or leaves. */
export function CollabSheet({ postId, uid, mine, x, onClose }: { postId: string; uid: string; mine: boolean; x: Extras; onClose: () => void }) {
  const [friends, setFriends] = useState<Friend[] | null>(null)
  const [state, setState] = useState<Record<string, 'invited' | 'accepted'>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!mine) return
    void (async () => {
      try {
        const [ids, cur] = await Promise.all([friendIds(uid), collaborators(postId)])
        setState(Object.fromEntries(cur.map(c => [c.user_id, c.status])))
        if (!ids.length) { setFriends([]); return }
        const { data } = await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', ids.slice(0, 200))
        setFriends((data ?? []) as Friend[])
      } catch (e) { toast(errMsg(e)); setFriends([]) }
    })()
  }, [mine, uid, postId])
  const invite = async (f: Friend) => {
    setBusy(true)
    try {
      if (state[f.id]) { await collab('remove', postId, f.id); setState(s => { const n = { ...s }; delete n[f.id]; return n }) }
      else { await collab('invite', postId, f.id); setState(s => ({ ...s, [f.id]: 'invited' })) }
    } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const addPhoto = async (file: File | undefined) => {
    if (!file) return
    const v = validateMedia(file)
    if (!v.ok || v.type !== 'image') { toast(v.ok ? 'Collaborators can add photos.' : v.error); return }
    setBusy(true)
    try {
      const { path } = await uploadMedia(uid, file)
      const used = new Set(((await supabase.from('post_media').select('sort').eq('post_id', postId)).data ?? []).map(r => (r as { sort: number }).sort))
      const sort = [...Array(10).keys()].find(i => !used.has(i))
      if (sort === undefined) { toast('This post already has 10 photos and videos.'); return }
      const { error } = await supabase.from('post_media').insert({ post_id: postId, sort, path, type: 'image' })
      if (error) throw error
      toast('Photo added. The post is checked again before it shows.'); onClose()
    } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const leave = async () => {
    if (!confirm('Leave this collaboration? Photos you added are removed from the post.')) return
    try { await collab('leave', postId); toast('You left the collaboration.'); onClose() } catch (e) { toast(errMsg(e)) }
  }
  return (
    <Sheet title={mine ? 'Collaborators' : 'Collaboration'} onClose={onClose}>
      {mine ? (
        <div className="stack" style={{ gap: 8 }}>
          <p className="t-meta">Invite up to 5 friends. Collaborators are shown on the post and can add photos, which are checked before they show. You can remove anyone; what they added goes with them.</p>
          {friends === null ? <p className="t-meta">Loading…</p> : !friends.length ? <p className="t-meta">Add friends first to invite them.</p> : (
            <ul className="stack" style={{ gap: 6 }}>{friends.map(f => (
              <li key={f.id} className="row" style={{ gap: 8 }}>
                <Avatar size="sm" path={f.avatar_path} uid={f.id} name={f.display_name || f.username} />
                <span className="grow">{f.display_name || f.username}{state[f.id] === 'invited' ? <span className="t-meta"> · invited</span> : state[f.id] === 'accepted' ? <span className="t-meta"> · collaborating</span> : null}</span>
                <button className="btn sm" disabled={busy} onClick={() => void invite(f)}>{state[f.id] ? 'Remove' : 'Invite'}</button>
              </li>))}</ul>
          )}
        </div>
      ) : x.my_collab === 'accepted' ? (
        <div className="stack" style={{ gap: 8 }}>
          <label className={`btn${busy ? ' disabled' : ''}`}><ImagePlus size={18} aria-hidden /> Add a photo
            <input type="file" accept="image/*" hidden disabled={busy} onChange={e => void addPhoto(e.target.files?.[0])} /></label>
          <button className="btn" onClick={() => void leave()}>Leave collaboration</button>
        </div>
      ) : <p className="t-meta">You’re not collaborating on this post.</p>}
    </Sheet>
  )
}

const OPP_KIND: Record<string, string> = { gig: 'Gig', collaboration: 'Collaboration', casting: 'Casting', commission: 'Commission', job: 'Job', open_call: 'Open call' }

/** What the post lets you do: apply to the opportunity it shares, or join the challenge it is an entry in (migration 82). */
export function ActionLinks({ x, mine }: { x: Extras; mine: boolean }) {
  const o = x.opportunity, c = x.challenge
  if (!o && !c) return null
  return (
    <div className="postx-actions">
      {o && (
        <Link to={`/app/discover/opportunities/${o.id}`} className="postx-opp">
          <Briefcase size={20} aria-hidden />
          <span className="grow"><span className="t-meta">{OPP_KIND[o.kind] ?? 'Opportunity'}{o.org ? ` · ${o.org}` : ''}{o.open && o.deadline ? ` · closes ${new Date(o.deadline).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}</span><b>{o.title}</b></span>
          <span className={`btn sm${o.open && !o.applied && !mine ? ' primary' : ''}`}>{mine ? 'View' : o.applied ? 'Applied' : o.open ? 'Apply' : 'Closed'}</span>
        </Link>
      )}
      {c && (
        <Link to={`/app/communities/${c.community_id}?tab=together&part=challenges`} className="postx-challenge">
          <Trophy size={16} aria-hidden />
          <span>{c.winner ? 'Winner' : 'Entry'} in <b>{c.title}</b> · {compactNumber(c.entries)} {c.entries === 1 ? 'entry' : 'entries'}{c.open ? ' · Join in' : ' · Ended'}</span>
        </Link>
      )}
    </div>
  )
}
