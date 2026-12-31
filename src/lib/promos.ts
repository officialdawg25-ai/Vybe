import { isOffline, readJson, writeJson } from './offlineMode'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { brandFileUrl, supabase } from './supabase'
import { isMissingSchema } from './tickets'
import { eventEnd } from './discover'
import type { Place } from './location'

/** What the Home billboard may show. Sponsored slides are admin-managed rows; trending slides are computed by the database. */
export type Placement = 'home' | 'discover'
/** sponsored = paid placement (always labelled); house = VYBE's own promotion; announcement = platform news. */
export type SlideKind = 'sponsored' | 'house' | 'announcement'
export interface PromoSlide {
  id: string; advertiser: string; title: string; subtitle: string; cta_label: string; cta_url: string
  media_type: 'image' | 'video' | null; media_path: string | null; poster_path: string | null
  focal_x: number; focal_y: number; accent: string; sound: 'none' | 'chime'; city: string | null; priority: number
  kind?: SlideKind; placements?: Placement[]; ends_at?: string | null
}

/** The disclosure line every slide carries, so paid placements are never mistaken for VYBE's own content (and vice versa). */
export const slideLabel = (s: Pick<PromoSlide, 'kind' | 'advertiser'>) =>
  s.kind === 'house' ? 'From VYBE' : s.kind === 'announcement' ? 'VYBE announcement' : `Sponsored${s.advertiser ? ` · ${s.advertiser}` : ''}`

/**
 * Shown when a placement has nothing live: VYBE's own, truthful promotions (no invented advertisers or partners).
 * They are never tracked as impressions.
 */
export const HOUSE: Record<Placement, PromoSlide> = {
  home: { id: 'house-home', kind: 'house', advertiser: '', title: 'Life is better together', subtitle: 'Host a plan and let your people find it.', cta_label: 'Host a plan', cta_url: '/app/plans?new=1', media_type: null, media_path: null, poster_path: null, focal_x: 50, focal_y: 50, accent: '#6a4cff', sound: 'none', city: null, priority: 0 },
  discover: { id: 'house-discover', kind: 'house', advertiser: '', title: 'Discover what moves you', subtitle: 'Concerts, events, artists and communities near you.', cta_label: 'Explore events', cta_url: '/app/discover?mode=events', media_type: null, media_path: null, poster_path: null, focal_x: 50, focal_y: 50, accent: '#e0457b', sound: 'none', city: null, priority: 0 },
}
export const isHouse = (s: PromoSlide) => s.id.startsWith('house-')
export interface TrendingEvent {
  id: string; title: string; starts_at: string; timezone: string; city: string | null; venue: string | null
  cover_path: string | null; going: number; price_from_cents: number | null; trending: boolean; score: number
}
export interface HeroSettings { trending_enabled: boolean; max_trending: number; autoplay_ms: number; sponsored_every: number }
export const DEFAULT_SETTINGS: HeroSettings = { trending_enabled: true, max_trending: 5, autoplay_ms: 7000, sponsored_every: 3 }

export type BillboardItem =
  | { kind: 'sponsored'; key: string; slide: PromoSlide }
  | { kind: 'trending'; key: string; event: TrendingEvent }

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d)
export const normaliseSettings = (raw: unknown): HeroSettings => {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    trending_enabled: typeof r.trending_enabled === 'boolean' ? r.trending_enabled : true,
    max_trending: num(r.max_trending, 0, 10, 5), autoplay_ms: num(r.autoplay_ms, 3000, 20000, 7000), sponsored_every: num(r.sponsored_every, 2, 6, 3),
  }
}

/** Only same-app paths and https links are ever followed; anything else is dropped. */
export const safeLink = (url: string): { href: string; external: boolean } | null =>
  /^\/app\/[A-Za-z0-9/_?=&.%-]*$/.test(url) ? { href: url, external: false } : /^https:\/\/\S+$/.test(url) ? { href: url, external: true } : null

/**
 * Trending first (that is what the billboard is for), with a sponsored slide after every (sponsored_every − 1) trending ones.
 * Slides ranked by priority. If there are sponsored slides but the rule never placed one, one closes the loop.
 */
export function buildPlaylist(trending: TrendingEvent[], slides: PromoSlide[], s: HeroSettings, city?: string): BillboardItem[] {
  const spons = slides.filter(x => !x.city || !city || x.city.toLowerCase() === city.toLowerCase()).sort((a, b) => b.priority - a.priority)
  const trend = (s.trending_enabled ? trending : []).slice(0, s.max_trending)
  if (!trend.length) return spons.map(slide => ({ kind: 'sponsored', key: `s-${slide.id}`, slide }))
  const out: BillboardItem[] = []
  let si = 0
  trend.forEach((event, i) => {
    out.push({ kind: 'trending', key: `t-${event.id}`, event })
    if ((i + 1) % Math.max(1, s.sponsored_every - 1) === 0 && si < spons.length) { out.push({ kind: 'sponsored', key: `s-${spons[si].id}`, slide: spons[si] }); si++ }
  })
  if (si === 0 && spons.length) out.push({ kind: 'sponsored', key: `s-${spons[0].id}`, slide: spons[0] })
  return out
}

const BASE_COLS = 'id,advertiser,title,subtitle,cta_label,cta_url,media_type,media_path,poster_path,focal_x,focal_y,accent,sound,city,priority,ends_at'

/** Live slides for one placement. Before the campaigns migration (no placements column) only Home has slides. */
// Only published slides inside their dates. Row Level Security also lets admins and an organisation's campaign managers read
// drafts and finished slides (for the portals); without this filter they saw those in the public billboard.
async function liveSlides(placement: Placement) {
  const now = new Date().toISOString(), notEnded = `ends_at.is.null,ends_at.gt."${now}"`
  const r = await supabase.from('promo_slides').select(`${BASE_COLS},kind,placements`).eq('status', 'live').lte('starts_at', now).or(notEnded)
    .contains('placements', [placement]).order('priority', { ascending: false }).limit(20)
  if (!r.error || !isMissingSchema(r.error)) return r
  return placement === 'home' ? supabase.from('promo_slides').select(BASE_COLS).eq('status', 'live').lte('starts_at', now).or(notEnded).order('priority', { ascending: false }).limit(20) : { data: [], error: null }
}
/**
 * A slide that advertises a plan leaves with the plan: it is dropped once the plan has ended or been cancelled, and an open
 * billboard drops it at the moment it ends, whatever end date the campaign itself has. A plan the viewer can't read keeps its slide.
 */
type PlanTime = { id: string; status: string; starts_at: string; ends_at: string | null }
const planOf = (url: string) => /\/plans\/([0-9a-f-]{36})/i.exec(url)?.[1].toLowerCase()
export function withPlanEnds(slides: PromoSlide[], plans: PlanTime[], now = Date.now()): PromoSlide[] {
  const by = new Map(plans.map(p => [p.id, p]))
  return slides.flatMap(s => {
    const p = by.get(planOf(s.cta_url) ?? '')
    if (!p) return [s]
    const end = Math.min(eventEnd(p), s.ends_at ? Date.parse(s.ends_at) : Infinity)
    return p.status === 'cancelled' || p.status === 'completed' || end < now ? [] : [{ ...s, ends_at: new Date(end).toISOString() }]
  })
}
async function dropEnded(slides: PromoSlide[]): Promise<PromoSlide[]> {
  const ids = [...new Set(slides.map(s => planOf(s.cta_url)).filter((x): x is string => !!x))]
  if (!ids.length) return slides
  const { data } = await supabase.from('events').select('id,status,starts_at,ends_at').in('id', ids)
  return withPlanEnds(slides, (Array.isArray(data) ? data : []) as PlanTime[])
}
/** How often an open billboard re-checks for new, changed or withdrawn campaigns (also when the tab comes back). */
export const BILLBOARD_REVALIDATE_MS = 5 * 60_000
/** Slides still inside their dates at `now` (a slide that ends while the page is open drops out at its end time). */
export const stillRunning = <T extends { ends_at?: string | null }>(slides: T[], now: number) => slides.filter(s => !s.ends_at || Date.parse(s.ends_at) > now)
export const promoUrl = brandFileUrl

/**
 * Loads everything a placement needs. Each source fails soft: a missing migration or network blip hides that source, never
 * the page. Home mixes trending plans with slides; Discover shows only slides placed there.
 */
// A request started early (prefetchBillboard) is handed to the first useBillboard that asks for the same thing, once.
const early = new Map<string, Promise<BillboardSources>>()
type BillboardSources = [Awaited<ReturnType<typeof hero>>, Awaited<ReturnType<typeof liveSlides>>, { data: unknown; error: { code?: string; message: string } | null }]
const hero = () => supabase.rpc('home_hero_settings')
const sourceKey = (place: Place, placement: Placement) => `${placement}|${placement === 'home' ? `${place.lat},${place.lng}` : ''}`
const loadSources = (place: Place, placement: Placement) => Promise.all([
  hero(),
  liveSlides(placement),
  placement === 'home' ? supabase.rpc('trending_events', { p_lat: place.lat, p_lng: place.lng, p_radius_km: 60, p_limit: 10 }) : Promise.resolve({ data: [], error: null }),
]) as Promise<BillboardSources>
/**
 * Starts the billboard's data requests now, so they run while the billboard's code is still downloading instead of after
 * it (the page calls this as soon as it renders). Used once, then forgotten; a later visit asks again.
 */
export function prefetchBillboard(place: Place, placement: Placement) {
  const k = sourceKey(place, placement)
  if (!early.has(k)) early.set(k, loadSources(place, placement))
}

const BILLBOARD_KEY = 'vybe:billboard:v1'
interface BillboardData { settings: ReturnType<typeof normaliseSettings>; slides: PromoSlide[]; trending: TrendingEvent[]; at: number }

/*
 * Stale-while-revalidate (the HTTP caching model of RFC 5861, applied to the billboard's data):
 * - The last billboard this device showed for a placement is kept, in memory for the session and on the device across
 *   launches. A billboard renders it on its first frame: no skeleton, no wait, whether the app was just opened, someone
 *   just signed in, or they switched from Home to Discover.
 * - A fresh answer is always asked for at the same time, and replaces what is shown as soon as it arrives (a campaign an
 *   admin ended drops out within that one request). With no connection the kept answer simply stays.
 * - Both placements share this cache: while one screen is open, the other's billboard is fetched in the background
 *   (warmBillboard), media included, so the next screen opens on a billboard that is already there.
 */
const kept = new Map<Placement, BillboardData>()
const keptFor = (placement: Placement): BillboardData | null => kept.get(placement) ?? readJson<BillboardData>(`${BILLBOARD_KEY}:${placement}`)
const inflight = new Map<string, Promise<BillboardData | null>>()

/** Fetches a placement's billboard and, when every source answered, keeps it. Null when it could not be fetched. */
function refresh(place: Place, placement: Placement): Promise<BillboardData | null> {
  const k = sourceKey(place, placement)
  let p = inflight.get(k)
  if (p) return p
  p = (async () => {
    if (isOffline()) return null
    const pre = early.get(k); early.delete(k)
    const [cfg, slides, trend] = await (pre ?? loadSources(place, placement))
    for (const x of [cfg, slides, trend]) if (x.error && !isMissingSchema(x.error)) console.warn('billboard source unavailable', x.error.message)
    const failed = [cfg, slides, trend].some(x => x.error && !isMissingSchema(x.error))
    if (failed && keptFor(placement)) return null
    const out: BillboardData = {
      settings: normaliseSettings(cfg.data),
      slides: await dropEnded(((slides.data ?? []) as PromoSlide[]).filter(s => !!safeLink(s.cta_url))),
      trending: (Array.isArray(trend.data) ? trend.data : []) as TrendingEvent[],
      at: Date.now(),
    }
    kept.set(placement, out)
    if (!failed) writeJson(`${BILLBOARD_KEY}:${placement}`, out)
    return out
  })().catch(() => null).finally(() => inflight.delete(k))
  inflight.set(k, p)
  return p
}

/** The media a billboard will show first, fetched ahead: pictures decoded, posters and clips kept on the device. */
async function warmMedia(d: BillboardData, allowVideo: boolean) {
  const { preload, warmVideo } = await import('./imgCache')
  const slides = stillRunning(d.slides, Date.now()).slice(0, 4)
  for (const s of slides) {
    if (s.poster_path) await preload(promoUrl(s.poster_path))
    if (!s.media_path) continue
    if (s.media_type === 'video') { if (allowVideo) await warmVideo(promoUrl(s.media_path)) }
    else await preload(promoUrl(s.media_path))
  }
}

/**
 * Fetches another screen's billboard in the background and gets its first slides' media ready, so switching to that
 * screen shows it at once. Clips only when the data mode allows autoplaying video.
 */
export function warmBillboard(place: Place, placement: Placement, allowVideo: boolean) {
  const cur = keptFor(placement)
  const fresh = cur && Date.now() - cur.at < BILLBOARD_REVALIDATE_MS ? Promise.resolve(cur) : refresh(place, placement).then(d => d ?? cur)
  return fresh.then(d => (d ? warmMedia(d, allowVideo) : undefined)).catch(() => undefined)
}

export function useBillboard(place: Place, placement: Placement = 'home') {
  const [data, setData] = useState<BillboardData | null>(() => keptFor(placement))
  const [loading, setLoading] = useState(() => !data)
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    const now = keptFor(placement)
    if (now) setData(d => (d === now ? d : now))
    void refresh(place, placement).then(d => { if (!live) return; if (d) setData(d); setLoading(false) })
    return () => { live = false }
  }, [place.lat, place.lng, placement, round]) // eslint-disable-line react-hooks/exhaustive-deps
  // Fresh campaigns without a reload: re-check every few minutes while the page is visible, and on return to the tab.
  const [tick, setTick] = useState(0)
  const at = useRef(0); at.current = data?.at ?? 0
  useEffect(() => {
    const due = () => Date.now() - at.current > BILLBOARD_REVALIDATE_MS
    const t = window.setInterval(() => { setTick(x => x + 1); if (document.visibilityState === 'visible' && due()) setRound(x => x + 1) }, 60_000)
    const vis = () => { if (document.visibilityState === 'visible' && due()) setRound(x => x + 1) }
    document.addEventListener('visibilitychange', vis)
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', vis) }
  }, [])
  const items = useMemo(() => {
    if (!data) return []
    const list = buildPlaylist(data.trending, stillRunning(data.slides, Date.now()), data.settings, place.name.split(',')[0].replace(/^Near /, ''))
    return list.length ? list : [{ kind: 'sponsored', key: `h-${placement}`, slide: HOUSE[placement] } as BillboardItem]
  }, [data, place.name, placement, tick])
  return { items, settings: data?.settings ?? DEFAULT_SETTINGS, loading: loading && !data }
}

/** Counts a view once per slide per page session; the database dedupes per member per day on top. */
const counted = new Set<string>()
export function track(slideId: string, kind: 'impression' | 'click') {
  if (slideId.startsWith('house-')) return
  const k = `${kind}:${slideId}`
  if (kind === 'impression' && counted.has(k)) return
  counted.add(k)
  void supabase.rpc('promo_track', { p_slide: slideId, p_kind: kind }).then(() => {}, () => {})
}

export const BILLBOARD_SOUND_KEY = 'vybe:billboard-sound'
export function useBillboardSound() {
  const [on, setOn] = useState(() => { try { return localStorage.getItem(BILLBOARD_SOUND_KEY) !== '0' } catch { return true } })
  const set = (v: boolean) => { setOn(v); try { localStorage.setItem(BILLBOARD_SOUND_KEY, v ? '1' : '0') } catch { /* storage unavailable */ } }
  return [on, set] as const
}

export function useReducedMotion() {
  const [r, setR] = useState(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const m = matchMedia('(prefers-reduced-motion: reduce)'), f = () => setR(m.matches)
    m.addEventListener('change', f); return () => m.removeEventListener('change', f)
  }, [])
  return r
}
export const useLatest = <T,>(v: T) => { const r = useRef(v); r.current = v; return r }

/** True while at least half of the element is on screen: an impression is only counted for a slide someone could see. */
export function useInView<T extends Element>(ref: RefObject<T | null>) {
  const [v, setV] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') { setV(true); return }
    const io = new IntersectionObserver(([e]) => setV(e.isIntersecting && e.intersectionRatio >= 0.5), { threshold: [0, 0.5, 1] })
    io.observe(el); return () => io.disconnect()
  }, [ref])
  return v
}

/**
 * Checks a creative's first bytes against its declared type (JPEG, PNG, WebP, MP4, WebM), so a renamed file of another
 * kind is refused before upload. The storage bucket also restricts types and size on the server.
 */
export async function sniffCreative(file: File): Promise<'image' | 'video' | null> {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const at = (o: number, ...xs: number[]) => xs.every((x, i) => b[o + i] === x)
  const ascii = (o: number, t: string) => [...t].every((c, i) => b[o + i] === c.charCodeAt(0))
  if (file.type === 'image/jpeg' && at(0, 0xff, 0xd8, 0xff)) return 'image'
  if (file.type === 'image/png' && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image'
  if (file.type === 'image/webp' && ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image'
  if (file.type === 'video/mp4' && ascii(4, 'ftyp')) return 'video'
  if (file.type === 'video/webm' && at(0, 0x1a, 0x45, 0xdf, 0xa3)) return 'video'
  return null
}
