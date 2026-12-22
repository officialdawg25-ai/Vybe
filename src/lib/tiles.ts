import { useEffect, useState } from 'react'
import {
  Baby, Drama, GraduationCap, Handshake, HeartHandshake, Laugh, Mic, MicVocal, Moon, Music2, Palette, Radio, Shapes, Sparkles, Star, Tent, Trophy,
  UsersRound, UtensilsCrossed, Wifi, Wrench, type LucideIcon,
} from 'lucide-react'
import { brandFileUrl, supabase } from './supabase'
import { putObject } from './media'
import type { Category } from './discover'

/**
 * Discover's category tiles. Event categories come from the admin-configured list (a new category gets a tile without a
 * code change); the others are fixed destinations. Each tile's cover is, in order: the picture or video an admin chose
 * (discover_tiles, public brand bucket), the artwork of a real upcoming plan in that category, or the tile's colour and icon.
 */
export interface TileDef { id: string; label: string; blurb: string; icon: LucideIcon; accent: string; kind: 'events' | 'artists' | 'communities' | 'live' }

const ICONS: Record<string, LucideIcon> = {
  concerts: MicVocal, festivals: Tent, comedy: Laugh, theatre: Drama, 'open-mic': Mic, nightlife: Moon, 'arts-culture': Palette, sports: Trophy,
  workshops: Wrench, networking: Handshake, food: UtensilsCrossed, family: Baby, student: GraduationCap, community: HeartHandshake, other: Shapes,
}
const ACCENTS = ['#e0457b', '#7c4dff', '#f08a24', '#1f9d8b', '#3b6fe0', '#c2410c', '#0f766e', '#9333ea', '#be123c', '#2563eb', '#b45309', '#0e7490', '#4d7c0f', '#a21caf', '#475569']
export const FIXED_TILES = ['music', 'things', 'artists', 'communities', 'live', 'online'] as const

export function buildTiles(cats: Category[]): TileDef[] {
  return [
    { id: 'music', label: 'Concerts & music', blurb: 'Gigs, shows and DJ sets', icon: Music2, accent: '#e0457b', kind: 'events' },
    { id: 'things', label: 'Things to do', blurb: 'Everything happening around you', icon: Sparkles, accent: '#7c4dff', kind: 'events' },
    ...cats.map((c, i): TileDef => ({ id: c.slug, label: c.label, blurb: c.group_key === 'concerts' ? 'Concerts & shows' : 'Events', icon: ICONS[c.slug] ?? Shapes, accent: ACCENTS[i % ACCENTS.length], kind: 'events' })),
    { id: 'artists', label: 'Artists & venues', blurb: 'Follow who’s behind the plans', icon: Star, accent: '#b45309', kind: 'artists' },
    { id: 'communities', label: 'Communities', blurb: 'Groups that meet up', icon: UsersRound, accent: '#0f766e', kind: 'communities' },
    { id: 'live', label: 'Live from events', blurb: 'Watch what’s on right now', icon: Radio, accent: '#be123c', kind: 'live' },
    { id: 'online', label: 'Online', blurb: 'Join from anywhere', icon: Wifi, accent: '#2563eb', kind: 'events' },
  ]
}

/* ------------------------------------------------------------- admin covers */
export interface TileMedia { path: string; url: string; video: boolean }
const VIDEO = /\.(mp4|webm)$/i
const publicUrl = brandFileUrl
/*
 * Covers paint at once: the last list of covers is kept on the device (public file paths of the brand bucket: no member
 * data), so Discover shows the admin's pictures on its first frame instead of colours while the list is asked for again.
 * The fresh list then replaces it (a cover an admin changed or removed follows within that one request).
 */
const KEPT = 'vybe:tile-media:v1'
const toMedia = (rows: [string, string][]) => new Map(rows.map(([id, path]) => [id, { path, url: publicUrl(path), video: VIDEO.test(path) }]))
function kept(): Map<string, TileMedia> | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEPT) ?? 'null') as unknown
    return Array.isArray(v) ? toMedia(v.filter((r): r is [string, string] => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string')) : null
  } catch { return null }
}
let last: Map<string, TileMedia> | null = null
/** The covers known right now, without waiting: this session's answer, else the device's copy, else none. */
export const peekTileMedia = () => (last ??= kept()) ?? new Map<string, TileMedia>()
let cache: Promise<Map<string, TileMedia>> | null = null
export const loadTileMedia = () => (cache ??= (async () => {
  const { data, error } = await supabase.from('discover_tiles').select('id,media_path')
  if (error) { cache = null; return peekTileMedia() }   // offline or not upgraded yet: keep what the device has (else tiles fall back to event art)
  const rows = ((data ?? []) as { id: string; media_path: string | null }[]).filter(r => r.media_path).map(r => [r.id, r.media_path!] as [string, string])
  try { localStorage.setItem(KEPT, JSON.stringify(rows)) } catch { /* storage full or blocked */ }
  return (last = toMedia(rows))
})())
export const resetTileMedia = () => { cache = null }
const same = (a: Map<string, TileMedia>, b: Map<string, TileMedia>) => a.size === b.size && [...a].every(([k, v]) => b.get(k)?.path === v.path)
export function useTileMedia() {
  const [m, setM] = useState<Map<string, TileMedia>>(peekTileMedia)
  useEffect(() => { let live = true; loadTileMedia().then(x => { if (live) setM(cur => (same(cur, x) ? cur : x)) }); return () => { live = false } }, [])
  return m
}
/**
 * Once the app is idle after start-up: the cover list is refreshed and every cover fetched ahead, one at a time so it never
 * competes with the screen: pictures decoded, and (when the data mode allows autoplaying video) clips kept on the device
 * with lib/imgCache, so the first visit to Discover (and each category page) paints and plays them at once.
 */
export async function warmTileMedia(preload: (url: string) => Promise<boolean>, warmVideo?: (url: string) => Promise<boolean>) {
  const m = await loadTileMedia()
  for (const t of m.values()) if (!t.video) await preload(t.url)
  if (warmVideo) for (const t of m.values()) if (t.video) await warmVideo(t.url)
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' }
/** Admins only (the database refuses everyone else). Replaces the previous file, which is then removed from storage. */
export async function setTileMedia(id: string, file: File | null, onProgress?: (sent: number, total: number) => void) {
  const before = (await loadTileMedia()).get(id)?.path
  let path: string | null = null
  if (file) {
    const ext = EXT[file.type]
    if (!ext) throw new Error('Use a JPG, PNG or WebP picture, or an MP4 or WebM video.')
    if (file.size > 50 * 1024 * 1024) throw new Error('Files must be 50 MB or smaller.')
    path = `discover/${crypto.randomUUID()}.${ext}`
    await putObject('brand', path, file, file.type, { onProgress })
  }
  const { error } = path
    ? await supabase.from('discover_tiles').upsert({ id, media_path: path, updated_at: new Date().toISOString() })
    : await supabase.from('discover_tiles').delete().eq('id', id)
  if (error) { if (path) await supabase.storage.from('brand').remove([path]); throw error }
  if (before && before !== path) await supabase.storage.from('brand').remove([before])
  resetTileMedia()
}
