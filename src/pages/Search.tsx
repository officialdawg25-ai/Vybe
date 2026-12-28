import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { PostCard } from '../components/PostCard'
import { Avatar, Empty, ErrorState, Spinner, Tabs } from '../ui'
import { formatEventTime } from '../lib/format'
import type { Community, EventRow, Post, PublicProfile } from '../lib/types'
import { hitTarget, inOrder, searchAll, searchIds, searchPeople, type SearchHit } from '../lib/network'
import { ui } from '../lib/engagement'
import { LookingFor } from '../components/LookingFor'

const KIND_LABEL: Record<SearchHit['kind'], string> = { person: 'Person', plan: 'Plan', community: 'Community', opportunity: 'Opportunity', service: 'Service' }

type Tab = 'all' | 'people' | 'posts' | 'plans' | 'communities'
const RECENT = 'vybe.recent-searches'
const recent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT) ?? '[]') } catch { return [] } }
const remember = (q: string) => { try { localStorage.setItem(RECENT, JSON.stringify([q, ...recent().filter(x => x !== q)].slice(0, 6))) } catch { /* storage unavailable */ } }
/** Strip characters that carry meaning in PostgREST filter syntax or LIKE patterns. */
export const clean = (q: string) => q.replace(/[,()%*_\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)

export default function Search() {
  const { uid } = useAuth()
  const [params, setParams] = useSearchParams()
  const q = clean(params.get('q') ?? '')
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'people' ? 'people' : 'all')
  const [allMissing, setAllMissing] = useState(false)
  const [input, setInput] = useState(q)
  useEffect(() => { document.title = 'Search · VYBE' }, [])
  useEffect(() => setInput(q), [q])

  const res = useAsync(async () => {
    if (q.length < 2) return null
    // Matching ids come from search_ids (update 131), which applies the same visibility rules; the rows are read under RLS: private posts, invite-only plans and blocked users never appear.
    if (tab === 'all') {
      const hits = await searchAll(q, 40)
      if (hits === null) { setAllMissing(true); setTab('people'); return null }
      return hits
    }
    if (tab === 'people') return searchPeople<PublicProfile & { bio: string }>(q, 'id,username,display_name,avatar_path,bio')
    if (tab === 'posts') {
      const ids = await searchIds('post', q)
      if (ids && !ids.length) return []
      const from = supabase.from('posts').select('*, profiles:author(id,username,display_name,avatar_path), reactions(count), comments!comments_post_id_fkey(count), mine_reaction:reactions(user_id), mine_save:saves(user_id)').eq('mine_reaction.user_id', uid!)
      const { data, error } = await (ids ? from.in('id', ids) : from.ilike('body', `%${q}%`)).order('created_at', { ascending: false }).limit(20)
      if (error) throw error; return data as unknown as Post[]
    }
    if (tab === 'plans') {
      const ids = await searchIds('plan', q)
      if (ids && !ids.length) return []
      const from = supabase.from('events').select('*, profiles:host(id,username,display_name,avatar_path)').eq('status', 'active')
      const { data, error } = await (ids ? from.in('id', ids) : from.or(`title.ilike.%${q}%,location.ilike.%${q}%`)).order('starts_at').limit(25)
      if (error) throw error; return ids ? inOrder(data as unknown as EventRow[], ids) : data as unknown as EventRow[]
    }
    const { data, error } = await supabase.from('communities').select('*').or(`name.ilike.%${q}%,description.ilike.%${q}%`).limit(25)
    if (error) throw error; return data as Community[]
  }, [q, tab])

  const submit = (e: FormEvent) => { e.preventDefault(); const c = clean(input); if (c.length >= 2) { remember(c); setParams({ q: c }, { replace: true }) } }

  const rows = res.data as any[] | null
  return (
    <>
      <h1 className="sr-only">Search</h1>
      <form role="search" aria-label="Search results" onSubmit={submit} className="row" style={{ marginBottom: 12 }}>
        <input className="input" type="search" aria-label="Search VYBE" placeholder="Search people, plans, services, opportunities" value={input} onChange={e => setInput(e.target.value)} autoFocus />
        <button className="btn primary" style={{ flexShrink: 0 }}>Search</button>
      </form>
      <Tabs value={tab} onChange={setTab} items={[...(allMissing ? [] : [{ id: 'all' as Tab, label: 'All' }]), { id: 'people', label: 'People' }, { id: 'posts', label: 'Posts' }, { id: 'plans', label: 'Plans' }, { id: 'communities', label: 'Communities' }]} />
      {tab === 'all' && !allMissing && <LookingFor q={q} />}
      {q.length < 2 ? (
        <div>
          <p className="t-meta">{recent().length ? 'Recent searches' : 'Type at least 2 characters to search.'}</p>
          <div className="chips" style={{ marginTop: 8 }}>{recent().map(r => <button key={r} className="chip" onClick={() => setParams({ q: r })}>{r}</button>)}</div>
        </div>
      ) : res.loading ? <Spinner /> : res.error ? <ErrorState message={res.error} onRetry={res.reload} /> : !rows?.length ? (
        <Empty title={tab === 'all' ? `Nothing found for “${q}”` : `No ${tab} found for “${q}”`}>Check the spelling or try a broader term.</Empty>
      ) : tab === 'all' ? (
        <ul className="list srch-all" aria-label="Results">{(rows as SearchHit[]).map(h => { const t = hitTarget(h); return (
          <li key={`${h.kind}-${h.id}`} className="item row srch-hit">
            {h.kind === 'person' || h.kind === 'service' ? <Avatar path={h.image_path} name={h.kind === 'person' ? h.title : (h.subtitle ?? h.title)} /> : <span className={`srch-kind k-${h.kind}`} aria-hidden>{KIND_LABEL[h.kind].charAt(0)}</span>}
            <div className="grow"><div className="t-meta">{KIND_LABEL[h.kind]}</div><div className="t-name clamp-1">{h.title}</div>{h.subtitle && <div className="t-meta clamp-1">{h.subtitle}</div>}</div>
            <Link to={t.to} className={`btn${h.action === 'open' ? '' : ' primary'} srch-act`} onClick={() => ui('search', `act_${h.kind}`)}>{t.label}</Link>
          </li>) })}</ul>
      ) : tab === 'people' ? (
        <div className="list">{rows.map((p: PublicProfile & { bio: string }) => (
          <Link key={p.id} to={`/app/u/${p.username}`} className="item row link"><Avatar path={p.avatar_path} name={p.display_name || p.username} />
            <div className="grow"><div className="t-name clamp-1">{p.display_name || p.username}</div><div className="t-meta clamp-1">@{p.username}</div></div></Link>))}</div>
      ) : tab === 'posts' ? (
        <div>{rows.map((p: Post) => <PostCard key={p.id} post={p} onChange={n => res.setData(cur => (cur as Post[]).map(x => (x.id === n.id ? n : x)) as never)} onDeleted={id => res.setData(cur => (cur as Post[]).filter(x => x.id !== id) as never)} />)}</div>
      ) : tab === 'plans' ? (
        <div className="list">{rows.map((e: EventRow) => (
          <Link key={e.id} to={`/app/plans/${e.id}`} className="item link" style={{ display: 'block' }}><div className="t-name">{e.title}</div><div className="t-meta">{formatEventTime(e.starts_at, e.timezone)}{e.location ? ` · ${e.location}` : ''}</div></Link>))}</div>
      ) : (
        <div className="list">{rows.map((c: Community) => (
          <Link key={c.id} to={`/app/communities/${c.id}`} className="item link" style={{ display: 'block' }}><div className="t-name">{c.name} {c.visibility === 'private' && <span className="t-meta">· Private</span>}</div><div className="t-meta clamp-1">{c.description}</div></Link>))}</div>
      )}
    </>
  )
}
