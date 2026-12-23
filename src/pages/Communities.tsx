import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { BellOff, ChevronRight, Clapperboard, Globe2, Lock, Megaphone, Plus, Search } from 'lucide-react'
import { Collapse } from '../components/Collapse'
import { Choice, Wizard } from '../components/Wizard'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { INTERESTS } from '../lib/friends'
import { artStyle, useArtwork } from '../lib/imgCache'
import { MORE_CATEGORY, activities, byCategory, explore, joinCommunity, leave, mine, needsUpdate, roleLabel, type Card, type MyCard } from '../lib/communities'
import { Empty, ErrorState, Field, Spinner, Tabs, errMsg, toast } from '../ui'

type HubTab = 'explore' | 'mine' | 'activities'
const HUB_TABS: { id: HubTab; label: string }[] = [{ id: 'explore', label: 'Explore' }, { id: 'mine', label: 'My communities' }, { id: 'activities', label: 'Activities' }]

/** Communities: explore, your communities, and what is happening across them. Every count comes from the database. */
export default function Communities() {
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const tab = (HUB_TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'explore') as HubTab
  useEffect(() => { document.title = 'Communities · VYBE' }, [])
  if (params.get('new')) return <CreateCommunity onDone={id => nav(`/app/communities/${id}`, { replace: true })} onCancel={() => setParams({})} />
  return (
    <div className="stack cx" style={{ gap: 16 }}>
      <header className="cx-head">
        <div>
          <h1 className="t-display-sm">Communities</h1>
          <p className="t-support">Places to build something together.</p>
        </div>
        <button className="btn primary sm" onClick={() => setParams({ new: '1' })}><Plus size={18} aria-hidden /> New community</button>
      </header>
      <Tabs value={tab} onChange={t => setParams({ tab: t }, { replace: true })} items={HUB_TABS} />
      {tab === 'explore' ? <Explore /> : tab === 'mine' ? <Mine onNew={() => setParams({ new: '1' })} /> : <ActivitiesTab />}
    </div>
  )
}

function Explore() {
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [topic, setTopic] = useState<string | null>(null)
  const [sort, setSort] = useState<'active' | 'new' | 'members'>('active')
  const [extra, setExtra] = useState<Card[]>([])
  const [more, setMore] = useState(true)
  const list = useAsync(async () => { setExtra([]); const r = await explore({ q: query, topic, sort }); setMore(r.length === 30); return r }, [query, topic, sort])
  const [busy, run] = useSubmit()
  const loadMore = () => run(async () => {
    try { const r = await explore({ q: query, topic, sort, offset: (list.data?.length ?? 0) + extra.length }); setExtra(x => [...x, ...r]); setMore(r.length === 30) } catch (e) { toast(errMsg(e)) }
  })
  const all = [...(list.data ?? []), ...extra]
  return (
    <div className="stack" style={{ gap: 12 }}>
      <form className="cx-search" role="search" onSubmit={e => { e.preventDefault(); setQuery(q) }}>
        <Search size={18} aria-hidden />
        <input className="input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search communities" aria-label="Search communities" />
      </form>
      <div className="chips cx-topics" role="group" aria-label="Topic">
        <button type="button" className={`chip${topic === null ? ' on' : ''}`} aria-pressed={topic === null} onClick={() => setTopic(null)}>All</button>
        {INTERESTS.map(t => <button key={t} type="button" className={`chip${topic === t ? ' on' : ''}`} aria-pressed={topic === t} onClick={() => setTopic(topic === t ? null : t)}>{t}</button>)}
      </div>
      <div className="row cx-sort" role="radiogroup" aria-label="Order">
        {([['active', 'Most active'], ['new', 'Newest'], ['members', 'Largest']] as const).map(([k, l]) => (
          <button key={k} type="button" role="radio" aria-checked={sort === k} className={`linklike${sort === k ? ' on' : ''}`} onClick={() => setSort(k)}>{l}</button>))}
      </div>
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={needsUpdate(list.error)} onRetry={list.reload} />
        : !all.length ? <Empty title={query || topic ? 'No communities match' : 'No communities yet'}>{query || topic ? 'Try another word or topic.' : 'Start the first one.'}</Empty>
        : query || topic ? <div className="cx-grid">{all.map(c => <CommunityCard key={c.id} c={c} />)}</div>
        : <div className="cx-cats">{byCategory(all).map(g => (
          <section key={g.category} className="cx-cat" aria-label={g.category}>
            <div className="cx-cat-h">
              <h2 className="t-section">{g.category}</h2>
              <span className="t-meta">{g.rows.length}</span>
              {g.category !== MORE_CATEGORY && <button type="button" className="cx-cat-all" onClick={() => setTopic(g.category)} aria-label={`See all ${g.category} communities`}>See all <ChevronRight size={16} aria-hidden /></button>}
            </div>
            <ul className={`cx-rail${g.rows.length === 1 ? ' one' : ''}`}>{g.rows.map(c => <li key={c.id}><CommunityCard c={c} /></li>)}</ul>
          </section>))}</div>}
      {!list.loading && more && all.length >= 30 && <button className="btn" disabled={busy} onClick={loadMore}>{busy ? 'Loading…' : 'Show more'}</button>}
    </div>
  )
}

const countLine = (c: Card) => [`${c.members} ${c.members === 1 ? 'member' : 'members'}`,
  c.posts_14d ? `${c.posts_14d} ${c.posts_14d === 1 ? 'post' : 'posts'} in 2 weeks` : null,
  c.upcoming_events ? `${c.upcoming_events} upcoming` : null].filter(Boolean).join(' · ')

/** A community card: cover, picture, name, who runs it, real counts, and a join button that asks the database. */
export function CommunityCard({ c }: { c: Card }) {
  const { uid } = useAuth()
  const { url: cover, ok: coverOk } = useArtwork(c.cover_path)
  const { url: pic, ok: picOk } = useArtwork(c.avatar_path)
  const [status, setStatus] = useState(c.my_status)
  const [busy, run] = useSubmit()
  const doJoin = () => run(async () => { try { const s = await joinCommunity(c.id, uid!); setStatus(s); toast(s === 'pending' ? 'Request sent' : `Joined ${c.name}`) } catch (e) { toast(errMsg(e)) } })
  return (
    <article className="cx-card">
      <Link to={`/app/communities/${c.id}`} className="cx-card-link" aria-label={c.name}>
        <span className="cx-cover" style={artStyle(cover, coverOk)} aria-hidden>{!coverOk && <span className="poster-initial">{c.name.charAt(0).toUpperCase()}</span>}</span>
        <span className="cx-card-body">
          <span className="cx-pic" style={artStyle(pic, picOk)} aria-hidden>{!picOk && c.name.charAt(0).toUpperCase()}</span>
          <span className="cx-kicker">{c.visibility === 'private' ? <><Lock size={12} aria-hidden /> Private</> : 'Public'}{c.organization ? ` · ${c.organization.name}` : ''}</span>
          <strong className="cx-name clamp-2">{c.name}</strong>
          {c.description && <span className="cx-desc clamp-2">{c.description}</span>}
          <span className="t-meta">{countLine(c)}</span>
        </span>
      </Link>
      <div className="cx-card-act">
        {status === 'active' ? <Link className="btn sm" to={`/app/communities/${c.id}`}>Open</Link>
          : status === 'pending' ? <span className="t-meta">Request sent</span>
          : status === 'invited' ? <button className="btn primary sm" disabled={busy} onClick={doJoin}>Accept invite</button>
          : status === 'banned' ? null
          : <button className="btn primary sm" disabled={busy} onClick={doJoin}>{c.visibility === 'private' ? 'Ask to join' : 'Join'}</button>}
      </div>
    </article>
  )
}

function Mine({ onNew }: { onNew: () => void }) {
  const list = useAsync(() => mine(), [])
  const [filter, setFilter] = useState<'all' | 'unread' | 'running'>('all')
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={needsUpdate(list.error)} onRetry={list.reload} />
  const rows = list.data ?? []
  if (!rows.length) return <Empty title="You haven't joined a community" action={<button className="btn primary" onClick={onNew}>Start one</button>}>Explore communities and join the ones you care about.</Empty>
  const shown = rows.filter(c => filter === 'all' || (filter === 'unread' ? c.unread > 0 : ['owner', 'admin', 'manager', 'moderator'].includes(c.my_role ?? '')))
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="chips" role="group" aria-label="Show">
        {([['all', 'All'], ['unread', 'Unread'], ['running', 'You help run']] as const).map(([k, l]) => <button key={k} type="button" className={`chip${filter === k ? ' on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
      </div>
      {!shown.length ? <p className="t-support">Nothing here.</p> : <ul className="cx-mine">{shown.map(c => <MineRow key={c.id} c={c} />)}</ul>}
    </div>
  )
}

function MineRow({ c }: { c: MyCard }) {
  const { url: pic, ok: picOk } = useArtwork(c.avatar_path)
  return (
    <li>
      <Link to={`/app/communities/${c.id}`} className="cx-mine-row">
        <span className="cx-pic sm" style={artStyle(pic, picOk)} aria-hidden>{!picOk && c.name.charAt(0).toUpperCase()}</span>
        <span className="grow stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="row" style={{ gap: 6 }}><strong className="clamp-1">{c.name}</strong>{c.notify === 'mute' && <BellOff size={14} aria-label="Muted" />}</span>
          <span className="t-meta clamp-1">{c.my_status === 'pending' ? 'Request sent' : c.my_status === 'invited' ? 'You are invited' : roleLabel(c.my_role)}{c.next_event ? ` · Next: ${c.next_event.title}, ${dayTime(c.next_event.starts_at)}` : ''}</span>
          {c.announcement && <span className="cx-ann clamp-1"><Megaphone size={13} aria-hidden /> {c.announcement.body}</span>}
        </span>
        {c.unread > 0 && <span className="cx-badge" aria-label={`${c.unread} unread`}>{c.unread >= 99 ? '99+' : c.unread}</span>}
      </Link>
    </li>
  )
}

const dayTime = (d: string) => new Date(d).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function ActivitiesTab() {
  const a = useAsync(() => activities(), [])
  const { uid } = useAuth()
  const [busy, run] = useSubmit()
  if (a.loading) return <Spinner />
  if (a.error) return <ErrorState message={needsUpdate(a.error)} onRetry={a.reload} />
  const d = a.data!
  const nothing = !d.events.length && !d.recaps.length && !d.invites.length
  if (nothing) return <Empty title="Nothing coming up">Events, recaps and invites from your communities show up here.</Empty>
  return (
    <div className="stack" style={{ gap: 20 }}>
      {d.invites.length > 0 && <section className="stack" style={{ gap: 8 }} aria-labelledby="cx-inv">
        <h2 id="cx-inv" className="t-section">Invitations</h2>
        {d.invites.map(c => <div key={c.id} className="card row" style={{ gap: 10 }}>
          <span className="grow"><strong>{c.name}</strong><span className="t-meta" style={{ display: 'block' }}>Invited as {roleLabel(c.invited_role)}</span></span>
          <button className="btn primary sm" disabled={busy} onClick={() => run(async () => { try { await joinCommunity(c.id, uid!); toast(`Joined ${c.name}`); a.reload() } catch (e) { toast(errMsg(e)) } })}>Accept</button>
          <button className="btn ghost sm" disabled={busy} onClick={() => run(async () => { try { await leave(c.id); a.reload() } catch (e) { toast(errMsg(e)) } })}>Decline</button>
        </div>)}
      </section>}
      {d.events.length > 0 && <section className="stack" style={{ gap: 8 }} aria-labelledby="cx-ev">
        <h2 id="cx-ev" className="t-section">Upcoming</h2>
        <ul className="cx-agenda">{d.events.map(e => <li key={e.id}><Link to={`/app/plans/${e.id}`} className="cx-agenda-row">
          <span className="cx-date"><b>{new Date(e.starts_at).getDate()}</b>{new Date(e.starts_at).toLocaleString(undefined, { month: 'short' })}</span>
          <span className="grow stack" style={{ gap: 2, minWidth: 0 }}><strong className="clamp-1">{e.title}</strong>
            <span className="t-meta clamp-1">{dayTime(e.starts_at)} · {e.community.name}{e.location ? ` · ${e.location}` : ''}</span></span>
          {e.my_rsvp === 'going' && <span className="chip on" style={{ cursor: 'default' }}>Going</span>}
        </Link></li>)}</ul>
      </section>}
      {d.recaps.length > 0 && <section className="stack" style={{ gap: 8 }} aria-labelledby="cx-rc">
        <h2 id="cx-rc" className="t-section">Recaps</h2>
        <ul className="cx-agenda">{d.recaps.map(r => <li key={r.id}><Link to={`/app/recaps/${r.short_code}`} className="cx-agenda-row">
          <Clapperboard size={20} aria-hidden /><span className="grow stack" style={{ gap: 2 }}><strong className="clamp-1">{r.title}</strong><span className="t-meta">{r.community.name} · {r.state === 'published' ? 'Out now' : r.state === 'collecting' ? 'Add your photos and videos' : 'Happening'}</span></span>
        </Link></li>)}</ul>
      </section>}
    </div>
  )
}

function CreateCommunity({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const { uid } = useAuth()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [rules, setRules] = useState('')
  const [visibility, setVisibility] = useState<'public' | 'private'>('public')
  const [topics, setTopics] = useState<string[]>([])
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const create = () => submit(async () => {
    setErr('')
    if (name.trim().length < 2) return setErr('Give your community a name.')
    const { data, error } = await supabase.from('communities').insert({ name: name.trim(), description: description.trim(), rules: rules.trim(), visibility, topics, created_by: uid }).select('id').single()
    if (error) return setErr(errMsg(error))
    onDone(data.id)
  })
  const rows: [string, string, string][] = [
    ['Name', name || 'No name yet', 'name'], ['About', description || 'Not set', 'about'], ['Privacy', visibility === 'private' ? 'Private — members are approved' : 'Public — anyone can join', 'privacy'],
    ['Topics', topics.join(', ') || 'None', 'topics'], ['Rules', rules || 'None', 'rules'],
  ]
  return (
    <Wizard title="Start a community" onClose={onCancel} dirty={Boolean(name || description || rules || topics.length)} error={err}
      actions={[{ label: 'Create community', primary: true, busy, onClick: create }]}
      steps={[
        { id: 'name', phase: 'Identity', title: 'What is it called?', hint: 'Pick a name people will remember.', check: () => (name.trim().length < 2 ? 'Give your community a name.' : null), body:
          <Field id="c-name" label="Name"><input id="c-name" className="input" value={name} maxLength={80} autoFocus onChange={e => setName(e.target.value)} placeholder="e.g. Cape Town Runners" /></Field> },
        { id: 'about', phase: 'Identity', title: 'What is it about?', hint: 'A sentence or two helps the right people find it.', optional: !description, body:
          <Field id="c-desc" label="Description"><textarea id="c-desc" className="textarea" rows={5} value={description} maxLength={1000} onChange={e => setDescription(e.target.value)} /></Field> },
        { id: 'privacy', phase: 'Access', title: 'Who can join?', body:
          <Choice label="Privacy" value={visibility} onChange={setVisibility} options={[
            { value: 'public', title: 'Public', text: 'Anyone can join and see posts and plans', icon: <Globe2 size={22} /> },
            { value: 'private', title: 'Private', text: 'Anyone can find it and ask to join; only approved members see posts and plans', icon: <Lock size={22} /> }]} /> },
        { id: 'topics', phase: 'Access', title: 'Pick some topics', hint: 'Up to 10. They help people discover your community.', optional: !topics.length, body:
          <Collapse title="Topics" summary={topics.length ? `${topics.length} selected` : 'Tap to choose'} defaultOpen>
            <div className="chips" role="group" aria-label="Topics">{INTERESTS.map(i => <button key={i} type="button" className="chip" aria-pressed={topics.includes(i)} onClick={() => setTopics(c => c.includes(i) ? c.filter(x => x !== i) : c.length < 10 ? [...c, i] : c)}>{i}</button>)}</div>
          </Collapse> },
        { id: 'rules', phase: 'Access', title: 'Any ground rules?', hint: 'Shown to people before they join.', optional: !rules, body:
          <Field id="c-rules" label="Community rules"><textarea id="c-rules" className="textarea" rows={5} value={rules} maxLength={2000} onChange={e => setRules(e.target.value)} /></Field> },
        { id: 'review', phase: 'Review', title: 'Ready to create?', hint: 'Check the details. Tap Change to fix anything.', body: ({ go }) => (
          <dl className="wz-review">{rows.map(([k, v, at]) => <div key={k}><span><dt>{k}</dt><dd>{v}</dd></span><button type="button" onClick={() => go(at)}>Change</button></div>)}</dl>
        ) },
      ]} />
  )
}
