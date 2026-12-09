import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Archive, BarChart3, Bell, BellOff, BookOpen, CalendarDays, ChevronLeft, Clapperboard, FolderKanban, Hash, Lock, Megaphone, MessagesSquare, Plus, Radio,
  Settings2, Share2, Sparkles, Users, Wrench,
} from 'lucide-react'
import { CommunityManage } from '../components/CommunityManage'
import { CommunityTogether } from '../components/CommunityTogether'
import { CommunityInsights } from '../components/CommunityInsights'
import { artStyle, useArtwork } from '../lib/imgCache'
import { useChromeless } from '../lib/chrome'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { fetchPosts } from '../lib/posts'
import { friendsToInvite } from '../lib/recaps'
import {
  RANK, ROLES, SPACE_KINDS, archiveSpace, archivedSpaces, assignable, audit, auditText, createSpace, decide, deleteSpace, home, invite, joinCommunity,
  leave, members as listMembers, needsUpdate, personName, remove, roleLabel, setNotify, setRole, transfer, unban,
  type Home, type Member, type Notify, type Role, type SpaceCard, type SpaceKind, type Status,
} from '../lib/communities'
import { Composer } from '../components/Composer'
import { Feed } from '../components/Feed'
import { ReportSheet } from '../components/Report'
import { Avatar, Empty, ErrorState, Field, Sheet, Spinner, errMsg, toast } from '../ui'
import type { Community, Post } from '../lib/types'
import { PUBLIC_ORIGIN } from '../lib/native'

type Tab = 'overview' | 'spaces' | 'activity' | 'together' | 'experiences' | 'members' | 'insights' | 'manage'
export const KIND_ICON: Record<SpaceKind, typeof Hash> = { discussion: MessagesSquare, live: Radio, collaboration: Wrench, learning: BookOpen, event: CalendarDays, project: FolderKanban }
const dayTime = (d: string) => new Date(d).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const ago = (d: string) => { const m = Math.round((Date.now() - new Date(d).getTime()) / 60000); return m < 60 ? `${Math.max(1, m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }

/** A community's own place: identity, what is happening, its Spaces, its people and (for those who run it) its controls. */
export default function CommunityDetail() {
  const { id } = useParams()
  const { uid } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const [report, setReport] = useState(false)
  const [busy, run] = useSubmit()
  useChromeless()
  const h = useAsync(() => home(id!), [id])
  useEffect(() => { document.title = h.data ? `${h.data.name} · VYBE` : 'Community · VYBE' }, [h.data])
  const { url: coverSigned, ok: coverOk } = useArtwork(h.data?.cover_path ?? null), { url: picSigned, ok: picOk } = useArtwork(h.data?.avatar_path ?? null)

  if (h.loading && !h.data) return <Spinner />
  if (h.error) return <ErrorState message={needsUpdate(h.error)} onRetry={h.reload} />
  const c = h.data
  if (!c) return <Empty title="Community not found" action={<Link className="btn" to="/app/communities">All communities</Link>}>It may have been removed.</Empty>
  const p = c.perms
  const active = c.my_status === 'active'
  const member = active && p.role !== 'guest'
  const locked = c.visibility === 'private' && !active
  const runs = p.manage || p.moderate
  const tabs: { id: Tab; label: string; icon: typeof Hash; show: boolean; badge?: number }[] = [
    { id: 'overview', label: 'Overview', icon: Hash, show: true },
    { id: 'spaces', label: 'Spaces', icon: MessagesSquare, show: !locked, badge: c.spaces.reduce((n, s) => n + s.unread, 0) },
    { id: 'activity', label: 'Activity', icon: Megaphone, show: member },
    { id: 'together', label: 'Together', icon: Sparkles, show: member },
    { id: 'experiences', label: 'Experiences', icon: CalendarDays, show: !locked },
    { id: 'members', label: 'Members', icon: Users, show: !locked, badge: c.requests ?? 0 },
    { id: 'insights', label: 'Insights', icon: BarChart3, show: p.manage || p.moderate },
    { id: 'manage', label: 'Manage', icon: Settings2, show: p.manage },
  ]
  const visible = tabs.filter(t => t.show)
  const tab = (visible.some(t => t.id === params.get('tab')) ? params.get('tab') : 'overview') as Tab
  const go = (t: Tab) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true })  // also drops a sub-section (?part=)
  const share = async () => { const url = `${PUBLIC_ORIGIN}/app/communities/${c.id}`; if (navigator.share) { try { await navigator.share({ url, title: c.name }) } catch { /* dismissed */ } } else { await navigator.clipboard.writeText(url); toast('Community link copied') } }
  const doJoin = () => run(async () => { try { const s = await joinCommunity(c.id, uid!); toast(s === 'pending' ? 'Request sent' : `Welcome to ${c.name}`); h.reload() } catch (e) { toast(errMsg(e)) } })
  const doLeave = () => run(async () => {
    if (!confirm(active ? `Leave ${c.name}?` : c.my_status === 'invited' ? 'Decline the invitation?' : 'Cancel your request?')) return
    try { await leave(c.id); h.reload() } catch (e) { toast(errMsg(e)) }
  })

  return (
    <div className="cxh">
      <div className="cm"><div className={`pf-hero cm-hero${coverOk ? ' has-cover' : ''}`}>
        <div className="pf-hero-img" style={artStyle(coverSigned, coverOk)} aria-hidden />
        <div className="pf-hero-shade" aria-hidden />
        <header className="pf-bar">
          <button className="pf-ibtn" aria-label="Back" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/app/communities'))}><ChevronLeft size={24} /></button>
          <span className="grow" />
          <button className="pf-ibtn" aria-label="Share community" onClick={share}><Share2 size={20} /></button>
        </header>
      </div></div>
      <section className="cxh-id" aria-label="Community">
        <span className="cm-av" style={artStyle(picSigned, picOk)} aria-hidden>{!picOk && c.name.charAt(0).toUpperCase()}</span>
        <div className="cxh-id-text">
          <h1 className="t-title">{c.name}</h1>
          <p className="t-meta">
            {c.visibility === 'private' ? <><Lock size={12} aria-hidden /> Private</> : 'Public'} · {c.members} {c.members === 1 ? 'member' : 'members'}
            {c.organization && <> · Run by <Link to={`/app/o/${c.organization.slug}`}>{c.organization.name}</Link></>}
            {active && p.role && <> · You: {roleLabel(p.role)}</>}
          </p>
        </div>
        <div className="cxh-actions">
          {c.my_status === 'banned' ? <span className="t-meta">You were removed from this community.</span>
            : !c.my_status ? <button className="btn primary" disabled={busy} onClick={doJoin}>{c.visibility === 'public' ? 'Join' : 'Ask to join'}</button>
            : c.my_status === 'invited' ? <><button className="btn primary" disabled={busy} onClick={doJoin}>Accept invite</button><button className="btn ghost" disabled={busy} onClick={doLeave}>Decline</button></>
            : c.my_status === 'pending' ? <button className="btn" disabled={busy} onClick={doLeave}>Requested · Cancel</button>
            : <NotifyMenu id={c.id} level={c.notify ?? 'all'} onChange={h.reload} />}
          {active && p.role !== 'owner' && <button className="btn ghost sm" disabled={busy} onClick={doLeave}>Leave</button>}
          {!runs && <button className="btn ghost sm" onClick={() => setReport(true)}>Report</button>}
        </div>
      </section>
      <div className="cxh-body">
        <nav className="cxh-nav" aria-label={`${c.name} sections`}>
          {visible.map(t => { const I = t.icon; return (
            <button key={t.id} type="button" className={`cxh-nav-item${tab === t.id ? ' on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => go(t.id)}>
              <I size={18} aria-hidden /><span>{t.label}</span>{t.badge ? <em className="cx-badge" aria-label={`${t.badge} new`}>{t.badge > 99 ? '99+' : t.badge}</em> : null}
            </button>) })}
        </nav>
        <div className="cxh-main">
          {tab === 'overview' ? <Overview c={c} locked={locked} go={go} />
            : tab === 'spaces' ? <Spaces c={c} onChanged={h.reload} />
            : tab === 'activity' ? <Activity c={c} />
            : tab === 'together' ? <CommunityTogether c={c} />
            : tab === 'experiences' ? <Experiences c={c} />
            : tab === 'members' ? <Members c={c} onChanged={h.reload} />
            : tab === 'insights' ? <CommunityInsights c={c} />
            : <Manage c={c} onChanged={h.reload} />}
        </div>
      </div>
      {report && <ReportSheet target={{ type: 'community', id: c.id }} onClose={() => setReport(false)} />}
    </div>
  )
}

function NotifyMenu({ id, level, onChange }: { id: string; level: Notify; onChange: () => void }) {
  const [busy, run] = useSubmit()
  return (
    <label className="cxh-notify">
      {level === 'mute' ? <BellOff size={16} aria-hidden /> : <Bell size={16} aria-hidden />}
      <select className="select" aria-label="Notifications from this community" value={level} disabled={busy}
        onChange={e => { const v = e.target.value as Notify; void run(async () => { try { await setNotify(id, v); toast(v === 'mute' ? 'Muted' : 'Notifications updated'); onChange() } catch (err) { toast(errMsg(err)) } }) }}>
        <option value="all">All notifications</option><option value="highlights">Highlights</option><option value="mute">Muted</option>
      </select>
    </label>
  )
}

// ---------------------------------------------------------------- overview

function Overview({ c, locked, go }: { c: Home; locked: boolean; go: (t: Tab) => void }) {
  return (
    <div className="stack" style={{ gap: 20 }}>
      {c.description && <section className="cxh-about"><p>{c.description}</p>
        {c.topics.length > 0 && <div className="chips">{c.topics.map(t => <span key={t} className="chip" style={{ cursor: 'default' }}>{t}</span>)}</div>}</section>}
      {locked ? <div className="card stack" style={{ gap: 6 }}><strong><Lock size={14} aria-hidden /> Members only</strong><span className="t-support">Ask to join to see its Spaces, discussions and events.</span></div> : <>
        {c.announcements.length > 0 && <section className="stack" style={{ gap: 8 }} aria-labelledby="cxo-ann">
          <h2 id="cxo-ann" className="t-section">Announcements</h2>
          {c.announcements.map(a => <article key={a.id} className="cxh-ann"><Megaphone size={16} aria-hidden />
            <div className="grow"><p>{a.body}</p><span className="t-meta">{personName(a.author)} · {ago(a.created_at)}</span></div></article>)}
        </section>}
        <section className="stack" style={{ gap: 8 }} aria-labelledby="cxo-sp">
          <div className="row between"><h2 id="cxo-sp" className="t-section">Spaces</h2><button className="linklike" onClick={() => go('spaces')}>All Spaces</button></div>
          {c.spaces.length ? <ul className="cxs-list">{c.spaces.slice(0, 4).map(s => <SpaceRow key={s.id} s={s} />)}</ul>
            : <p className="t-support">{c.perms.manage ? 'Create Spaces for the different things your community does.' : 'No Spaces yet.'}</p>}
        </section>
        {c.events.length > 0 && <section className="stack" style={{ gap: 8 }} aria-labelledby="cxo-ev">
          <div className="row between"><h2 id="cxo-ev" className="t-section">Coming up</h2><button className="linklike" onClick={() => go('experiences')}>Everything</button></div>
          <ul className="cx-agenda">{c.events.slice(0, 3).map(e => <li key={e.id}><Link className="cx-agenda-row" to={`/app/plans/${e.id}`}>
            <span className="cx-date"><b>{new Date(e.starts_at).getDate()}</b>{new Date(e.starts_at).toLocaleString(undefined, { month: 'short' })}</span>
            <span className="grow stack" style={{ gap: 2, minWidth: 0 }}><strong className="clamp-1">{e.title}</strong><span className="t-meta clamp-1">{dayTime(e.starts_at)}{e.location ? ` · ${e.location}` : ''}</span></span></Link></li>)}</ul>
        </section>}
      </>}
      {c.preview.length > 0 && <section className="stack" style={{ gap: 8 }} aria-labelledby="cxo-pp">
        <div className="row between"><h2 id="cxo-pp" className="t-section">People</h2>{!locked && <button className="linklike" onClick={() => go('members')}>All {c.members}</button>}</div>
        <div className="cxh-people">{c.preview.map(m => <Link key={m.id} to={`/app/u/${m.username}`} className="cxh-person"><Avatar path={m.avatar_path} name={personName(m)} /><span className="clamp-1">{personName(m)}</span></Link>)}</div>
      </section>}
      {c.rules && <section className="stack" style={{ gap: 6 }} aria-labelledby="cxo-rules"><h2 id="cxo-rules" className="t-section">Rules</h2><p className="t-support" style={{ whiteSpace: 'pre-wrap' }}>{c.rules}</p></section>}
    </div>
  )
}

// ---------------------------------------------------------------- spaces

export function SpaceRow({ s }: { s: SpaceCard }) {
  const I = KIND_ICON[s.kind]
  return (
    <li><Link className="cxs-row" to={`/app/communities/${s.community_id}/spaces/${s.id}`}>
      <span className={`cxs-ic cxs-${s.kind}`} aria-hidden><I size={18} /></span>
      <span className="grow stack" style={{ gap: 2, minWidth: 0 }}>
        <span className="row" style={{ gap: 6 }}><strong className="clamp-1">{s.name}</strong>{s.access === 'restricted' && <Lock size={13} aria-label="Restricted" />}</span>
        <span className="t-meta clamp-1">{SPACE_KINDS.find(k => k.id === s.kind)?.label}{s.purpose ? ` · ${s.purpose}` : s.description ? ` · ${s.description}` : ''}{s.last_post_at ? ` · active ${ago(s.last_post_at)} ago` : ''}</span>
      </span>
      {s.live?.status === 'live' && <span className="cxs-onair"><span className="reels-live-dot" aria-hidden />Live</span>}
      {s.unread > 0 && <span className="cx-badge" aria-label={`${s.unread} unread`}>{s.unread >= 99 ? '99+' : s.unread}</span>}
    </Link></li>
  )
}

function Spaces({ c, onChanged }: { c: Home; onChanged: () => void }) {
  const [making, setMaking] = useState(false)
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row between">
        <p className="t-support" style={{ margin: 0 }}>Each Space is its own place, with its own people and moderators.</p>
        {c.perms.manage && <button className="btn primary sm" onClick={() => setMaking(true)}><Plus size={16} aria-hidden /> New Space</button>}
      </div>
      {c.spaces.length ? <ul className="cxs-list">{c.spaces.map(s => <SpaceRow key={s.id} s={s} />)}</ul>
        : <Empty title="No Spaces yet">{c.perms.manage ? 'Make one for each thing your community does: a Lounge to hang out, a Studio to create, a room for business.' : 'The people who run this community haven’t made any yet.'}</Empty>}
      {making && <SpaceForm community={c.id} onClose={() => setMaking(false)} onSaved={() => { setMaking(false); onChanged() }} />}
    </div>
  )
}

export function SpaceForm({ community, s, onClose, onSaved, canAccess = true }: { community: string; s?: SpaceCard; onClose: () => void; onSaved: (id: string) => void; canAccess?: boolean }) {
  const [name, setName] = useState(s?.name ?? '')
  const [kind, setKind] = useState<SpaceKind>(s?.kind ?? 'discussion')
  const [purpose, setPurpose] = useState(s?.purpose ?? '')
  const [description, setDescription] = useState(s?.description ?? '')
  const [access, setAccess] = useState<'open' | 'restricted'>(s?.access ?? 'open')
  const [limit, setLimit] = useState(s?.participant_limit ? String(s.participant_limit) : '')
  const [busy, run] = useSubmit()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      try {
        const lim = limit ? Number(limit) : null
        if (s) {
          const { updateSpace } = await import('../lib/communities')
          await updateSpace(s.id, { name, kind, purpose, description, participant_limit: lim, ...(canAccess && access !== s.access ? { access } : {}) })
          toast('Space saved'); onSaved(s.id)
        } else { const id = await createSpace(community, { name, kind, purpose, description, access, limit: lim }); toast('Space created'); onSaved(id) }
      } catch (err) { toast(errMsg(err)) }
    })
  }
  return (
    <Sheet title={s ? 'Edit Space' : 'New Space'} onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <Field id="sp-name" label="Name"><input id="sp-name" className="input" value={name} onChange={e => setName(e.target.value)} maxLength={60} required placeholder="Fashion & Design" /></Field>
        <div className="cxs-kinds" role="radiogroup" aria-label="Kind of Space">
          {SPACE_KINDS.map(k => { const I = KIND_ICON[k.id]; return (
            <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} className={`cxs-kind${kind === k.id ? ' on' : ''}`} onClick={() => setKind(k.id)}>
              <I size={18} aria-hidden /><strong>{k.label}</strong><span>{k.hint}</span></button>) })}
        </div>
        {kind === 'live' && <p className="notice" style={{ margin: 0 }}>Live sessions in Spaces arrive in the next update. Until then this Space works as a discussion, and no video room is created.</p>}
        <Field id="sp-purpose" label="What it is for" hint="One line people see in the list."><input id="sp-purpose" className="input" value={purpose} onChange={e => setPurpose(e.target.value)} maxLength={300} placeholder="Design the next collection together" /></Field>
        <Field id="sp-desc" label="Description"><textarea id="sp-desc" className="textarea" rows={3} value={description} onChange={e => setDescription(e.target.value)} maxLength={500} /></Field>
        {canAccess && <Field id="sp-acc" label="Who can enter"><select id="sp-acc" className="select" value={access} onChange={e => setAccess(e.target.value as 'open' | 'restricted')}>
          <option value="open">Every member of the community</option><option value="restricted">Only the people you add</option></select></Field>}
        <Field id="sp-lim" label="Participant limit" hint="Optional. Used for live sessions; 2 to 500."><input id="sp-lim" className="input" type="number" min={2} max={500} value={limit} onChange={e => setLimit(e.target.value)} /></Field>
        <button className="btn primary" disabled={busy || name.trim().length < 2}>{busy ? 'Saving…' : s ? 'Save' : 'Create Space'}</button>
      </form>
    </Sheet>
  )
}

// ---------------------------------------------------------------- activity and experiences

function Activity({ c }: { c: Home }) {
  const { uid } = useAuth()
  const [fresh, setFresh] = useState<Post | null>(null)
  return (
    <div className="stack" style={{ gap: 12 }}>
      {c.perms.post ? <Composer communityId={c.id} canAnnounce={c.perms.announce} placeholder={`Share with ${c.name}`} onPosted={setFresh} />
        : <p className="notice" role="status">Only this community’s admins post in the general discussion. You can comment, and post in its Spaces.</p>}
      <Feed load={cur => fetchPosts({ uid: uid!, cursor: cur, communityId: c.id, spaceId: null })} deps={[c.id]} prepend={fresh}
        empty={{ title: 'No posts yet', text: 'Start the conversation.' }} />
    </div>
  )
}

function Experiences({ c }: { c: Home }) {
  return (
    <div className="stack" style={{ gap: 20 }}>
      <section className="stack" style={{ gap: 8 }} aria-labelledby="cxe-ev">
        <div className="row between"><h2 id="cxe-ev" className="t-section">Events</h2>{c.perms.host && <Link className="btn sm" to="/app/plans?new=1">Create a plan</Link>}</div>
        {c.events.length ? <ul className="cx-agenda">{c.events.map(e => <li key={e.id}><Link className="cx-agenda-row" to={`/app/plans/${e.id}`}>
          <span className="cx-date"><b>{new Date(e.starts_at).getDate()}</b>{new Date(e.starts_at).toLocaleString(undefined, { month: 'short' })}</span>
          <span className="grow stack" style={{ gap: 2, minWidth: 0 }}><strong className="clamp-1">{e.title}</strong><span className="t-meta clamp-1">{dayTime(e.starts_at)}{e.location ? ` · ${e.location}` : ''}</span></span></Link></li>)}</ul>
          : <p className="t-support">No upcoming events.</p>}
      </section>
      <section className="stack" style={{ gap: 8 }} aria-labelledby="cxe-rc">
        <div className="row between"><h2 id="cxe-rc" className="t-section">Recaps</h2>{c.perms.host && <Link className="btn sm" to="/app/recaps?new=1">Start a recap</Link>}</div>
        {c.recaps.length ? <ul className="cx-agenda">{c.recaps.map(r => <li key={r.id}><Link className="cx-agenda-row" to={`/app/recaps/${r.short_code}`}><Clapperboard size={20} aria-hidden /><span className="grow"><strong>{r.title}</strong></span></Link></li>)}</ul>
          : <p className="t-support">No recaps from this community yet.</p>}
      </section>
    </div>
  )
}

// ---------------------------------------------------------------- members

function Members({ c, onChanged }: { c: Home; onChanged: () => void }) {
  const p = c.perms
  const [view, setView] = useState<Status>('active')
  const [role, setRoleFilter] = useState<Role | null>(null)
  const [rows, setRows] = useState<Member[]>([])
  const [more, setMore] = useState(false)
  const [inviting, setInviting] = useState(false)
  const first = useAsync(async () => { const r = await listMembers(c.id, { status: view, role }); setRows(r); setMore(r.length === 50); return r }, [c.id, view, role])
  const [busy, run] = useSubmit()
  const next = () => run(async () => { try { const r = await listMembers(c.id, { status: view, role, after: rows[rows.length - 1] }); setRows(x => [...x, ...r]); setMore(r.length === 50) } catch (e) { toast(errMsg(e)) } })
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); first.reload(); onChanged() } catch (e) { toast(errMsg(e)) } })
  const views: { id: Status; label: string; show: boolean }[] = [
    { id: 'active', label: 'Members', show: true }, { id: 'pending', label: `Requests${c.requests ? ` (${c.requests})` : ''}`, show: p.moderate },
    { id: 'invited', label: 'Invited', show: p.invite }, { id: 'banned', label: 'Banned', show: p.moderate },
  ]
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="chips" role="group" aria-label="Show">{views.filter(v => v.show).map(v => <button key={v.id} type="button" className={`chip${view === v.id ? ' on' : ''}`} aria-pressed={view === v.id} onClick={() => setView(v.id)}>{v.label}</button>)}</div>
        {p.invite && <button className="btn sm" onClick={() => setInviting(true)}><Plus size={16} aria-hidden /> Invite</button>}
      </div>
      {view === 'active' && <select className="select cxm-filter" aria-label="Role" value={role ?? ''} onChange={e => setRoleFilter((e.target.value || null) as Role | null)}>
        <option value="">Every role</option>{ROLES.map(r => <option key={r.id} value={r.id}>{r.label}s</option>)}</select>}
      {first.loading ? <Spinner /> : first.error ? <ErrorState message={first.error} onRetry={first.reload} /> : !rows.length ? <p className="t-support">Nobody here.</p> : (
        <ul className="cxm-list">{rows.map(m => {
          const mine = p.role as Role
          const above = Boolean(mine) && RANK[m.role] < RANK[mine]
          return (
            <li key={m.user.id} className="cxm-row">
              <Link to={`/app/u/${m.user.username}`} aria-label={`${personName(m.user)}'s profile`}><Avatar size="sm" path={m.user.avatar_path} name={personName(m.user)} /></Link>
              <span className="grow stack" style={{ gap: 2, minWidth: 0 }}><strong className="clamp-1">{personName(m.user)}</strong><span className="t-meta">{roleLabel(m.role)}{m.status === 'invited' ? ' · invited' : ''}</span></span>
              {view === 'pending' && p.moderate && <><button className="btn primary sm" disabled={busy} onClick={() => act(() => decide(c.id, m.user.id, true), 'Approved')}>Approve</button>
                <button className="btn sm" disabled={busy} onClick={() => act(() => decide(c.id, m.user.id, false), 'Declined')}>Decline</button></>}
              {view === 'banned' && p.manage && <button className="btn sm" disabled={busy} onClick={() => act(() => unban(c.id, m.user.id), 'Ban lifted')}>Lift ban</button>}
              {view === 'active' && above && (p.roles || p.moderate) && <span className="row" style={{ gap: 6 }}>
                {p.roles && <select className="select" style={{ width: 'auto', minHeight: 36 }} aria-label={`Role for ${personName(m.user)}`} value={m.role} disabled={busy}
                  onChange={e => act(() => setRole(c.id, m.user.id, e.target.value as Role), 'Role changed')}>
                  <option value={m.role}>{roleLabel(m.role)}</option>{assignable(mine).filter(r => r !== m.role).map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}</select>}
                {p.moderate && <button className="btn sm danger" disabled={busy} onClick={() => { const ban = confirm(`Remove ${personName(m.user)}. Also stop them joining again? OK bans them, Cancel just removes.`); act(() => remove(c.id, m.user.id, ban), ban ? 'Removed and banned' : 'Removed') }}>Remove</button>}
              </span>}
            </li>)
        })}</ul>)}
      {more && <button className="btn" disabled={busy} onClick={next}>Show more</button>}
      {inviting && <InviteSheet c={c} onClose={() => setInviting(false)} onDone={() => { setInviting(false); first.reload() }} />}
    </div>
  )
}

function InviteSheet({ c, onClose, onDone }: { c: Home; onClose: () => void; onDone: () => void }) {
  const { uid } = useAuth()
  const friends = useAsync(() => friendsToInvite(uid!), [uid])
  const [q, setQ] = useState('')
  const [role, setRole] = useState<Role>('member')
  const [busy, run] = useSubmit()
  const roles = useMemo(() => (c.perms.roles ? assignable(c.perms.role as Role) : (['member', 'guest'] as Role[])), [c.perms])
  const shown = (friends.data ?? []).filter(f => !q || personName(f).toLowerCase().includes(q.toLowerCase()))
  return (
    <Sheet title={`Invite to ${c.name}`} onClose={onClose}>
      <div className="stack" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 8 }}>
          <input className="input grow" value={q} onChange={e => setQ(e.target.value)} placeholder="Search your friends" aria-label="Search your friends" />
          <select className="select" style={{ width: 'auto' }} aria-label="Invite as" value={role} onChange={e => setRole(e.target.value as Role)}>{roles.map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}</select>
        </div>
        {friends.loading ? <Spinner /> : !shown.length ? <p className="t-support">No friends to invite.</p> : <ul className="cxm-list">{shown.slice(0, 60).map(f => (
          <li key={f.id} className="cxm-row"><Avatar size="sm" path={f.avatar_path} name={personName(f)} /><span className="grow">{personName(f)}</span>
            <button className="btn sm" disabled={busy} onClick={() => run(async () => { try { await invite(c.id, f.id, role); toast(`Invited ${personName(f)}`) } catch (e) { toast(errMsg(e)) } })}>Invite</button></li>))}</ul>}
        <button className="btn" onClick={onDone}>Done</button>
      </div>
    </Sheet>
  )
}

// ---------------------------------------------------------------- manage

function Manage({ c, onChanged }: { c: Home; onChanged: () => void }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const [editing, setEditing] = useState<Community | null>(null)
  const [busy, run] = useSubmit()
  const archived = useAsync(() => (c.perms.manage ? archivedSpaces(c.id) : Promise.resolve([])), [c.id, c.perms.manage])
  const admins = useAsync(() => (c.perms.billing ? listMembers(c.id, { role: 'admin' }) : Promise.resolve([] as Member[])), [c.id, c.perms.billing])
  const trail = useAsync(() => (c.perms.manage ? audit(c.id) : Promise.resolve([])), [c.id, c.perms.manage])
  const openEdit = () => run(async () => { const { data, error } = await supabase.from('communities').select('*').eq('id', c.id).maybeSingle(); if (error) return toast(errMsg(error)); setEditing(data as Community) })
  const act = (fn: () => Promise<unknown>, ok: string, after?: () => void) => run(async () => { try { await fn(); toast(ok); archived.reload(); trail.reload(); onChanged(); after?.() } catch (e) { toast(errMsg(e)) } })
  const del = () => run(async () => { if (!confirm(`Delete ${c.name}, its Spaces and its posts? This can't be undone.`)) return; const { error } = await supabase.from('communities').delete().eq('id', c.id); if (error) toast(errMsg(error)); else nav('/app/communities', { replace: true }) })
  return (
    <div className="stack" style={{ gap: 20 }}>
      {c.perms.manage && <section className="card stack" style={{ gap: 8 }}>
        <strong>Identity</strong><span className="t-support">Name, description, rules, topics, who can join and post, cover and picture.</span>
        <button className="btn" disabled={busy} onClick={openEdit}><Settings2 size={16} aria-hidden /> Edit details</button>
      </section>}
      {c.perms.manage && (archived.data?.length ?? 0) > 0 && <section className="stack" style={{ gap: 8 }} aria-labelledby="cxg-arc">
        <h2 id="cxg-arc" className="t-section"><Archive size={16} aria-hidden /> Archived Spaces</h2>
        <ul className="cxm-list">{archived.data!.map(s => <li key={s.id} className="cxm-row"><span className="grow">{s.name}</span>
          <button className="btn sm" disabled={busy} onClick={() => act(() => archiveSpace(s.id, false), 'Restored')}>Restore</button>
          <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete “${s.name}”? Only empty Spaces can be deleted.`)) act(() => deleteSpace(s.id), 'Deleted') }}>Delete</button></li>)}</ul>
      </section>}
      {c.perms.billing && <section className="card stack" style={{ gap: 8 }} aria-labelledby="cxg-own">
        <strong id="cxg-own">Hand over the community</strong>
        <span className="t-support">Ownership goes to one of your admins. You stay on as an admin.</span>
        {admins.loading ? <Spinner /> : !admins.data?.length ? <span className="t-meta">Make someone an admin first.</span> : (
          <select className="select" aria-label="New owner" defaultValue="" disabled={busy} onChange={e => { const m = admins.data!.find(a => a.user.id === e.target.value); if (m && confirm(`Make ${personName(m.user)} the owner? You become an admin.`)) act(() => transfer(c.id, m.user.id), 'Ownership handed over') }}>
            <option value="" disabled>Choose an admin</option>{admins.data.map(a => <option key={a.user.id} value={a.user.id}>{personName(a.user)}</option>)}
          </select>)}
      </section>}
      {c.perms.manage && <section className="stack" style={{ gap: 8 }} aria-labelledby="cxg-log">
        <h2 id="cxg-log" className="t-section">Activity log</h2>
        {trail.loading ? <Spinner /> : !trail.data?.length ? <p className="t-support">Nothing yet.</p> : <ul className="cxg-log">{trail.data.map(r => (
          <li key={r.id}><span><b>{r.actor ? r.actor.display_name || r.actor.username : 'VYBE'}</b> {auditText(r)}</span><span className="t-meta">{dayTime(r.created_at)}</span></li>))}</ul>}
      </section>}
      {c.perms.billing && <button className="btn ghost danger" disabled={busy} onClick={del}>Delete community</button>}
      {editing && <CommunityManage c={editing} uid={uid!} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged() }} />}
    </div>
  )
}
