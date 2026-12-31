import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ui } from '../lib/engagement'
import { Collapse } from '../components/Collapse'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { Flame, LocateFixed, Radio, Search, Ticket } from 'lucide-react'
import { joinCommunity } from '../lib/communities'
import { useAuth } from '../auth/AuthProvider'
import { FriendButton } from '../components/FriendButton'
import { CategoryRail, type Tile } from '../components/discover/CategoryRail'
// The banner is part of the page's first render (it is the largest thing on screen); its data is requested as the page
// starts (prefetchBillboard), so it fills in moments later instead of after a second download.
import { DiscoverHero } from '../components/HomeBillboard'
import { EventPoster } from '../components/discover/EventPoster'
import ShopRail from '../components/org/ShopRail'
import { ResultsView, type Scope } from '../components/discover/ResultsView'
import { LocationControl, useDiscoverScope } from '../components/discover/Scope'
import { INTERESTS, loadRelations } from '../lib/friends'
import { rankByInterest, sharedInterests } from '../lib/feeds'
import { discoverEvents, discoverLive, discoverOrgs, rangeBounds, shortDate, useCategories, type DiscoverEvent, eventOver, onNow, reallyLive } from '../lib/discover'
import { buildTiles, useTileMedia } from '../lib/tiles'
import { OFFLINE_KEYS, readJson, writeJson } from '../lib/offlineMode'
import { isMissingSchema } from '../lib/tickets'
import { prefetchBillboard } from '../lib/promos'
import { useAsync, useSubmit } from '../lib/hooks'
import { useKeptAsync } from '../lib/keptAsync'
import { supabase } from '../lib/supabase'
import { discoverMatches } from '../lib/intelligence'
import { Avatar, Empty, ErrorState, Spinner, errMsg, toast } from '../ui'
import { useArtwork } from '../lib/imgCache'
import { OrgRail, OrgTile } from '../components/discover/OrgRail'
import { OpportunityRail, RecapRail } from '../components/discover/DiscoverRails'
import { DiscussionRail } from '../components/discover/Discussions'
import { eventRails, whyText, RAIL_LABEL, type RailKind, type Why } from '../lib/eventRanking'
import { rec, useExposures } from '../lib/exposures'
import { fewLeft, recConfig, rerank } from '../lib/recs'
import type { Community, PublicProfile } from '../lib/types'
import { NewMusic } from '../components/discover/NewMusic'

export { rangeBounds }
type Person = PublicProfile & { interests: string[]; bio: string }
type Filter = 'foryou' | 'nearby' | 'trending' | 'following'
const FILTERS: { id: Filter; label: string }[] = [{ id: 'foryou', label: 'For you' }, { id: 'nearby', label: 'Nearby' }, { id: 'trending', label: 'Trending' }, { id: 'following', label: 'Following' }]
const ARTISTS = ['artist', 'creator'], VENUES = ['venue'], ORGANISERS = ['organizer', 'business', 'brand']
// Old links (?cat=… or ?mode=…) open the matching category screen.
const LEGACY: Record<string, string> = { concerts: 'music', events: 'things', artists: 'artists', communities: 'communities', live: 'live' }

/**
 * Discover: what's on around a place you choose. The top of the page is the banner, search, place and the four ways of
 * looking (For you, Nearby, Trending, Following); below it, a slowly gliding row of category tiles, each opening that
 * category's own clean screen (nothing is pre-selected or opened in place). Every number shown comes from the database.
 */
export default function Discover() {
  const { profile } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const legacyTopic = params.get('topic')
  const cats = useCategories()
  const media = useTileMedia()
  const filter: Filter = FILTERS.find(f => f.id === params.get('f'))?.id ?? 'foryou'
  const topic = INTERESTS.includes(legacyTopic ?? '') && legacyTopic !== 'Music' ? legacyTopic! : ''
  const s = useDiscoverScope(profile)
  const { scope, place } = s
  // The banner's data starts loading with the page, in parallel with the banner's own code (see prefetchBillboard).
  useState(() => { if (!params.get('cat') && !params.get('mode') && !params.get('f')) prefetchBillboard(place, 'discover') })
  const [q, setQ] = useState('')
  useEffect(() => { document.title = 'Discover · VYBE' }, [])
  const setF = (f: Filter) => setParams(f === 'foryou' ? {} : { f }, { replace: true })
  const open = (id: string) => nav(`/app/discover/c/${LEGACY[id] ?? id}`)

  // One request gives every tile without an admin-chosen cover a real one: the first upcoming plan with artwork in that category.
  const art = useAsync(async () => (await discoverEvents({ ...rangeBounds('any'), lat: scope.lat, lng: scope.lng, radiusKm: scope.radiusKm, limit: 60 }).catch(() => null)) ?? [], [JSON.stringify(scope)])
  // Each card keeps the picture it had last time (this session, else this device) until the new answer is in, so the rail
  // never drops back to plain colours while Discover asks again: it is there on every visit, then follows any change.
  const scopeKey = JSON.stringify(scope)
  const tiles = useMemo<Tile[]>(() => {
    const groupOf = new Map(cats.map(c => [c.slug, c.group_key]))
    let pick: (id: string) => string | null
    if (art.data) {
      const rows = art.data.filter(e => e.cover_path)
      const cover = (id: string) => rows.find(e => id === 'music' ? groupOf.get(e.category ?? '') === 'concerts' : id === 'things' ? true : id === 'online' ? e.format === 'online' : e.category === id)?.cover_path ?? null
      const found = Object.fromEntries(buildTiles(cats).map(t => [t.id, cover(t.id)]).filter((x): x is [string, string] => Boolean(x[1])))
      if (cats.length) keepTileArt(scopeKey, found)
      pick = id => found[id] ?? null
    } else {
      const kept = keptTileArt(scopeKey)
      pick = id => kept[id] ?? null
    }
    return buildTiles(cats).map(t => ({ id: t.id, label: t.label, icon: t.icon, accent: t.accent, media: media.get(t.id) ?? null, art: t.kind === 'events' ? pick(t.id) : null }))
  }, [cats, art.data, media, scopeKey])

  const legacy = params.get('cat') ?? LEGACY[params.get('mode') ?? ''] ?? (legacyTopic === 'Music' ? 'music' : null)
  if (legacy && legacy !== 'all') return <Navigate to={`/app/discover/c/${legacy}`} replace />

  const submit = (e: FormEvent) => { e.preventDefault(); if (q.trim().length >= 2) nav(`/app/search?q=${encodeURIComponent(q.trim())}`) }

  let body: React.ReactNode
  if (filter === 'nearby' && scope.lat == null) body = <NeedPlace onPick={() => s.setKind('place')} onNearMe={s.nearMe} locating={s.locating} />
  else if (filter === 'nearby') body = <ResultsView key="nearby" group="events" q="" scope={scope} preset={{ sort: 'nearest' }} title={`Near ${scope.label}`} />
  else if (filter === 'trending') body = <TrendingView scope={scope} />
  else if (filter === 'following') body = <FollowingView scope={scope} />
  else body = <ForYou scope={scope} topic={topic} placeName={scope.label} setMode={open} />

  return (
    <div className="cols">
      <div className="col-main discover shz">
        {filter === 'foryou' && <DiscoverHero place={place} />}
        <header className="shz-head">
          <h1 className="t-display-sm">Discover</h1>
          <form role="search" aria-label="Search Discover" onSubmit={submit} className="dsearch">
            <Search size={20} aria-hidden />
            <input type="search" aria-label="Search" placeholder="Search events, artists, venues, towns" value={q} onChange={e => setQ(e.target.value)} />
          </form>
          <LocationControl s={s} />
          <div className="dfilters" role="tablist" aria-label="Show">
            {FILTERS.map(f => <button key={f.id} role="tab" type="button" className="dfilter" aria-selected={filter === f.id} onClick={() => setF(f.id)}>{f.id === 'trending' && <Flame size={14} aria-hidden />}{f.label}</button>)}
          </div>
        </header>
        <CategoryRail tiles={tiles} />
        <h2 className="sr-only" aria-live="polite">{FILTERS.find(f => f.id === filter)!.label}</h2>
        {filter === 'foryou' && <NewMusic />}
        {body}
      </div>
      <aside className="col-side" aria-label="Shortcuts">
        <section className="card" aria-labelledby="d-mine">
          <h2 id="d-mine" className="t-section" style={{ marginBottom: 4 }}>Your tickets</h2>
          <p className="t-meta" style={{ marginBottom: 8 }}>QR codes for events you’re going to.</p>
          <Link className="btn sm" to="/app/tickets"><Ticket size={16} aria-hidden /> Open my tickets</Link>
        </section>
        <section className="card" aria-labelledby="d-host">
          <h2 id="d-host" className="t-section" style={{ marginBottom: 4 }}>Host something</h2>
          <p className="t-meta" style={{ marginBottom: 8 }}>Gigs, open mics, meet-ups: publish a plan and let people find it.</p>
          <Link className="btn sm primary" to="/app/plans?new=1">Create an event</Link>
        </section>
      </aside>
    </div>
  )
}

export function NeedPlace({ onPick, onNearMe, locating }: { onPick: () => void; onNearMe: () => void; locating: boolean }) {
  return (
    <Empty title="Nearby needs a place" action={<div className="row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}><button className="btn" onClick={onPick}>Choose a place</button><button className="btn primary" disabled={locating} onClick={onNearMe}><LocateFixed size={16} aria-hidden /> {locating ? 'Locating…' : 'Use my location'}</button></div>}>
      You’re browsing all locations. Pick a town or use your location to see what’s closest first.
    </Empty>
  )
}

/* ------------------------------------------------------------------ Trending */
interface Trend { id: string; title: string; starts_at: string; timezone: string; city: string | null; venue: string | null; cover_path: string | null; going: number; price_from_cents: number | null; trending: boolean; why?: Why[] }

/** One explainable ranking (migration 74): counts of real people (established accounts, the host's own team left out),
 *  split into Trending, Popular, Picking up and Friends going. "All" is the ranked list padded with the soonest plans;
 *  only events with real activity this week carry the Trending label, and every card says why it is there. */
const TREND_TABS: RailKind[] = ['trending', 'momentum', 'friends', 'popular']
function TrendingView({ scope }: { scope: Scope }) {
  const [tab, setTab] = useState<RailKind | 'all'>('all')
  const list = useAsync(async () => {
    const place = scope.lat != null && scope.lng != null ? { lat: scope.lat, lng: scope.lng } : null
    const [{ data, error }, rails, cfg] = await Promise.all([
      supabase.rpc('trending_events', { p_lat: scope.lat ?? null, p_lng: scope.lng ?? null, p_radius_km: scope.radiusKm ?? 100, p_limit: 20 }),
      eventRails(place, scope.radiusKm ?? 100, 20).catch(() => null),
      recConfig(),
    ])
    if (error) { if (isMissingSchema(error)) return null; throw error }
    let all = (Array.isArray(data) ? data : []) as Trend[]
    // Personalisation off (Settings): no friends' or follows' weight. "All" is then the same counts for everyone nearby:
    // trending, picking up and popular, in that order.
    if (!cfg.personal_discover && rails) {
      const seenIds = new Set<string>()
      all = [...rails.trending, ...rails.momentum, ...rails.popular].filter(e => !seenIds.has(e.id) && seenIds.add(e.id)).map(e => ({ ...e, trending: e.hot, why: e.why.filter(w => w.code !== 'friends_going' && w.code !== 'follows_host') }))
    }
    const few = await fewLeft(all.map(t => t.id)).catch(() => new Set<string>())
    return { all, rails, cfg, few }
  }, [JSON.stringify(scope)])
  const cfg = list.data?.cfg
  const seen = useExposures<HTMLOListElement>('discover', `trend_${tab}`, [...(cfg?.rerank ? ['reranked'] : []), ...(cfg && !cfg.personal_discover ? ['not_personalised'] : [])])
  if (list.loading && !list.data) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (list.data === null) return <p className="notice" role="status">Trending needs the latest database update.</p>
  const { all, rails, few } = list.data!
  if (!all.length) return <Empty title={scope.lat != null ? `Nothing coming up near ${scope.label}` : 'Nothing coming up yet'} action={<Link className="btn primary" to="/app/plans?new=1">Host something</Link>}>Try All locations or a wider radius.</Empty>
  const tabs = TREND_TABS.filter(k => (rails?.[k].length ?? 0) > 0 && (k !== 'friends' || cfg?.personal_discover !== false))
  const listed: Trend[] = tab === 'all' || !rails ? all : rails[tab].map(e => ({ ...e, trending: e.hot }))
  // The shared re-rank (staff first): plans this person keeps seeing without opening move to the end.
  const shown = cfg?.rerank ? rerank(listed, { key: t => `event:${t.id}` }, new Set(cfg.fatigue)) : listed
  const hot = all.filter(t => t.trending).length
  return (
    <>
      {tabs.length > 0 && (
        <div className="chips d-rail-chips" role="group" aria-label="Kind of trend">
          {(['all', ...tabs] as (RailKind | 'all')[]).map(k => <button key={k} type="button" className="chip" aria-pressed={tab === k} onClick={() => { ui('trending', `tab_${k}`); setTab(k) }}>{k === 'all' ? 'All' : RAIL_LABEL[k]}</button>)}
        </div>)}
      <p className="d-note">{tab === 'friends' ? 'Plans your friends said they’re going to.' : tab === 'popular' ? 'The most people going and holding tickets.' : tab === 'momentum' ? 'More people joined this week than before.' : hot ? `${hot} ${hot === 1 ? 'plan is' : 'plans are'} picking up: counted from different people saying they’re going or buying tickets in the last 7 days.` : 'Nothing is picking up this week yet, so these are the soonest plans.'}</p>
      <ol ref={seen} className="poster-grid" style={{ listStyle: 'none', padding: 0 }}>{shown.map((t, n) => <li key={t.id} {...rec('event', t.id, n, 'event_ranking', t.why?.map(w => w.code))}><TrendPoster t={t} few={few.has(t.id)} /></li>)}</ol>
    </>
  )
}

function TrendPoster({ t, few }: { t: Trend; few?: boolean }) {
  const art = useArtwork(t.cover_path), cover = art.ok ? art.url : null
  const at = new Date(t.starts_at)
  return (
    <Link to={`/app/plans/${t.id}`} className="poster" aria-label={`${t.title}, ${shortDate(t.starts_at, t.timezone)}`}>
      <div className="poster-art" style={cover ? { backgroundImage: `url(${cover})` } : undefined}>
        {!cover && <span className="poster-initial" aria-hidden>{t.title.charAt(0).toUpperCase()}</span>}
        <span className="poster-shade" aria-hidden />
        <span className="poster-date" aria-hidden><b>{new Intl.DateTimeFormat(undefined, { day: 'numeric', timeZone: t.timezone }).format(at)}</b><span>{new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: t.timezone }).format(at)}</span></span>
        {t.trending && <span className="pill-live"><Flame size={12} aria-hidden /> Trending</span>}
        {few && <span className="pill-few">Few tickets left</span>}
        <span className="poster-over">
          <span className="poster-title clamp-2">{t.title}</span>
          {onNow(t) && <span className="poster-line">{onNow(t)}</span>}
          <span className="poster-line clamp-1">{[t.venue, t.city].filter(Boolean).join(', ') || 'Location to be announced'}</span>
          {(whyText(t.why?.[0]) || t.going > 0) && <span className="poster-foot"><b>{whyText(t.why?.[0]) ?? `${t.going} going`}</b></span>}
        </span>
      </div>
    </Link>
  )
}

function LiveTile({ s }: { s: { id: string; title: string; can_watch: boolean; viewers: number | null; host: string | null; org: string | null; event: { id: string; title: string; cover_path: string | null } } }) {
  const art = useArtwork(s.event.cover_path), cover = art.ok ? art.url : null
  return (
    <Link to={s.can_watch ? `/app/live/${s.id}` : `/app/plans/${s.event.id}`} className="poster rail" aria-label={`Live: ${s.title}`}>
      <div className="poster-art" style={cover ? { backgroundImage: `url(${cover})` } : undefined}>
        {!cover && <span className="poster-initial" aria-hidden>{s.event.title.charAt(0)}</span>}
        <span className="poster-shade" aria-hidden />
        <span className="pill-live"><Radio size={12} aria-hidden /> LIVE</span>
        <span className="poster-over">
          <span className="poster-title clamp-2">{s.title}</span>
          <span className="poster-line clamp-1">{s.event.title}</span>
          {s.viewers != null && <span className="poster-foot"><b>{s.viewers}</b> watching</span>}
        </span>
      </div>
      {(s.org || s.host) && <span className="pc by-only"><span className="pc-by clamp-1">by {s.org ?? s.host}</span></span>}
    </Link>
  )
}

/* ------------------------------------------------------------------ Following */
function FollowingView({ scope }: { scope: Scope }) {
  const orgs = useAsync(() => discoverOrgs({ followed: true, limit: 12 }), [])
  return (
    <>
      {(orgs.data?.length ?? 0) > 0 && (
        <section className="d-sec" aria-label="Pages you follow">
          <h2 className="t-section">Pages you follow</h2>
          <ul className="hscroll org-rail">{orgs.data!.map(o => <li key={o.id}><OrgTile o={o} /></li>)}</ul>
        </section>
      )}
      <ResultsView group="events" q="" scope={scope} preset={{ followed: true }} title="From pages you follow" />
    </>
  )
}

/* ------------------------------------------------------------------ For you */
function Rail({ title, to, children }: { title: string; to?: () => void; children: React.ReactNode }) {
  return (
    <section className="d-sec" aria-label={title}>
      <div className="row between"><h2 className="t-section">{title}</h2>{to && <button className="linklike t-meta" onClick={to}>See all</button>}</div>
      <ul className="hscroll poster-rail">{children}</ul>
    </section>
  )
}

/** Rows for the member's matches, in match order. Null when they have no embedding yet. */
async function pickedFor<T extends { id: string }>(kind: 'profile' | 'community', table: string, cols: string): Promise<T[] | null> {
  const m = await discoverMatches(kind, 12)
  if (!m?.length) return null
  let q = supabase.from(table).select(cols).in('id', m.map(x => x.id))
  if (kind === 'community') q = q.eq('visibility', 'public')
  const { data, error } = await q
  if (error) return null
  const rows = new Map(((data ?? []) as unknown as T[]).map(r => [r.id, r]))
  return m.map(x => rows.get(x.id)).filter((r): r is T => !!r)
}

function ForYou({ scope, topic, placeName, setMode }: { scope: Scope; topic: string; placeName: string; setMode: (m: string) => void }) {
  const { uid, profile } = useAuth()
  const mine = profile?.interests ?? []
  const key = JSON.stringify(scope)
  const data = useKeptAsync(`discover:foryou:${key}`, async () => {
    const base = { ...rangeBounds('any'), lat: scope.lat, lng: scope.lng, radiusKm: scope.radiusKm, limit: 10 }
    const [followed, friends, soon, live, orgs] = await Promise.all([
      discoverEvents({ ...base, followed: true }), discoverEvents({ ...base, friends: true }), discoverEvents({ ...base }),
      discoverLive().catch(() => null), discoverOrgs({ limit: 8 }).catch(() => null),
    ])
    return { followed, friends, soon, live, orgs, upgraded: soon !== null }
  }, [key])

  const matched = useRef({ communities: false, people: false })
  const circle = useAsync(async () => {
    const [rels, mem] = await Promise.all([loadRelations(uid!), supabase.from('community_members').select('community_id').eq('user_id', uid!)])
    if (mem.error) throw mem.error
    return { rels, joined: new Set((mem.data ?? []).map(r => r.community_id)) }
  }, [uid])
  // "Picked for you" (VYBE Intelligence): matches from the member's own profile embedding, when one exists.
  // Without one (or with a topic picked) the usual interest rules apply.
  const communities = useAsync(async () => {
    if (!circle.data) return [] as Community[]
    const picked = topic ? null : await pickedFor<Community>('community', 'communities', '*')
    if (picked?.length) { matched.current.communities = true; return picked.filter(c => !circle.data!.joined.has(c.id)).slice(0, 8) }
    matched.current.communities = false
    let query = supabase.from('communities').select('*').eq('visibility', 'public').order('created_at', { ascending: false }).limit(40)
    if (topic) query = query.contains('topics', [topic])
    const { data, error } = await query
    if (error) throw error
    return rankByInterest(((data ?? []) as Community[]).filter(c => !circle.data!.joined.has(c.id)), topic ? [topic] : mine, c => c.topics).slice(0, 4)
  }, [uid, topic, circle.data])
  const people = useAsync(async () => {
    if (!circle.data) return [] as Person[]
    const picked = topic ? null : await pickedFor<Person>('profile', 'profiles', 'id,username,display_name,avatar_path,interests,bio')
    if (picked?.length) { matched.current.people = true; return picked.filter(p => !circle.data!.rels.has(p.id)).slice(0, 8) }
    matched.current.people = false
    let query = supabase.from('profiles').select('id,username,display_name,avatar_path,interests,bio').neq('id', uid!).limit(60)
    if (topic) query = query.contains('interests', [topic]); else if (mine.length) query = query.overlaps('interests', mine)
    const { data, error } = await query
    if (error) throw error
    return rankByInterest(((data ?? []) as Person[]).filter(p => !circle.data!.rels.has(p.id)), topic ? [topic] : mine, p => p.interests).slice(0, 8)
  }, [uid, topic, circle.data])

  if (data.loading && !data.data) return <Spinner />
  if (data.error) return <ErrorState message={data.error} onRetry={data.reload} />
  const d = data.data!, liveNow = (d.live ?? []).filter(s => s.status === 'live' && reallyLive(s))       // d can be the copy kept from days ago
  if (!d.upgraded) return <p className="notice" role="status">Discover is being upgraded on this server. In the meantime, <Link to="/app/plans" style={{ textDecoration: 'underline' }}>browse plans</Link>.</p>
  const nothing = !d.soon?.length && !d.followed?.length && !d.friends?.length
  const seen = new Set<string>()
  const fresh = (rows: DiscoverEvent[] | null | undefined) => (rows ?? []).filter(e => { if (seen.has(e.id) || eventOver(e)) return false; seen.add(e.id); return true })
  const followedRows = fresh(d.followed), friendRows = fresh(d.friends), soonRows = fresh(d.soon)

  return (
    <>
      {liveNow.length > 0 && (
        <section className="d-sec" aria-label="Live now">
          <div className="row between"><h2 className="t-section">Live from events</h2><button className="linklike t-meta" onClick={() => setMode('live')}>See all</button></div>
          <ul className="hscroll poster-rail">{liveNow.slice(0, 6).map(s => (
            <li key={s.id}><LiveTile s={s} /></li>
          ))}</ul>
        </section>
      )}
      {followedRows.length > 0 && <Rail title="From people and pages you follow" to={() => setMode('concerts')}>{followedRows.map(e => <li key={e.id}><EventPoster e={e} rail /></li>)}</Rail>}
      {friendRows.length > 0 && <Rail title="Your friends are going">{friendRows.map(e => <li key={e.id}><EventPoster e={e} rail /></li>)}</Rail>}
      {soonRows.length > 0
        ? <Rail title={scope.lat != null ? `Coming up near ${placeName}` : 'Coming up'} to={() => setMode('events')}>{soonRows.map(e => <li key={e.id}><EventPoster e={e} rail /></li>)}</Rail>
        : nothing && (
          <Empty title={scope.lat != null ? `No plans within ${scope.radiusKm} km of ${placeName}` : 'No plans yet'} action={<div className="row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}><button className="btn" onClick={() => setMode('artists')}>Follow artists and venues</button><Link className="btn primary" to="/app/plans?new=1">Host the first one</Link></div>}>
            Try All locations, a nearby town or a wider radius. VYBE shows only real plans, so a quiet area stays quiet until someone hosts.
          </Empty>
        )}
      {/* One rail per kind of page: who is behind the plans, each card on its own artwork. */}
      <OrgRail title="Artists" kinds={ARTISTS} seeAll={() => setMode('artists')} />
      <OrgRail title="Venues" kinds={VENUES} seeAll={() => setMode('artists')} />
      <OrgRail title="Organisers" kinds={ORGANISERS} seeAll={() => setMode('artists')} />
      <ShopRail />
      {/* People first (who), then what you can do with them (opportunities), then proof of real experiences (recaps). */}
      <OpportunityRail />
      <DiscussionRail />
      <RecapRail />
      {(communities.data?.length ?? 0) > 0 && (
        <section aria-labelledby="d-comms" className="d-sec">
          <div className="row between"><h2 id="d-comms" className="t-section">{matched.current.communities ? 'Communities picked for you' : 'Communities to join'}</h2><button className="linklike t-meta" onClick={() => setMode('communities')}>See all</button></div>
          <ul className="hscroll org-rail">{communities.data!.map(c => <li key={c.id}><CommunityCard c={c} mine={topic ? [topic] : mine} onJoined={circle.reload} /></li>)}</ul>
        </section>
      )}
      {(people.data?.length ?? 0) > 0 && (
        <section aria-labelledby="d-people" className="d-sec">
          <div className="row between"><h2 id="d-people" className="t-section">{matched.current.people ? 'People picked for you' : mine.length ? 'People who share your interests' : 'People to meet'}</h2><Link to="/app/people" className="t-meta">See all</Link></div>
          <ul className="hscroll people" aria-label="Suggested people">
            {people.data!.map(p => (
              <li key={p.id} className="person">
                <Link to={`/app/u/${p.username}`} className="person-link"><Avatar path={p.avatar_path} name={p.display_name || p.username} size="lg" />
                  <span className="t-name clamp-1">{p.display_name || p.username}</span>
                  <span className="t-meta clamp-1">{sharedInterests(topic ? [topic] : mine, p.interests).slice(0, 2).join(' · ') || `@${p.username}`}</span>
                </Link>
                <FriendButton other={p.id} rel={circle.data?.rels.get(p.id)} onChanged={circle.reload} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

/* ------------------------------------------------------------------ Communities */
export function CommunityBrowse({ q, topic }: { q: string; topic: string }) {
  const { uid } = useAuth()
  const [t, setT] = useState(topic)
  const circle = useAsync(async () => {
    const { data, error } = await supabase.from('community_members').select('community_id').eq('user_id', uid!)
    if (error) throw error
    return new Set((data ?? []).map(r => r.community_id as string))
  }, [uid])
  const list = useAsync(async () => {
    let query = supabase.from('communities').select('*').eq('visibility', 'public').order('created_at', { ascending: false }).limit(48)
    if (t) query = query.contains('topics', [t])
    if (q) { const s = q.replace(/[%_,()]/g, ' '); query = query.or(`name.ilike.%${s}%,description.ilike.%${s}%`) }
    const { data, error } = await query
    if (error) throw error
    return (data ?? []) as Community[]
  }, [q, t])
  const chips = useMemo(() => [...new Set([...(INTERESTS)])].slice(0, 15), [])
  return (
    <div>
      <div className="d-filters"><Collapse title="Topics" summary={t || 'All'} defaultOpen={Boolean(t)}><div className="chips" role="group" aria-label="Topic">{chips.map(c => <button key={c} className="chip" aria-pressed={t === c} onClick={() => setT(t === c ? '' : c)}>{c}</button>)}</div></Collapse></div>
      {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : !list.data?.length ? (
        <Empty title="No communities found" action={<Link className="btn primary" to="/app/communities">Start a community</Link>}>Try another topic, or create the first community for it.</Empty>
      ) : <div className="d-grid">{list.data.map(c => <CommunityCard key={c.id} c={c} mine={t ? [t] : []} joined={circle.data?.has(c.id)} onJoined={circle.reload} />)}</div>}
    </div>
  )
}

function CommunityCard({ c, mine, onJoined, joined: already }: { c: Community; mine: string[]; onJoined: () => void; joined?: boolean }) {
  const { uid } = useAuth()
  const [busy, submit] = useSubmit()
  const [joined, setJoined] = useState(false)
  const join = () => submit(async () => {
    let s: 'active' | 'pending'
    try { s = await joinCommunity(c.id, uid!) } catch (e) { return toast(errMsg(e)) }
    setJoined(true); toast(s === 'pending' ? `Asked to join ${c.name}` : `Joined ${c.name}`); onJoined()
  })
  const shared = sharedInterests(mine, c.topics)
  const art = useArtwork(c.cover_path), cover = art.ok ? art.url : null
  return (
    <article className="org-tile">
      <Link to={`/app/communities/${c.id}`} className="org-tile-art" style={cover ? { backgroundImage: `url(${cover})` } : undefined} aria-label={c.name}>
        {!cover && <span className="poster-initial" aria-hidden>{c.name.charAt(0).toUpperCase()}</span>}
        <span className="poster-shade" aria-hidden />
        <span className="poster-over">
          <span className="poster-cat">{c.visibility === 'private' ? 'Private community' : 'Community'}</span>
          <span className="poster-title clamp-2">{c.name}</span>
          {c.topics.length > 0 && <span className="poster-line clamp-1">{c.topics.slice(0, 3).map(t => shared.includes(t) ? `★ ${t}` : t).join(' · ')}</span>}
        </span>
      </Link>
      <div className="org-tile-act">
        {joined || already ? <Link className="btn sm" to={`/app/communities/${c.id}`}>Joined · Open</Link> : <button className="btn primary sm" disabled={busy} onClick={join}>Join</button>}
      </div>
    </article>
  )
}

/**
 * Opportunities live inside Discover (not in the main navigation): a band with the newest open ones and the way in.
 * The entry stays even if the list can't load, so the hub is always reachable.
 */

/* The picture each category card showed last, per place (file paths of event covers), for this account on this device. */
let tileArt: Record<string, Record<string, string>> | null = null
const tileArtAll = () => {
  if (tileArt && readJson(OFFLINE_KEYS.tileArt) == null) tileArt = null      // signed out since: nothing carries over
  return (tileArt ??= readJson<Record<string, Record<string, string>>>(OFFLINE_KEYS.tileArt) ?? {})
}
const keptTileArt = (scope: string) => tileArtAll()[scope] ?? tileArtAll()['last'] ?? {}
function keepTileArt(scope: string, art: Record<string, string>) {
  const all = tileArtAll()
  if (JSON.stringify(all[scope]) === JSON.stringify(art)) return
  tileArt = { [scope]: art, last: art }                 // one place is enough: the one being looked at
  writeJson(OFFLINE_KEYS.tileArt, tileArt)
}
