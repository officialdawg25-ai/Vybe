import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { CalendarDays, Play, Radio, X } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { loadSuggestions, type Suggestion } from '../pages/People'
import { discoverEvents, discoverLive, discoverOrgs, shortDate, ORG_KIND_LABEL, type DiscoverEvent, type LiveItem, type OrgCard } from '../lib/discover'
import { fetchPosts } from '../lib/posts'
import { shuffled } from '../lib/feeds'
import { MEMORY_BG, loadRail, type RailItem } from '../lib/social'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { Avatar, useSigned } from '../ui'
import { artStyle, useArtwork } from '../lib/imgCache'
import { FollowButton } from './discover/FollowButton'
import { NameTick } from './VerifiedBadge'
import type { Community, Post } from '../lib/types'
import { dismissRanked, loadRanked, reasonText, type DismissKind, type Reason } from '../lib/suggestions'
import { eventRails, homeMix, whyText, type RankedEvent } from '../lib/eventRanking'
import { home as recapsHome, type Card as RecapCard } from '../lib/recaps'
import { explore as exploreOpps, budgetText, CATEGORIES, label as oppLabel, type Opp } from '../lib/opportunities'
import { RecapTile } from './discover/DiscoverRails'
import { learn, ui } from '../lib/engagement'
import { HOME_RAILS_VERSION, rec, useExposures } from '../lib/exposures'
import { rerank, type RecConfig } from '../lib/recs'
import { surprise } from '../lib/postExtras'

/**
 * Suggestion rails dropped between Home posts, the way other feeds mix in "Suggested for you":
 * people to follow, suggested reels, memories about to expire, plans near you, artists, communities and upcoming lives.
 * Kept calm on purpose: Home shows only a few of them per visit, well apart (see railSlot), a rail needs at least
 * MIN_ITEMS real entries or it stays hidden, and the reader can hide a kind for a week from its header.
 */
export type SuggestionKind = 'people' | 'reels' | 'memories' | 'plans' | 'artists' | 'communities' | 'live' | 'trending' | 'recaps' | 'opportunities' | 'surprise'
export const SUGGESTION_KINDS: SuggestionKind[] = ['people', 'reels', 'memories', 'plans', 'artists', 'communities', 'live', 'trending', 'recaps', 'opportunities', 'surprise']
const MIN_ITEMS = 2, MAX_ITEMS = 8
/** How likely each kind is to come early in a visit (see pickRails): reels and real trends lead more often; any kind can show. */
export const RAIL_WEIGHTS: Partial<Record<SuggestionKind, number>> = { reels: 3, trending: 3, people: 2, plans: 2, recaps: 2, memories: 2 }

// Hidden kinds live in this browser only (a per-reader convenience); storage may be unavailable, so every access is guarded.
const SNOOZE_KEY = 'vybe:home-sug-snooze', SNOOZE_MS = 7 * 864e5
function readSnoozes(): Record<string, number> { try { return JSON.parse(localStorage.getItem(SNOOZE_KEY) ?? '{}') ?? {} } catch { return {} } }
export function snoozedKinds(now = Date.now()): Set<string> {
  return new Set(Object.entries(readSnoozes()).filter(([, until]) => typeof until === 'number' && until > now).map(([k]) => k))
}
function snooze(kind: SuggestionKind) { try { localStorage.setItem(SNOOZE_KEY, JSON.stringify({ ...readSnoozes(), [kind]: Date.now() + SNOOZE_MS })) } catch { /* nothing to remember */ } }

// People, plans and artists come ranked by the database with the reason each was picked (feed_suggestions, migration 27).
// When that has too little (or the database is older), the rail falls back to the plain lists it used before.
type WithReason = { reason?: Reason }
type PersonItem = Suggestion & WithReason
type PlanItem = Pick<DiscoverEvent, 'id' | 'title' | 'starts_at' | 'timezone' | 'city' | 'venue' | 'cover_path' | 'going' | 'friends_going'> & Partial<Pick<DiscoverEvent, 'category_label' | 'org' | 'host'>> & { location?: string | null } & WithReason
type ArtistItem = Pick<OrgCard, 'id' | 'name' | 'slug' | 'kind' | 'avatar_path' | 'followers' | 'following'> & WithReason
type RailRows = { people: PersonItem[]; reels: Post[]; memories: RailItem[]; plans: PlanItem[]; artists: ArtistItem[]; communities: Community[]; live: LiveItem[]
  trending: RankedEvent[]; recaps: RecapCard[]; opportunities: Opp[]; surprise: Post[] }

/** Where distance is measured from: only a place the member chose or has on their profile (Home sets it), never a default city. */
let rankPlace: { lat: number; lng: number } | null = null
export const setSuggestionPlace = (p: { lat: number; lng: number } | null) => { rankPlace = p ? { lat: p.lat, lng: p.lng } : null }
// Personalisation off for Home (Settings): no interest-, friend- or learning-based ranking; plain lists instead.
// Re-rank on (staff first, then everyone): the shared re-rank in lib/recs over every rail's list.
let recState: { personal: boolean; rerank: boolean; fatigue: Set<string> } = { personal: true, rerank: false, fatigue: new Set() }
export const setRecState = (c: Pick<RecConfig, 'personal_home' | 'rerank' | 'fatigue'>) => { recState = { personal: c.personal_home, rerank: c.rerank, fatigue: new Set(c.fatigue) } }
export const rerankOn = () => recState.rerank
const ranked = (uid: string) => (recState.personal ? loadRanked(uid, rankPlace).catch(() => null) : Promise.resolve(null))
const enough = <T,>(list: T[] | undefined) => (list && list.length >= MIN_ITEMS ? list : null)

/** What each rail shows, already filtered, so "does this rail have enough to show" is known before it is placed. */
const LOADERS: { [K in SuggestionKind]: (uid: string) => Promise<RailRows[K]> } = {
  people: async uid => enough((await ranked(uid))?.people.map(p => ({ ...p, follows_me: p.reason.code === 'follows_you', friend: false, mutual: p.reason.code === 'mutual_friends' ? p.reason.n ?? 0 : 0, shared: [] })))
    ?? shuffled((await loadSuggestions(20)) ?? []),
  reels: async uid => (await fetchPosts({ uid, reels: true })).filter(p => p.author !== uid),
  memories: async uid => ((await loadRail()) ?? []).filter(r => r.author.id !== uid).sort((a, b) => a.latest_at.localeCompare(b.latest_at)),
  plans: async uid => enough((await ranked(uid))?.events) ?? shuffled((await discoverEvents({ limit: 10 })) ?? []),
  artists: async uid => enough((await ranked(uid))?.artists.map(a => ({ ...a, following: false })))
    ?? shuffled(((await discoverOrgs({ kinds: ['artist', 'creator'], limit: 16 })) ?? []).filter(o => !o.following)),
  communities: async uid => {
    const [mine, all] = await Promise.all([
      supabase.from('community_members').select('community_id').eq('user_id', uid),
      supabase.from('communities').select('id,name,description,cover_path,topics,visibility').eq('visibility', 'public').order('created_at', { ascending: false }).limit(24),
    ])
    if (mine.error || all.error) return []
    const joined = new Set((mine.data ?? []).map(m => m.community_id as string))
    return shuffled(((all.data ?? []) as Community[]).filter(c => !joined.has(c.id)))
  },
  live: async () => ((await discoverLive()) ?? []).filter(l => l.status === 'scheduled' && l.can_watch),
  // Only real momentum: friends going, this week's trend, what is picking up (migration 74). Nothing else pads it.
  trending: async () => { const r = await eventRails(rankPlace); return r ? homeMix(r) : [] },
  recaps: async uid => (await recapsHome()).public.filter(c => c.owner.id !== uid),
  opportunities: async uid => (await exploreOpps({})).filter(o => o.created_by !== uid),
  // Something different (migration 80): published public posts from outside the reader's circle, picked by the server.
  surprise: async uid => { const ids = await surprise(8); return ids.length ? (await fetchPosts({ uid, ids })).filter(p => p.author !== uid) : [] },
}

// One answer per rail for a couple of minutes, shared by Home's placement check and the rail itself (no second request).
const CACHE_MS = 2 * 60_000
const cache = new Map<string, { at: number; p: Promise<unknown[]> }>()
// How each rail's items are named for the re-rank and the exposure record (same "kind:id" as rec()).
type Spec<T> = { key: (t: T) => string; owner?: (t: T) => string | null | undefined; created?: (t: T) => string | null | undefined }
const SPEC: { [K in SuggestionKind]: Spec<RailRows[K][number]> } = {
  people: { key: t => `profile:${t.id}` }, artists: { key: t => `org:${t.id}` }, memories: { key: t => `profile:${t.author.id}` },
  reels: { key: t => `post:${t.id}`, owner: t => t.author, created: t => t.created_at },
  surprise: { key: t => `post:${t.id}`, owner: t => t.author, created: t => t.created_at },
  plans: { key: t => `event:${t.id}` }, trending: { key: t => `event:${t.id}` }, communities: { key: t => `community:${t.id}` },
  live: { key: t => `live:${t.id}` }, recaps: { key: t => `recap:${t.id}` },
  opportunities: { key: t => `opportunity:${t.id}`, owner: t => t.organization_id ?? t.created_by, created: t => t.published_at ?? t.created_at },
}
function railData<K extends SuggestionKind>(kind: K, uid: string): Promise<RailRows[K]> {
  const key = `${uid}:${kind}:${recState.personal ? 'p' : 'n'}${recState.rerank ? 'r' : ''}`, hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.p as Promise<RailRows[K]>
  const st = recState
  const p = LOADERS[kind](uid)
    .then(rows => (st.rerank ? rerank(rows as RailRows[K][number][], SPEC[kind] as Spec<RailRows[K][number]>, st.fatigue) as RailRows[K] : rows))
    .catch(() => [] as unknown as RailRows[K])   // a failed rail simply is not shown
  cache.set(key, { at: Date.now(), p })
  return p
}
function useRail<K extends SuggestionKind>(kind: K) {
  const { uid } = useAuth()
  return useAsync(() => railData(kind, uid!), [uid, kind])
}

/** Of these kinds (in order), the ones with enough real entries to be worth a rail. All are checked at once. */
export async function railsWithContent(kinds: SuggestionKind[], uid: string): Promise<SuggestionKind[]> {
  const ok = await Promise.all(kinds.map(k => railData(k, uid).then(rows => rows.length >= MIN_ITEMS)))
  return kinds.filter((_, i) => ok[i])
}

/** One rail on Home. `position` is which rail this is on the page (0 first), recorded with what was seen (lib/exposures),
 *  with the version of the Home rail rules and the chance this rail had of being placed here. */
export function FeedSuggestion({ kind, position = 0, version = HOME_RAILS_VERSION, odds }: { kind: SuggestionKind; position?: number; version?: number; odds?: number }) {
  const [gone, setGone] = useState(false)
  const seen = useExposures<HTMLDivElement>('home', kind, [...(rerankOn() ? ['reranked'] : []), ...(recState.personal ? [] : ['not_personalised'])])
  if (gone) return null
  const hide = () => { snooze(kind); setGone(true); learn('rail', kind, -2); ui('home', `rail_hide_${kind}`) }
  // Opening anything in a rail teaches Home that this kind is welcome (lib/engagement); counted once per rail per visit.
  const opened = useRef(false)
  const onOpen = (e: React.MouseEvent) => {
    if (opened.current || !(e.target as HTMLElement).closest('a')) return
    opened.current = true; learn('rail', kind, 1); ui('home', `rail_open_${kind}`)
  }
  return <div ref={seen} onClickCapture={onOpen} className="fsug-wrap" {...rec('rail', kind, position, 'home_rails', [], version, odds)}>{rail(kind, hide)}</div>
}

function rail(kind: SuggestionKind, hide: () => void) {
  switch (kind) {
    case 'people': return <PeopleRail hide={hide} />
    case 'reels': return <ReelsRail hide={hide} />
    case 'memories': return <MemoriesRail hide={hide} />
    case 'plans': return <PlansRail hide={hide} />
    case 'artists': return <ArtistsRail hide={hide} />
    case 'communities': return <CommunitiesRail hide={hide} />
    case 'live': return <LiveRail hide={hide} />
    case 'trending': return <TrendingRail hide={hide} />
    case 'recaps': return <RecapsRail hide={hide} />
    case 'opportunities': return <OpportunitiesRail hide={hide} />
    case 'surprise': return <SurpriseRail hide={hide} />
  }
}

/** "Not interested" is also remembered on the server (other devices, later visits). Best effort: the card is gone either way. */
const notInterested = (kind: DismissKind, id: string) => { void dismissRanked(kind, id).catch(() => {}) }

type Hide = { hide: () => void }
function Rail({ title, seeAll, label, hide, children }: { title: string; seeAll?: string; label?: string; children: React.ReactNode } & Hide) {
  return (
    <section className="fsug" aria-label={label ?? title}>
      <div className="fsug-h">
        <h2 className="fsug-title">{title}</h2>
        {seeAll && <Link to={seeAll} className="fsug-all">See all</Link>}
        <button className="fsug-hide" aria-label={`Hide ${title.toLowerCase()} for a week`} title="Hide for a week" onClick={hide}><X size={16} /></button>
      </div>
      <MotionList>{children}</MotionList>
    </section>
  )
}

// ---------------------------------------------------------------- people
const why = (s: Suggestion) => s.follows_me ? 'Follows you' : s.mutual > 0 ? `${s.mutual} mutual ${s.mutual === 1 ? 'friend' : 'friends'}` : s.shared.length ? `Also into ${s.shared.slice(0, 2).join(' & ')}` : 'Suggested for you'

function PeopleRail({ hide }: Hide) {
  const list = useRail('people')
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const rows = (list.data ?? []).filter(s => !hidden.has(s.id)).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Suggested for you" seeAll="/app/people" label="People suggested for you" hide={hide}>
      {rows.map((s, n) => {
        const name = s.display_name || s.username
        return (
          <li key={s.id} className="fsug-person" {...rec('profile', s.id, n, s.reason ? 'feed_suggestions' : 'shuffle', [s.reason?.code])}>
            <button className="fsug-x" aria-label={`Hide ${name}`} onClick={() => { setHidden(h => new Set(h).add(s.id)); notInterested('profile', s.id) }}><X size={18} /></button>
            <Link to={`/app/u/${s.username}`} className="fsug-person-link">
              <span className="fsug-face"><Avatar size="lg" path={s.avatar_path} uid={s.id} name={name} /></span>
              <span className="fsug-name"><NameTick name={name} profile={s} /></span>
              <span className="t-meta fsug-why clamp-2">{s.reason ? reasonText(s.reason) : why(s)}</span>
            </Link>
            <FollowButton type="profile" id={s.id} following={false} size="md" idleText={s.follows_me ? 'Follow back' : 'Follow'} label={name} className="fsug-follow" />
          </li>
        )
      })}
    </Rail>
  )
}

// ---------------------------------------------------------------- reels
function ReelsRail({ hide }: Hide) {
  const list = useRail('reels')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Suggested reels" seeAll="/app/reels" hide={hide}>
      {rows.map((p, n) => <li key={p.id} className="fsug-tall" {...rec('post', p.id, n, 'recency')}><ReelTile post={p} /></li>)}
    </Rail>
  )
}

function ReelTile({ post }: { post: Post }) {
  const m = post.post_media?.[0]
  const { url: poster, ok } = useArtwork(m?.poster_path ?? m?.display_path ?? null)
  const name = post.profiles.display_name || post.profiles.username
  return (
    <Link to={`/app/reels?start=${post.id}`} className="fsug-item" aria-label={`Reel by ${name}${post.body ? `: ${post.body.slice(0, 60)}` : ''}`}>
      <span className="fsug-card">
        <span className="fsug-art" style={artStyle(poster, ok)} aria-hidden />
        <span className="fsug-play" aria-hidden><Play size={16} fill="currentColor" /></span>
        <span className="fsug-cap"><span className="fsug-kick">Reel</span><span className="fsug-by clamp-2">{post.body || `Reel by ${name}`}</span></span>
      </span>
      <span className="pc by-only"><span className="pc-by clamp-1">by @{post.profiles.username}</span></span>
    </Link>
  )
}

// ---------------------------------------------------------------- memories
/** Memories last a day, so the oldest live ones are the ones about to disappear. */
function MemoriesRail({ hide }: Hide) {
  const list = useRail('memories')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Expiring memories" hide={hide}>
      {rows.map((r, n) => <li key={r.author.id} className="fsug-tall" {...rec('profile', r.author.id, n, 'recency')}><MemoryTile item={r} /></li>)}
    </Rail>
  )
}

function MemoryTile({ item }: { item: RailItem }) {
  const c = item.cover
  const { url: photo, ok } = useArtwork(c?.kind === 'photo' ? c.media_path : null)
  const vid = useSigned(c?.kind === 'video' ? c.media_path : null)
  const name = item.author.display_name || item.author.username
  return (
    <Link to={`/app/memories/${item.author.id}`} className="fsug-item" aria-label={`${name}: ${item.count} ${item.count === 1 ? 'memory' : 'memories'}`}>
      <span className="fsug-card">
        <span className="fsug-art" style={c?.kind === 'text' ? { background: MEMORY_BG[c.bg] ?? MEMORY_BG.violet } : artStyle(photo, ok)} aria-hidden>
          {c?.kind === 'video' && vid && <video src={`${vid}#t=0.1`} muted playsInline preload="metadata" />}
          {c?.kind === 'text' && <span className="fsug-quote clamp-4">{c.text_body}</span>}
        </span>
        <span className={`fsug-ring corner${item.unseen ? ' new' : ''}`}><Avatar size="lg" path={item.author.avatar_path} uid={item.author.id} name={name} /></span>
        <span className="fsug-cap"><span className="fsug-kick">Memory</span><span className="fsug-by clamp-1">{name}</span><span>{item.count} {item.count === 1 ? 'memory' : 'memories'}{item.unseen ? ` · ${item.unseen} new` : ''}</span></span>
      </span>
      <span className="pc by-only"><span className="pc-by clamp-1">by @{item.author.username}</span></span>
    </Link>
  )
}

// ---------------------------------------------------------------- plans
function PlansRail({ hide }: Hide) {
  const list = useRail('plans')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Plans near you" seeAll="/app/discover?mode=events" hide={hide}>
      {rows.map((e, n) => <li key={e.id} className="fsug-tall" {...rec('event', e.id, n, e.reason ? 'feed_suggestions' : 'shuffle', [e.reason?.code])}><PlanTile e={e} /></li>)}
    </Rail>
  )
}

function PlanTile({ e, social: given }: { e: PlanItem; social?: string | null }) {
  const { url: signed, ok } = useArtwork(e.cover_path)
  const where = e.venue || e.city || e.location
  const by = e.org?.name ? `@${e.org.slug}` : e.host ? `@${e.host.username}` : null
  const social = given !== undefined ? given : e.reason && e.reason.code !== 'upcoming' ? reasonText(e.reason) : e.friends_going > 0 ? `${e.friends_going} ${e.friends_going === 1 ? 'friend' : 'friends'} going` : e.going > 0 ? `${e.going} going` : null
  return (
    <Link to={`/app/plans/${e.id}`} className="fsug-item" aria-label={`${e.title}, ${shortDate(e.starts_at, e.timezone)}${where ? `, ${where}` : ''}`}>
      <span className="fsug-card">
        <span className="fsug-art" style={artStyle(signed, ok)} aria-hidden />
        <span className="fsug-date" aria-hidden><CalendarDays size={14} /> {shortDate(e.starts_at, e.timezone)}</span>
        <span className="fsug-cap"><span className="fsug-kick">{e.category_label ?? 'Plan'}</span><span className="fsug-by clamp-2">{e.title}</span>{(where || social) && <span className="clamp-1">{[where, social].filter(Boolean).join(' · ')}</span>}</span>
      </span>
      {by && <span className="pc by-only"><span className="pc-by clamp-1">by {by}</span></span>}
    </Link>
  )
}

// ---------------------------------------------------------------- trending events (migration 74)
function TrendingRail({ hide }: Hide) {
  const list = useRail('trending')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Trending near you" seeAll="/app/discover?f=trending" label="Events trending near you" hide={hide}>
      {rows.map((e, n) => <li key={e.id} className="fsug-tall" {...rec('event', e.id, n, 'event_ranking', e.why.map(w => w.code))}><PlanTile e={{ ...e, location: null, friends_going: e.friends, reason: undefined }} social={whyText(e.why[0])} /></li>)}
    </Rail>
  )
}

// ---------------------------------------------------------------- recaps and opportunities
function RecapsRail({ hide }: Hide) {
  const list = useRail('recaps')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Recaps to watch" seeAll="/app/recaps" hide={hide}>
      {rows.map((c, n) => <li key={c.id} className="fsug-recap" {...rec('recap', c.id, n, 'recency')}><RecapTile c={c} /></li>)}
    </Rail>
  )
}

function OpportunitiesRail({ hide }: Hide) {
  const list = useRail('opportunities')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Opportunities" seeAll="/app/discover/opportunities" hide={hide}>
      {rows.map((o, n) => (
        <li key={o.id} className="fsug-opp" {...rec('opportunity', o.id, n, 'recency')}>
          <Link to={`/app/discover/opportunities/${o.id}`} className="opp-tile">
            <span className="opp-cat">{oppLabel(CATEGORIES, o.category)}</span>
            <b className="clamp-2">{o.title}</b>
            <span className="opp-by clamp-1">{o.organization?.name ?? o.publisher?.display_name ?? o.publisher?.username ?? ''}</span>
            <span className="clamp-1">{o.work_mode === 'remote' ? 'Remote' : o.city || 'In person'}{budgetText(o) ? ` · ${budgetText(o)}` : ''}</span>
          </Link>
        </li>))}
    </Rail>
  )
}

// ---------------------------------------------------------------- artists
function ArtistsRail({ hide }: Hide) {
  const list = useRail('artists')
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const rows = (list.data ?? []).filter(o => !hidden.has(o.id)).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Artists you might like" seeAll="/app/discover?mode=artists" label="Artists suggested for you" hide={hide}>
      {rows.map((o, n) => (
        <li key={o.id} className="fsug-person" {...rec('org', o.id, n, o.reason ? 'feed_suggestions' : 'shuffle', [o.reason?.code])}>
          <button className="fsug-x" aria-label={`Hide ${o.name}`} onClick={() => { setHidden(h => new Set(h).add(o.id)); notInterested('org', o.id) }}><X size={18} /></button>
          <ArtistTile o={o} />
        </li>))}
    </Rail>
  )
}

function ArtistTile({ o }: { o: ArtistItem }) {
  return (
    <>
      <Link to={`/app/pages/${o.slug}`} className="fsug-person-link">
        <span className="fsug-face"><Avatar size="lg" kind="org" path={o.avatar_path} name={o.name} /></span>
        <span className="fsug-name"><NameTick name={o.name} /></span>
        <span className="t-meta fsug-why clamp-2">{ORG_KIND_LABEL[o.kind] ?? o.kind}{o.reason ? ` · ${reasonText(o.reason)}` : o.followers > 0 ? ` · ${o.followers} ${o.followers === 1 ? 'follower' : 'followers'}` : ''}</span>
      </Link>
      <FollowButton type="organization" id={o.id} following={o.following} size="md" label={o.name} className="fsug-follow" />
    </>
  )
}

// ---------------------------------------------------------------- communities
/** Public communities you have not joined yet. */
function CommunitiesRail({ hide }: Hide) {
  const list = useRail('communities')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Communities for you" seeAll="/app/communities" hide={hide}>
      {rows.map((c, n) => <li key={c.id} className="fsug-tall" {...rec('community', c.id, n, 'shuffle')}><CommunityTile c={c} /></li>)}
    </Rail>
  )
}

function CommunityTile({ c }: { c: Community }) {
  const { url: signed, ok } = useArtwork(c.cover_path)
  const { url: pic, ok: picOk } = useArtwork(c.avatar_path ?? null)
  return (
    <Link to={`/app/communities/${c.id}`} className="fsug-item" aria-label={`${c.name}${c.topics?.length ? `, ${c.topics.slice(0, 2).join(' and ')}` : ''}`}>
      <span className="fsug-card">
        <span className="fsug-art" style={artStyle(signed, ok)} aria-hidden>{!ok && <span className="fsug-initial">{c.name.charAt(0).toUpperCase()}</span>}</span>
        <span className="cm-pic small" style={artStyle(pic, picOk)} aria-hidden>{!picOk && c.name.charAt(0).toUpperCase()}</span>
        <span className="fsug-cap"><span className="fsug-kick">Community</span><span className="fsug-by clamp-2">{c.name}</span>{c.topics?.length ? <span className="clamp-1">{c.topics.slice(0, 2).join(' · ')}</span> : null}</span>
      </span>
    </Link>
  )
}

// ---------------------------------------------------------------- upcoming lives
/** Streams scheduled ahead. Ones already live are in "Live now" at the top of Home, so they are not repeated here. */
function LiveRail({ hide }: Hide) {
  const list = useRail('live')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Coming up live" seeAll="/app/discover?mode=live" hide={hide}>
      {rows.map((l, n) => <li key={l.id} className="fsug-tall" {...rec('live', l.id, n, 'schedule')}><LiveTile l={l} /></li>)}
    </Rail>
  )
}

function LiveTile({ l }: { l: LiveItem }) {
  const { url: signed, ok } = useArtwork(l.event.cover_path)
  const when = l.scheduled_for ? shortDate(l.scheduled_for, l.event.timezone) : null
  const by = l.org || l.host
  return (
    <Link to={`/app/live/${l.id}`} className="fsug-item" aria-label={`${l.title}${by ? ` by ${by}` : ''}${when ? `, ${when}` : ''}`}>
      <span className="fsug-card">
        <span className="fsug-art" style={artStyle(signed, ok)} aria-hidden />
        <span className="fsug-date fsug-live" aria-hidden><Radio size={14} /> {when ?? 'Soon'}</span>
        <span className="fsug-cap"><span className="fsug-kick">Live</span><span className="fsug-by clamp-2">{l.title}</span><span className="clamp-1">{l.event.title}</span></span>
      </span>
      {by && <span className="pc by-only"><span className="pc-by clamp-1">by {by}</span></span>}
    </Link>
  )
}

// ---------------------------------------------------------------- something different
/** A few posts from outside the reader's usual circle, so Home isn't only more of the same. Labelled as such. */
function SurpriseRail({ hide }: Hide) {
  const list = useRail('surprise')
  const rows = (list.data ?? []).slice(0, MAX_ITEMS)
  if (rows.length < MIN_ITEMS) return null
  return (
    <Rail title="Something different" label="Something different: posts from outside your usual circle" hide={hide}>
      {rows.map((p, n) => <li key={p.id} className="fsug-tall" {...rec('post', p.id, n, 'discovery_surprise')}><SurpriseTile post={p} /></li>)}
    </Rail>
  )
}

function SurpriseTile({ post }: { post: Post }) {
  const m = post.post_media?.[0]
  const { url: art, ok } = useArtwork(m ? (m.poster_path ?? m.display_path ?? (m.type === 'image' ? m.path : null)) : null)
  const name = post.profiles.display_name || post.profiles.username
  return (
    <Link to={`/app/posts/${post.id}`} className="fsug-item" aria-label={`Post by ${name}${post.body ? `: ${post.body.slice(0, 60)}` : ''}`}>
      <span className={`fsug-card${m ? '' : ' fsug-textcard'}`}>
        {m && <span className="fsug-art" style={artStyle(art, ok)} aria-hidden />}
        <span className="fsug-cap"><span className="fsug-kick">Outside your usual</span><span className="fsug-by clamp-3">{post.body || `A post by ${name}`}</span></span>
      </span>
      <span className="pc by-only"><span className="pc-by clamp-1">by @{post.profiles.username}</span></span>
    </Link>
  )
}

/**
 * A rail that moves by itself: every few seconds it glides one card to the left, and back to the start after the last one.
 * It only moves while on screen, holds still while someone touches, hovers or tabs into it, and never moves for people who
 * asked their device for less motion.
 */
function MotionList({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    let seen = false, held = false, until = 0
    const io = new IntersectionObserver(([e]) => { seen = e.intersectionRatio > 0.6 }, { threshold: [0, 0.6, 1] })
    io.observe(el)
    const hold = () => { held = true }, release = () => { held = false; until = Date.now() + 5000 }
    const on: [string, () => void][] = [['pointerenter', hold], ['pointerdown', hold], ['focusin', hold], ['touchstart', hold], ['pointerleave', release], ['pointercancel', release], ['focusout', release], ['touchend', release]]
    on.forEach(([n, f]) => el.addEventListener(n, f, { passive: true }))
    const t = window.setInterval(() => {
      if (!seen || held || document.hidden || Date.now() < until || el.scrollWidth <= el.clientWidth + 4) return
      const card = el.firstElementChild as HTMLElement | null
      const step = card ? card.getBoundingClientRect().width + 10 : el.clientWidth * 0.6
      el.scrollTo({ left: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 ? 0 : el.scrollLeft + step, behavior: 'smooth' })
    }, 3000)
    return () => { window.clearInterval(t); io.disconnect(); on.forEach(([n, f]) => el.removeEventListener(n, f)) }
  }, [])
  return <ul ref={ref} className="fsug-list">{children}</ul>
}
