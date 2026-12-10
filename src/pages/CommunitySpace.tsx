import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Archive, ChevronLeft, Lock, Pin, PinOff, Radio, Settings2, UserPlus } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { fetchPosts } from '../lib/posts'
import {
  SPACE_ROLES, archiveSpace, deleteSpace, kindLabel, markRead, members as listMembers, needsUpdate, personName, pin, setSpaceMember, space, startRoom,
  type Member, type Space, type SpaceRole,
} from '../lib/communities'
import { Composer } from '../components/Composer'
import { Feed } from '../components/Feed'
import { PostCard } from '../components/PostCard'
import { Avatar, Empty, ErrorState, Field, Sheet, Spinner, errMsg, toast } from '../ui'
import type { Post } from '../lib/types'
import { KIND_ICON, SpaceForm } from './CommunityDetail'

/** One Space inside a community: its discussion, what is pinned, and (for its admins) its people and settings. */
export default function CommunitySpace() {
  const { id, spaceId } = useParams()
  const { uid } = useAuth()
  const nav = useNavigate()
  const s = useAsync(() => space(spaceId!), [spaceId])
  const [fresh, setFresh] = useState<Post | null>(null)
  const [people, setPeople] = useState(false)
  const [editing, setEditing] = useState(false)
  const [picking, setPicking] = useState(false)
  const [starting, setStarting] = useState(false)
  const [busy, run] = useSubmit()
  // Coming back to the tab shows whether a room opened or closed meanwhile (no polling).
  useEffect(() => { const back = () => { if (document.visibilityState === 'visible') s.reload() }; document.addEventListener('visibilitychange', back); return () => document.removeEventListener('visibilitychange', back) }, [s.reload])
  useEffect(() => { if (s.data) { document.title = `${s.data.name} · ${s.data.community.name} · VYBE`; void markRead(s.data.id).catch(() => {}) } }, [s.data])
  const pinned = useAsync(async () => (s.data?.pinned.length ? fetchPosts({ uid: uid!, ids: s.data.pinned }) : []), [s.data, uid])

  if (s.loading && !s.data) return <Spinner />
  if (s.error) return <ErrorState message={needsUpdate(s.error)} onRetry={s.reload} />
  const d = s.data
  if (!d) return <Empty title="You can't open this Space" action={<Link className="btn" to={`/app/communities/${id}?tab=spaces`}>Back to the community</Link>}>It may be restricted to the people its admins add, or it was removed.</Empty>
  const I = KIND_ICON[d.kind]
  const isAdmin = d.my_role === 'admin'
  const togglePin = (p: Post, on: boolean) => run(async () => { try { await pin(p.id, on); toast(on ? 'Pinned' : 'Unpinned'); s.reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <div className="stack cxsp" style={{ gap: 14 }}>
      <header className="cxsp-head">
        <button className="icon-btn" aria-label="Back" onClick={() => (window.history.length > 1 ? nav(-1) : nav(`/app/communities/${d.community.id}?tab=spaces`))}><ChevronLeft size={22} /></button>
        <span className={`cxs-ic cxs-${d.kind}`} aria-hidden><I size={20} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <h1 className="t-title clamp-1">{d.name}{d.access === 'restricted' && <Lock size={16} aria-label=" Restricted" style={{ marginLeft: 6 }} />}</h1>
          <p className="t-meta clamp-1"><Link to={`/app/communities/${d.community.id}`}>{d.community.name}</Link> · {kindLabel(d.kind)}{d.my_role && d.my_role !== 'member' ? ` · You: ${SPACE_ROLES.find(r => r.id === d.my_role)?.label}` : ''}</p>
        </div>
        {isAdmin && <button className="icon-btn" aria-label="People in this Space" onClick={() => setPeople(true)}><UserPlus size={20} /></button>}
        {isAdmin && <button className="icon-btn" aria-label="Space settings" onClick={() => setEditing(true)}><Settings2 size={20} /></button>}
      </header>
      {(d.purpose || d.description) && <div className="cxsp-about">{d.purpose && <strong>{d.purpose}</strong>}{d.description && <p className="t-support">{d.description}</p>}</div>}
      {d.archived && <p className="notice" role="status"><Archive size={14} aria-hidden /> This Space is archived. You can read it; nobody can post.</p>}
      {d.live ? <LiveBanner d={d} mine={d.live.host.id === uid} />
        : d.can_host && !d.archived ? <section className="cxsp-live idle" aria-label="Live room">
            <span className="cxsp-live-ic" aria-hidden><Radio size={20} /></span>
            <div className="grow" style={{ minWidth: 0 }}><strong>Start a live room</strong><p className="t-meta">Only people in this Space can join. Bring people up to speak; nothing is recorded.</p></div>
            <button className="btn primary sm" onClick={() => setStarting(true)}>Go live</button>
          </section>
        : d.kind === 'live' && !d.archived ? <p className="t-support">No room is open right now. You'll get a notification when a host goes live here.</p> : null}
      {(pinned.data?.length ?? 0) > 0 && <section className="stack" style={{ gap: 8 }} aria-label="Pinned">
        {pinned.data!.map(p => <div key={p.id} className="cxsp-pinned"><span className="t-meta"><Pin size={13} aria-hidden /> Pinned{d.can_moderate && <button className="linklike" onClick={() => togglePin(p, false)} disabled={busy}><PinOff size={13} aria-hidden /> Unpin</button>}</span><PostCard post={p} onChange={() => pinned.reload()} onDeleted={() => s.reload()} /></div>)}
      </section>}
      {d.can_moderate && !d.archived && d.pinned.length < 5 && <button className="btn sm cxsp-pin" onClick={() => setPicking(true)}><Pin size={14} aria-hidden /> Pin a post</button>}
      {d.can_post && <Composer communityId={d.community.id} spaceId={d.id} canAnnounce={d.can_moderate} placeholder={`Post in ${d.name}`} onPosted={setFresh} />}
      {!d.can_post && !d.archived && <p className="t-support">You can read and comment here.</p>}
      <Feed load={cur => fetchPosts({ uid: uid!, cursor: cur, spaceId: d.id })} deps={[d.id]} prepend={fresh}
        empty={{ title: 'Nothing here yet', text: d.can_post ? 'Start the first conversation.' : 'Posts will show up here.' }} />
      {starting && <StartRoomSheet d={d} onClose={() => setStarting(false)} onStarted={sid => nav(`/app/live/${sid}/host`)} />}
      {picking && <PinSheet d={d} onClose={() => setPicking(false)} onPin={p => { setPicking(false); togglePin(p, true) }} />}
      {people && <PeopleSheet d={d} onClose={() => setPeople(false)} onChanged={s.reload} />}
      {editing && <SpaceSettings d={d} onClose={() => setEditing(false)} onChanged={() => { setEditing(false); s.reload() }} onGone={() => nav(`/app/communities/${d.community.id}?tab=spaces`, { replace: true })} />}
    </div>
  )
}

/** The open room: who is hosting, live or about to start, and a way in. */
function LiveBanner({ d, mine }: { d: Space; mine: boolean }) {
  const l = d.live!
  const on = l.status === 'live'
  return (
    <section className={`cxsp-live${on ? ' on' : ''}`} aria-label="Live room">
      <Avatar path={l.host.avatar_path} uid={l.host.id} name={personName(l.host)} />
      <div className="grow" style={{ minWidth: 0 }}>
        <span className="cxsp-live-tag">{on ? <><span className="reels-live-dot" aria-hidden />Live now</> : 'Starting soon'}</span>
        <strong className="clamp-1">{l.title}</strong>
        <p className="t-meta clamp-1">{mine ? 'You are hosting' : `Hosted by ${personName(l.host)}`}{d.participant_limit ? ` · up to ${d.participant_limit} people` : ''}</p>
      </div>
      <Link className="btn primary sm" to={mine ? `/app/live/${l.id}/host` : `/app/live/${l.id}`}>{mine ? (on ? 'Back to room' : 'Open room') : on ? 'Join' : 'Wait in room'}</Link>
    </section>
  )
}

/** A title, then straight to the camera check; Space members are told when the host actually goes live. */
function StartRoomSheet({ d, onClose, onStarted }: { d: Space; onClose: () => void; onStarted: (id: string) => void }) {
  const [title, setTitle] = useState(`${d.name} live`)
  const [busy, run] = useSubmit()
  const [err, setErr] = useState('')
  const go = () => run(async () => {
    if (title.trim().length < 2) return setErr('Give the room a title.')
    try { onStarted(await startRoom(d.id, title.trim().slice(0, 120))) } catch (e) { setErr(errMsg(e)) }
  })
  return (
    <Sheet title="Start a live room" onClose={onClose}>
      <Field id="sr-title" label="What's the room about?"><input id="sr-title" className="input" value={title} maxLength={120} onChange={e => setTitle(e.target.value)} /></Field>
      <ul className="t-support cxsp-rules">
        <li>{d.access === 'restricted' ? 'Only the people in this Space' : `Only members of ${d.community.name}`} can see and join it.</li>
        <li>They get a notification when you go live{d.participant_limit ? `; up to ${d.participant_limit} people can be in the room` : ''}.</li>
        <li>You decide who speaks. The room is not recorded.</li>
      </ul>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void go()}><Radio size={16} aria-hidden /> Continue</button></div>
    </Sheet>
  )
}

/** Moderators choose one of the Space's recent posts to pin (at most five, enforced by the database). */
function PinSheet({ d, onClose, onPin }: { d: Space; onClose: () => void; onPin: (p: Post) => void }) {
  const { uid } = useAuth()
  const recent = useAsync(() => fetchPosts({ uid: uid!, spaceId: d.id }), [d.id, uid])
  const list = (recent.data ?? []).filter(p => !d.pinned.includes(p.id))
  return (
    <Sheet title="Pin a post" onClose={onClose}>
      {recent.loading ? <Spinner /> : list.length === 0 ? <p className="t-support">No posts to pin yet.</p> : <ul className="cxm-list">{list.map(p => (
        <li key={p.id} className="cxm-row"><span className="grow clamp-2">{p.body || 'Post with media'}</span><button className="btn sm" onClick={() => onPin(p)}>Pin</button></li>))}</ul>}
    </Sheet>
  )
}

function SpaceSettings({ d, onClose, onChanged, onGone }: { d: Space; onClose: () => void; onChanged: () => void; onGone: () => void }) {
  const [busy, run] = useSubmit()
  const [form, setForm] = useState(false)
  const owner = d.community_role === 'owner' || d.community_role === 'admin'
  if (form) return <SpaceForm community={d.community.id} s={d} canAccess={owner} onClose={() => setForm(false)} onSaved={onChanged} />
  return (
    <Sheet title={`${d.name} settings`} onClose={onClose}>
      <div className="stack" style={{ gap: 10 }}>
        <button className="btn" onClick={() => setForm(true)}>Edit name, kind and description</button>
        <button className="btn" disabled={busy} onClick={() => run(async () => { try { await archiveSpace(d.id, !d.archived); toast(d.archived ? 'Restored' : 'Archived'); onChanged() } catch (e) { toast(errMsg(e)) } })}>
          {d.archived ? 'Restore this Space' : 'Archive this Space'}</button>
        {owner && <button className="btn danger" disabled={busy} onClick={() => { if (confirm(`Delete “${d.name}”? Only empty Spaces can be deleted; archive it to keep its posts.`)) void run(async () => { try { await deleteSpace(d.id); toast('Deleted'); onGone() } catch (e) { toast(errMsg(e)) } }) }}>Delete this Space</button>}
      </div>
    </Sheet>
  )
}

/** Who has a role in this Space; add community members to it (restricted Spaces only let these people in). */
function PeopleSheet({ d, onClose, onChanged }: { d: Space; onClose: () => void; onChanged: () => void }) {
  const { uid } = useAuth()
  const [q, setQ] = useState('')
  const [role, setRole] = useState<SpaceRole>('member')
  const pool = useAsync(() => listMembers(d.community.id, { limit: 100 }), [d.community.id])
  const [busy, run] = useSubmit()
  const owner = d.community_role === 'owner' || d.community_role === 'admin'
  const roles = SPACE_ROLES.filter(r => r.id !== 'admin' || owner)
  const inSpace = new Set(d.members.map(m => m.user.id))
  const set = (user: string, r: SpaceRole | null, ok: string) => run(async () => { try { await setSpaceMember(d.id, user, r); toast(ok); onChanged() } catch (e) { toast(errMsg(e)) } })
  const candidates = (pool.data ?? []).filter((m: Member) => m.user.id !== uid && !inSpace.has(m.user.id) && m.role !== 'owner' && m.role !== 'admin' && (!q || personName(m.user).toLowerCase().includes(q.toLowerCase())))
  return (
    <Sheet title={`People in ${d.name}`} onClose={onClose}>
      <div className="stack" style={{ gap: 12 }}>
        <p className="t-support" style={{ margin: 0 }}>{d.access === 'restricted' ? 'Only the people here (and community owners and admins) can enter.' : 'Every member can enter. Give people a role here to moderate or host in this Space only.'}</p>
        {d.members.length > 0 && <ul className="cxm-list">{d.members.map(m => (
          <li key={m.user.id} className="cxm-row"><Avatar size="sm" path={m.user.avatar_path} name={personName(m.user)} /><span className="grow">{personName(m.user)}</span>
            <select className="select" style={{ width: 'auto', minHeight: 36 }} aria-label={`Role for ${personName(m.user)}`} value={m.role} disabled={busy || (m.role === 'admin' && !owner)}
              onChange={e => set(m.user.id, e.target.value as SpaceRole, 'Role changed')}>{SPACE_ROLES.filter(r => r.id !== 'admin' || owner || m.role === 'admin').map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select>
            <button className="btn sm" disabled={busy || (m.role === 'admin' && !owner)} onClick={() => set(m.user.id, null, 'Taken out of the Space')}>Remove</button></li>))}</ul>}
        <div className="row" style={{ gap: 8 }}>
          <input className="input grow" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a community member" aria-label="Find a community member" />
          <select className="select" style={{ width: 'auto' }} aria-label="Add as" value={role} onChange={e => setRole(e.target.value as SpaceRole)}>{roles.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select>
        </div>
        {pool.loading ? <Spinner /> : <ul className="cxm-list">{candidates.slice(0, 40).map(m => (
          <li key={m.user.id} className="cxm-row"><Avatar size="sm" path={m.user.avatar_path} name={personName(m.user)} /><span className="grow">{personName(m.user)}</span>
            <button className="btn sm" disabled={busy} onClick={() => set(m.user.id, role, `Added ${personName(m.user)}`)}>Add</button></li>))}</ul>}
      </div>
    </Sheet>
  )
}
