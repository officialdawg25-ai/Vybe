import { useEffect, useState } from 'react'
import { ui } from '../lib/engagement'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, Check, Search, ShieldCheck, Star, UserMinus, UserPlus, X } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import {
  accept, dismiss, friendsList, overview, personName, reasonLine, removeRow, requests, sendRequest, setClose, suggestions, unfriend,
  type Friend, type Person, type Request, type Suggested,
} from '../lib/friends'
import { ConfirmSheet } from '../components/ConfirmSheet'
import { Avatar, Empty, ErrorState, Spinner, errMsg, toast } from '../ui'

/** "today", "yesterday", "4 days ago", "3 weeks ago", then a month: short, human phrases for this screen. */
export function sentWhen(iso: string, now = Date.now()) {
  const d = Math.floor((now - new Date(iso).getTime()) / 86400e3)
  if (d <= 0) return 'today'
  if (d === 1) return 'yesterday'
  if (d < 7) return `${d} days ago`
  if (d < 30) { const w = Math.floor(d / 7); return `${w} ${w === 1 ? 'week' : 'weeks'} ago` }
  return `in ${new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' }).format(new Date(iso))}`
}
export const friendsSince = (iso: string | null, now = Date.now()) =>
  !iso ? 'Friends' : now - new Date(iso).getTime() < 7 * 86400e3 ? 'New friend' : `Friends since ${new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' }).format(new Date(iso))}`

type Tab = 'circle' | 'connections' | 'discover'
const TABS: { id: Tab; label: string }[] = [{ id: 'circle', label: 'Circle' }, { id: 'connections', label: 'Connections' }, { id: 'discover', label: 'Discover' }]

/** A large, square-cornered portrait of a real member: their own picture, or their initial on a tinted tile. Never stock faces. */
function Portrait({ p, className = '' }: { p: Person; className?: string }) {
  return <span className={`fr-portrait ${className}`}><Avatar path={p.avatar_path} name={personName(p)} uid={p.id} /></span>
}

/** VYBE Friends: an editorial Circle of your people, Connections (requests with real context) and Discover. */
export default function Friends() {
  const { uid } = useAuth()
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'circle') as Tab
  const go = (t: Tab) => setParams(t === 'circle' ? {} : { tab: t }, { replace: true })
  const ov = useAsync(() => overview(uid!), [uid])
  const [searching, setSearching] = useState(false)
  useEffect(() => { document.title = 'Friends · VYBE' }, [])
  const received = ov.data?.received ?? 0
  return (
    <div className="fr">
      <header className="fr-head">
        <h1 className="fr-title">Friends</h1>
        <button className="icon-btn" aria-label="Search your friends" aria-pressed={searching} onClick={() => { go('circle'); setSearching(s => !s) }}><Search size={22} /></button>
        <button className="icon-btn" aria-label="Find people to add" onClick={() => go('discover')}><UserPlus size={22} /></button>
        <Link className="icon-btn" to="/app/find" aria-label="Trusted circle and location sharing"><ShieldCheck size={22} /></Link>
      </header>
      <nav className="fr-tabs" role="tablist" aria-label="Friends">
        {TABS.map(t => (
          <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} className="fr-tab" onClick={() => { ui('friends', `tab_${t.id}`); go(t.id) }}>
            {t.label}{t.id === 'connections' && received > 0 && <em className="fr-count" aria-label={`${received} waiting`}>{received > 99 ? '99+' : received}</em>}
          </button>))}
      </nav>
      {ov.error ? <ErrorState message={ov.error} onRetry={ov.reload} />
        : tab === 'circle' ? <Circle uid={uid!} ov={ov.data} loading={ov.loading} searching={searching} onChanged={ov.reload} onDiscover={() => go('discover')} />
        : tab === 'connections' ? <Connections uid={uid!} received={received} sent={ov.data?.sent ?? 0} onChanged={ov.reload} />
        : <Discover uid={uid!} onChanged={ov.reload} />}
    </div>
  )
}

// ---------------------------------------------------------------- Circle

function Circle({ uid, ov, loading, searching, onChanged, onDiscover }: { uid: string; ov: Awaited<ReturnType<typeof overview>> | null; loading: boolean; searching: boolean; onChanged: () => void; onDiscover: () => void }) {
  if (loading && !ov) return <Spinner />
  if (!ov) return null
  if (ov.friends === 0) return (
    <section className="fr-intro">
      <p className="fr-kicker">Your circle</p>
      <h2 className="fr-display">Your world,<span>within reach.</span></h2>
      <p className="fr-lead">Friends see your friends-only posts and memories, and can message you. Start with people you know.</p>
      <button className="btn fr-solid" onClick={onDiscover}>Find your people <ArrowRight size={18} aria-hidden /></button>
    </section>
  )
  return (
    <>
      {!searching && <section className="fr-intro" aria-labelledby="fr-circle">
        <p className="fr-kicker" id="fr-circle">Your circle</p>
        <h2 className="fr-display">Your people.</h2>
        <p className="fr-lead">{ov.close > 0 ? `${ov.close} close ${ov.close === 1 ? 'friend' : 'friends'} first, then the people you added most recently.` : 'The people who make your world, newest first.'}</p>
        <ul className="fr-grid">{ov.circle.slice(0, 6).map(f => (
          <li key={f.id}><Link to={`/app/u/${f.username}`} className="fr-tile">
            <Portrait p={f} />
            <span className="fr-tile-name"><span className="clamp-1">{personName(f)}</span>{f.close && <Star size={13} fill="currentColor" aria-label="Close friend" className="fr-star" />}</span>
            <span className="fr-tile-meta">{friendsSince(f.since)}</span>
          </Link></li>))}</ul>
      </section>}
      <AllFriends uid={uid} total={ov.friends} autoFocus={searching} onChanged={onChanged} />
    </>
  )
}

function AllFriends({ uid, total, autoFocus, onChanged }: { uid: string; total: number; autoFocus: boolean; onChanged: () => void }) {
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [extra, setExtra] = useState<Friend[]>([])
  const [more, setMore] = useState(false)
  const [busy, run] = useSubmit()
  const [asking, setAsking] = useState<Friend | null>(null)
  useEffect(() => { const t = setTimeout(() => setQuery(q), 250); return () => clearTimeout(t) }, [q])
  const first = useAsync(async () => { setExtra([]); const r = await friendsList(uid, { q: query }); setMore(r.length === 30); return r }, [uid, query])
  const all = [...(first.data ?? []), ...extra]
  const next = () => run(async () => { try { const r = await friendsList(uid, { q: query, after: all[all.length - 1] }); setExtra(x => [...x, ...r]); setMore(r.length === 30) } catch (e) { toast(errMsg(e)) } })
  const toggleClose = (f: Friend) => run(async () => {
    try { await setClose(uid, f.id, !f.close); toast(f.close ? `${personName(f)} removed from Close Friends` : `${personName(f)} added to Close Friends`); first.reload(); onChanged() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <section className="fr-section" aria-labelledby="fr-all">
      <div className="fr-section-head"><h2 id="fr-all" className="fr-kicker">All friends</h2><span className="fr-muted">{total}</span></div>
      <label className="fr-search"><Search size={18} aria-hidden /><input type="search" className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="Search your friends" aria-label="Search your friends" autoFocus={autoFocus} /></label>
      {first.loading && !first.data ? <Spinner /> : first.error ? <ErrorState message={first.error} onRetry={first.reload} />
        : !all.length ? <p className="fr-muted">No friends match “{query}”.</p>
        : <ul className="fr-list">{all.map(f => (
          <li key={f.id} className="fr-row">
            <Link to={`/app/u/${f.username}`} className="fr-row-link" aria-label={personName(f)}>
              <Avatar path={f.avatar_path} name={personName(f)} uid={f.id} />
              <span className="fr-row-text"><strong className="clamp-1">{personName(f)}</strong><span className="fr-muted clamp-1">@{f.username}</span></span>
            </Link>
            <button className={`icon-btn fr-close${f.close ? ' on' : ''}`} aria-pressed={f.close} aria-label={f.close ? `Remove ${personName(f)} from Close Friends` : `Add ${personName(f)} to Close Friends`} disabled={busy} onClick={() => toggleClose(f)}>
              <Star size={20} fill={f.close ? 'currentColor' : 'none'} /></button>
            <button className="icon-btn" aria-label={`Unfriend ${personName(f)}`} onClick={() => setAsking(f)}><UserMinus size={20} /></button>
          </li>))}</ul>}
      {more && <button className="btn fr-outline" disabled={busy} onClick={next}>{busy ? 'Loading…' : 'Show more'}</button>}
      {asking && <ConfirmSheet title="Unfriend" icon={<UserMinus size={26} />} lead={`Unfriend ${personName(asking)}?`} confirmLabel="Unfriend" onClose={() => setAsking(null)}
        onConfirm={() => run(async () => { try { await unfriend(uid, asking.id); toast('Unfriended'); setAsking(null); first.reload(); onChanged() } catch (e) { toast(errMsg(e)) } })}
        points={['You will stop seeing each other’s friends-only posts and memories.', 'They are not told. You can still follow each other and message if your settings allow.', 'You can send a new friend request any time.']} />}
    </section>
  )
}

// ---------------------------------------------------------------- Connections

function Connections({ uid, received, sent, onChanged }: { uid: string; received: number; sent: number; onChanged: () => void }) {
  const [dir, setDir] = useState<'received' | 'sent'>(received === 0 && sent > 0 ? 'sent' : 'received')
  const list = useAsync(() => requests(uid, dir), [uid, dir])
  const [gone, setGone] = useState<Set<string>>(new Set())
  const [busy, run] = useSubmit()
  const act = (r: Request, fn: () => Promise<void>, ok: string) => run(async () => { try { await fn(); setGone(g => new Set(g).add(r.id)); toast(ok); onChanged() } catch (e) { toast(errMsg(e)) } })
  const rows = (list.data ?? []).filter(r => !gone.has(r.id))
  return (
    <section className="fr-intro" aria-labelledby="fr-conn">
      <p className="fr-kicker">Your requests</p>
      <h2 className="fr-display" id="fr-conn">New people,<span>new possibilities.</span></h2>
      <p className="fr-lead">Accept the people you know. Nothing is shared with them until you do.</p>
      <div className="fr-pills" role="radiogroup" aria-label="Requests">
        <button type="button" role="radio" aria-checked={dir === 'received'} className="fr-pill" onClick={() => setDir('received')}>Received · {received}</button>
        <button type="button" role="radio" aria-checked={dir === 'sent'} className="fr-pill" onClick={() => setDir('sent')}>Sent · {sent}</button>
      </div>
      {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} />
        : !rows.length ? <Empty title={dir === 'received' ? 'No requests waiting' : 'No requests sent'}>{dir === 'received' ? 'When someone wants to connect, they show up here.' : 'People you ask to connect with show up here until they answer.'}</Empty>
        : <ul className="fr-reqs">{rows.map(r => {
          const why = reasonLine(r)
          return (
            <li key={r.id} className="fr-req">
              <Link to={`/app/u/${r.person.username}`} className="fr-req-who">
                <Portrait p={r.person} className="sm" />
                <span className="fr-req-text">
                  <strong className="clamp-1">{personName(r.person)}</strong>
                  {why && <span className="fr-muted clamp-1">{why}</span>}
                  <span className="fr-muted">{dir === 'received' ? 'Wants to connect with you' : `Sent ${sentWhen(r.created_at)}`}</span>
                </span>
              </Link>
              {dir === 'received'
                ? <div className="fr-req-act">
                    <button className="btn fr-solid" disabled={busy} onClick={() => act(r, () => accept(r.id), `You and ${personName(r.person)} are now friends`)}>Accept</button>
                    <button className="btn fr-outline" disabled={busy} onClick={() => act(r, () => removeRow(r.id), 'Request declined')}>Decline</button>
                  </div>
                : <div className="fr-req-act"><button className="btn fr-outline" disabled={busy} onClick={() => act(r, () => removeRow(r.id), 'Request cancelled')}>Cancel request</button></div>}
            </li>)
        })}</ul>}
    </section>
  )
}

// ---------------------------------------------------------------- Discover

function Discover({ uid, onChanged }: { uid: string; onChanged: () => void }) {
  const nav = useNavigate()
  const list = useAsync(() => suggestions(), [uid])
  const [state, setState] = useState<Record<string, 'sent' | 'hidden'>>({})
  const [busy, run] = useSubmit()
  const add = (s: Suggested) => run(async () => { try { await sendRequest(uid, s.id); setState(x => ({ ...x, [s.id]: 'sent' })); onChanged() } catch (e) { toast(errMsg(e)) } })
  const hide = (s: Suggested) => run(async () => { try { await dismiss(s.id); setState(x => ({ ...x, [s.id]: 'hidden' })) } catch (e) { toast(errMsg(e)) } })
  const rows = (list.data ?? []).filter(s => state[s.id] !== 'hidden')
  return (
    <section className="fr-intro" aria-labelledby="fr-disc">
      <p className="fr-kicker fr-crumb">VYBE / Discover</p>
      <h2 className="fr-display" id="fr-disc">People worth<span>meeting.</span></h2>
      <p className="fr-lead">A new perspective on your social world: friends of friends, your communities and what you’re into.</p>
      {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} />
        : !rows.length ? <Empty title="Nobody new to suggest" action={<button className="btn" onClick={() => nav('/app/communities')}>Explore communities</button>}>Join a community or add interests in Settings, and suggestions will follow.</Empty>
        : <ul className="fr-discover">{rows.map(s => {
          const why = reasonLine(s)
          return (
            <li key={s.id} className="fr-card">
              <div className="fr-card-art">
                <Link to={`/app/u/${s.username}`} aria-label={`${personName(s)}’s profile`} tabIndex={-1}><Portrait p={s} /></Link>
                <button className="fr-card-x" aria-label={`Not interested in ${personName(s)}`} disabled={busy} onClick={() => hide(s)}><X size={16} /></button>
                {state[s.id] === 'sent' ? <span className="fr-card-add sent" role="img" aria-label={`Friend request sent to ${personName(s)}`}><Check size={18} aria-hidden /></span>
                  : <button className="fr-card-add" disabled={busy} aria-label={`Add ${personName(s)} as a friend`} onClick={() => add(s)}><UserPlus size={18} aria-hidden /></button>}
              </div>
              <strong className="fr-card-name clamp-1">{personName(s)}</strong>
              <span className="fr-muted clamp-1">{why ?? `@${s.username}`}</span>
              <div className="fr-card-act">
                <Link to={`/app/u/${s.username}`} className="fr-card-link">View profile <ArrowUpRight size={15} aria-hidden /></Link>
              </div>
            </li>)
        })}</ul>}
      <Link to="/app/people" className="fr-more">People to follow <ArrowRight size={16} aria-hidden /></Link>
    </section>
  )
}
