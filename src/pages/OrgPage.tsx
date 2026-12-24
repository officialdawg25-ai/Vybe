import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { BadgeCheck, ExternalLink, Globe, MapPin, MessageCircle } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { Feed } from '../components/Feed'
import { FollowButton } from '../components/discover/FollowButton'
import { ORG_KIND_LABEL, useFollowStats } from '../lib/discover'
import { formatEventTime } from '../lib/format'
import { useAsync } from '../lib/hooks'
import { fetchPosts } from '../lib/posts'
import { supabase } from '../lib/supabase'
import { isMissingSchema } from '../lib/tickets'
import { rpc, type Eligibility } from '../lib/booking'
import { LISTING_COLS, optional, type Collection, type Listing } from '../lib/org'
import { EnquirySheet, ItemSheet, ListingGrid } from '../components/org/Shop'
import { Avatar, Empty, ErrorState, Spinner, useSignedState } from '../ui'
import { centreSelected } from '../components/org/centre'
import '../components/org/org.css'

interface Org { id: string; name: string; slug: string; kind: string; description: string; avatar_path: string | null; verified_at: string | null; cover_path?: string | null; website?: string | null; links?: { label: string; url: string }[]; location?: string | null; category?: string | null; capabilities?: string[] | null; primary_tab?: string | null }
const BASE = 'id,name,slug,kind,description,avatar_path,verified_at'
interface Ev { id: string; title: string; starts_at: string; timezone: string; venue: string | null; city: string | null; format: string }
interface Community { id: string; name: string; slug: string; description: string }
type PageTab = 'world' | 'content' | 'showcase' | 'events' | 'community' | 'about'
const LABEL: Record<PageTab, string> = { world: 'World', content: 'Content', showcase: 'Showcase', events: 'Events', community: 'Community', about: 'About' }

/** An organisation's destination on VYBE: who they are, what they make and sell, what is coming up and what they posted. */
export default function OrgPage() {
  const { slug } = useParams()
  const { uid } = useAuth()
  const [params, setParams] = useSearchParams()
  const org = useAsync(async () => {
    const cols = `${BASE},cover_path,website,links,location`
    let r = await supabase.from('organizations').select(`${cols},category,capabilities,primary_tab`).ilike('slug', slug!).maybeSingle()
    if (r.error && isMissingSchema(r.error)) r = await supabase.from('organizations').select(cols).ilike('slug', slug!).maybeSingle()
    if (r.error && isMissingSchema(r.error)) r = await supabase.from('organizations').select(BASE).ilike('slug', slug!).maybeSingle()
    if (r.error) throw r.error
    return r.data as unknown as Org | null
  }, [slug])
  const id = org.data?.id
  const cover = useSignedState(org.data?.cover_path ?? null, { pin: true }).url
  const booking = useAsync(async () => (id ? await rpc<Eligibility>('booking_status', { p_org: id }).catch(() => null) : null), [id])
  const stats = useFollowStats('organization', id ?? '00000000-0000-0000-0000-000000000000')
  const extra = useAsync(async () => {
    if (!id) return null
    const nowIso = new Date().toISOString()
    const ev = () => supabase.from('events').select('id,title,starts_at,timezone,venue,city,format').eq('organization_id', id).eq('status', 'active')
    const [upcoming, past, posts, listings, collections, communities] = await Promise.all([
      ev().gte('starts_at', nowIso).order('starts_at').limit(10),
      ev().lt('starts_at', nowIso).order('starts_at', { ascending: false }).limit(10),
      supabase.from('posts').select('id', { count: 'exact', head: true }).eq('organization_id', id),
      optional<Listing[]>(supabase.from('org_listings').select(LISTING_COLS).eq('organization_id', id).eq('status', 'published').is('removed_at', null).order('featured', { ascending: false }).order('published_at', { ascending: false }).limit(60)).catch(() => null),
      optional<Collection[]>(supabase.from('org_collections').select('id,title,description,status,org_collection_items(listing_id,position)').eq('organization_id', id).eq('status', 'published').limit(12)).catch(() => null),
      supabase.from('communities').select('id,name,slug,description').eq('organization_id', id).limit(12),
    ])
    if (upcoming.error) throw upcoming.error
    return {
      upcoming: (upcoming.data ?? []) as Ev[], past: (past.data ?? []) as Ev[], posts: posts.count ?? 0, listings: Array.isArray(listings) ? listings : [],
      collections: Array.isArray(collections) ? collections : [], communities: (communities.data ?? []) as unknown as Community[],
    }
  }, [id])
  useEffect(() => { document.title = org.data ? `${org.data.name} · VYBE` : 'Page · VYBE' }, [org.data])
  useEffect(() => { if (id) void supabase.rpc('record_org_view', { p_org: id, p_source: new URLSearchParams(location.search).get('from') === 'discover' ? 'discover' : (window.history.state?.idx ?? 0) === 0 ? 'link' : 'app' }).then(() => {}, () => {}) }, [id])
  const [asking, setAsking] = useState(false)

  if (org.loading) return <Spinner />
  if (org.error) return <ErrorState message={org.error} onRetry={org.reload} />
  const o = org.data
  if (!o) return <Empty title="Page not found">It may have been removed or the link is wrong.</Empty>
  const x = extra.data
  const tabs: PageTab[] = ['world', 'content', ...(x?.listings.length ? ['showcase' as const] : []), ...(x && (x.upcoming.length || x.past.length) ? ['events' as const] : []), ...(x?.communities.length ? ['community' as const] : []), 'about']
  const wanted = (params.get('tab') ?? o.primary_tab ?? 'world') as PageTab
  const tab: PageTab = tabs.includes(wanted) ? wanted : 'world'
  const show = (t: PageTab) => setParams(p => { p.set('tab', t); p.delete('item'); return p }, { replace: true })
  const openItem = (l: string | null) => setParams(p => { if (l) p.set('item', l); else p.delete('item'); return p }, { replace: true })
  const item = x?.listings.find(l => l.id === params.get('item'))
  const featured = x?.listings.slice(0, 8) ?? []

  const eventList = (rows: Ev[]) => <div className="list">{rows.map(e => (
    <Link key={e.id} to={`/app/plans/${e.id}`} className="item link" style={{ display: 'block', padding: '12px 4px' }}>
      <div className="t-meta" style={{ color: 'var(--brand)', fontWeight: 600 }}>{formatEventTime(e.starts_at, e.timezone)}</div>
      <div className="t-name">{e.title}</div>
      <div className="t-meta clamp-1">{e.format === 'online' ? 'Online' : [e.venue, e.city].filter(Boolean).join(', ') || 'Location to be announced'}</div>
    </Link>))}</div>
  const about = (
    <ul className="org-meta" aria-label="About this page">
      {o.location && <li><MapPin size={14} aria-hidden /> {o.location}</li>}
      {o.website && <li><a href={o.website} target="_blank" rel="noopener noreferrer nofollow"><Globe size={14} aria-hidden /> {o.website.replace(/^https:\/\//, '').replace(/\/$/, '')}</a></li>}
      {o.links?.map(l => <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer nofollow"><ExternalLink size={14} aria-hidden /> {l.label}</a></li>)}
    </ul>
  )

  return (
    <div className="os os-pub">
      <header className="os-hdr">
        <div className="os-cover" style={cover ? { backgroundImage: `url(${cover})` } : undefined} role={cover ? 'img' : undefined} aria-label={cover ? `${o.name} cover` : undefined} />
        <div className="os-id">
          <Avatar path={o.avatar_path} name={o.name} size="lg" kind="org" />
          <div className="grow">
            <h1 className="t-title">{o.name}{o.verified_at && <BadgeCheck size={20} aria-label="Verified by VYBE" />}</h1>
            <p className="t-meta">@{o.slug} · {o.category || ORG_KIND_LABEL[o.kind] || o.kind}</p>
          </div>
        </div>
        {o.description && <p className="os-desc clamp-2">{o.description}</p>}
        <ul className="os-stats">
          <li><b>{(stats.data?.followers ?? 0).toLocaleString()}</b><span>{stats.data?.followers === 1 ? 'follower' : 'followers'}</span></li>
          {x && <li><b>{x.posts.toLocaleString()}</b><span>publications</span></li>}
          {x && x.listings.length > 0 && <li><b>{x.listings.length}</b><span>listings</span></li>}
          {x && x.upcoming.length + x.past.length > 0 && <li><b>{x.upcoming.length + x.past.length}</b><span>events</span></li>}
        </ul>
        <div className="os-hdr-actions">
          <FollowButton type="organization" id={o.id} following={Boolean(stats.data?.following)} onChange={() => stats.reload()} size="md" label={o.name} />
          {booking.data?.cta === 'book' && <Link className="btn primary" to={`/app/book-artist/${o.slug}`}>Book</Link>}
          <button type="button" className="btn" onClick={() => setAsking(true)}><MessageCircle size={16} aria-hidden /> Enquire</button>
        </div>
      </header>
      <nav ref={centreSelected} className="os-rail" aria-label="Sections of this page">
        {tabs.map(t => <button key={t} type="button" aria-current={tab === t ? 'page' : undefined} onClick={() => show(t)}>{LABEL[t]}</button>)}
      </nav>

      <div className="os-body">
        {extra.loading && !x && <Spinner />}
        {extra.error && <ErrorState message={extra.error} onRetry={extra.reload} />}
        {x && tab === 'world' && <>
          {o.description && <p style={{ whiteSpace: 'pre-wrap' }}>{o.description}</p>}
          {about}
          {featured.length > 0 && <section aria-labelledby="op-hi"><div className="os-head"><h2 id="op-hi" className="t-section">Highlights</h2><button type="button" className="btn sm ghost" onClick={() => show('showcase')}>See all</button></div>
            <ListingGrid rows={featured} onOpen={openItem} rail /></section>}
          <section aria-labelledby="op-ev"><h2 id="op-ev" className="t-section os-sub">Upcoming</h2>
            {x.upcoming.length ? eventList(x.upcoming.slice(0, 3)) : <p className="t-support">Nothing scheduled right now.</p>}</section>
        </>}
        {tab === 'content' && <section aria-label="Publications"><Feed load={cursor => fetchPosts({ uid: uid!, cursor, organizationId: o.id })} deps={[o.id]} empty={{ title: 'No posts yet', text: 'Updates from this page will appear here.' }} /></section>}
        {x && tab === 'showcase' && <section aria-label="Showcase">
          {x.collections.map(c => {
            const rows = [...(c.org_collection_items ?? [])].sort((a, b) => a.position - b.position).map(i => x.listings.find(l => l.id === i.listing_id)).filter((l): l is Listing => Boolean(l))
            return rows.length ? <div key={c.id}><h2 className="t-section os-sub">{c.title}</h2>{c.description && <p className="t-support">{c.description}</p>}<ListingGrid rows={rows} onOpen={openItem} rail /></div> : null
          })}
          <h2 className="t-section os-sub">Everything</h2>
          <ListingGrid rows={x.listings} onOpen={openItem} />
        </section>}
        {x && tab === 'events' && <>
          {x.upcoming.length > 0 && <section aria-label="Upcoming events"><h2 className="t-section">Upcoming</h2>{eventList(x.upcoming)}</section>}
          {x.past.length > 0 && <section aria-label="Past events"><h2 className="t-section os-sub">Past</h2>{eventList(x.past)}</section>}
        </>}
        {x && tab === 'community' && <ul className="os-list" aria-label="Communities">{x.communities.map(c => <li key={c.id}><Link className="os-row" to={`/app/communities/${c.id}`}><span className="grow"><b>{c.name}</b><span className="t-meta clamp-1">{c.description}</span></span><span aria-hidden>›</span></Link></li>)}</ul>}
        {tab === 'about' && <section aria-label="About">
          <p style={{ whiteSpace: 'pre-wrap', marginBottom: 12 }}>{o.description || 'No description yet.'}</p>
          {about}
          <p className="t-meta">{o.verified_at ? 'Verified by VYBE.' : 'This page has not been verified by VYBE.'} <Link to="/app/discover?cat=artists" style={{ textDecoration: 'underline' }}>Find more artists and venues</Link></p>
        </section>}
      </div>
      {item && <ItemSheet key={item.id} listing={item} orgName={o.name} onClose={() => openItem(null)} />}
      {asking && <EnquirySheet orgId={o.id} orgName={o.name} onClose={() => setAsking(false)} />}
    </div>
  )
}
