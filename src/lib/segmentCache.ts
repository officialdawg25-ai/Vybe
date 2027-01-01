import type Hls from 'hls.js'
import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext, LoaderStats } from 'hls.js'
import { OFFLINE_KEYS, VIDEO_CLEARED, readJson, writeJson } from './offlineMode'

/**
 * Watched video stays on the phone. Every piece of an adaptive video (lib/stream) that has been played is kept, so watching
 * it again, swiping back to it or reopening the app takes it from the phone: no download, no wait, and nothing for VYBE to
 * pay for a second time.
 *
 *  - A piece is filed under the video's own id, never its address: the address carries a signature that changes every hour.
 *    The signature is not stored; permission to watch is still asked of the server (lib/stream) before anything plays.
 *  - The list of qualities is shown from the phone and refreshed behind the scenes, because Stream adds qualities later.
 *    The list of pieces is kept only once it is final, and pieces never change.
 *  - At most MAX_BYTES, and a quarter of the free space; the videos watched longest ago go first. After signing out it
 *    waits on a phone for the same person, and is deleted for anyone else (lib/offlineMode, clearOfflineData).
 * The cache name does not start with "vybe-": the service worker clears those when it updates.
 */
export const SEGMENTS = 'reel-segments-v1'
export const MAX_BYTES = 300 * 1024 * 1024
const MARK = '__SIGNED__'

interface Kept { bytes: number; at: number; /** Height of a quality that is here from start to end. */ full?: number }
type Index = Record<string, Kept>
let index: Index | null = null
const idx = () => (index ??= readJson<Index>(OFFLINE_KEYS.segments) ?? {})
let saving = 0
if (typeof window !== 'undefined') window.addEventListener(VIDEO_CLEARED, () => { window.clearTimeout(saving); index = {} })
const save = () => { window.clearTimeout(saving); saving = window.setTimeout(() => writeJson(OFFLINE_KEYS.segments, idx()), 500) }
const usable = () => typeof caches !== 'undefined'

/** Pure: the video id and signature in a signed Stream address, and the key its content is kept under. */
export function parseSigned(url: string): { id: string; token: string; key: string } | null {
  const m = /^https:\/\/[^/]+\/([\w-]+\.([\w-]+)\.[\w-]+)\/(.+)$/.exec(url)
  if (!m) return null
  try {
    const sub = (JSON.parse(atob(m[2].replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub
    return sub ? { id: sub, token: m[1], key: `https://segments.vybe/${sub}/${m[3].split(m[1]).join(MARK)}` } : null
  } catch { return null }
}
/** Pure: which videos to drop so that `need` more bytes fit, longest unwatched first; never the one being watched. */
export function toDrop(ix: Index, need: number, cap: number, keep: string): string[] {
  let total = Object.values(ix).reduce((n, k) => n + k.bytes, 0) + need
  const out: string[] = []
  for (const [id, k] of Object.entries(ix).sort((a, b) => a[1].at - b[1].at)) { if (total <= cap) break; if (id !== keep) { out.push(id); total -= k.bytes } }
  return out
}
export const keptFull = (id: string) => idx()[id]?.full ?? null

let cap: number | null = null
async function limit() {
  if (cap != null) return cap
  try { const e = await navigator.storage?.estimate?.(); if (e?.quota) return (cap = Math.min(MAX_BYTES, Math.max(0, (e.quota - (e.usage ?? 0)) * 0.25))) } catch { /* unknown */ }
  return (cap = MAX_BYTES)
}
export async function dropVideo(id: string) {
  delete idx()[id]; save()
  if (!usable()) return
  const c = await caches.open(SEGMENTS), pre = `https://segments.vybe/${id}/`
  for (const r of await c.keys()) if (r.url.startsWith(pre)) await c.delete(r)
}
async function put(p: { id: string; token: string; key: string }, data: ArrayBuffer | string) {
  try {
    const bytes = typeof data === 'string' ? data.length : data.byteLength, most = await limit()
    if (!bytes || bytes > most) return
    for (const id of toDrop(idx(), bytes, most, p.id)) await dropVideo(id)
    const c = await caches.open(SEGMENTS), had = await c.match(p.key)
    await c.put(p.key, new Response(typeof data === 'string' ? data.split(p.token).join(MARK) : data))
    const k = (idx()[p.id] ??= { bytes: 0, at: 0 })
    if (!had) k.bytes += bytes
    k.at = Date.now(); save()
  } catch { /* storage full or blocked: it simply streams */ }
}
async function get(p: { id: string; token: string; key: string }, text: boolean): Promise<ArrayBuffer | string | null> {
  if (!idx()[p.id]) return null
  try {
    const r = await (await caches.open(SEGMENTS)).match(p.key)
    if (!r) return null
    idx()[p.id].at = Date.now(); save()
    return text ? (await r.text()).split(MARK).join(p.token) : await r.arrayBuffer()
  } catch { return null }
}
const isList = (s: string) => s.startsWith('#EXTM3U')
const isFinal = (s: string) => s.includes('#EXT-X-ENDLIST')

type Ctx = LoaderContext
type LoaderClass = new (c: HlsConfig) => Loader<Ctx>
/** hls.js's own loader with the phone's copy in front of it. `rate`: the current speed estimate (bits per second). */
export function keepingLoader(Base: LoaderClass, rate: () => number): LoaderClass {
  return class extends Base {
    private gone = false
    load(ctx: Ctx, cfg: LoaderConfiguration, cb: LoaderCallbacks<Ctx>) {
      const p = usable() && !ctx.rangeEnd ? parseSigned(ctx.url) : null, text = ctx.responseType !== 'arraybuffer'
      if (!p) return super.load(ctx, cfg, cb)
      const fromNet = (quiet = false) => super.load(ctx, cfg, {
        ...cb,
        onSuccess: (r, s, c, n) => {
          const d = r.data as ArrayBuffer | string
          if (typeof d === 'string') { if (isList(d) && (isFinal(d) || d.includes('#EXT-X-STREAM-INF'))) void put(p, d) }
          else void put(p, d.slice(0))                     // a copy: hls.js hands the original to its worker
          if (!quiet) cb.onSuccess(r, s, c, n)
        },
      })
      void get(p, text).then(hit => {
        if (this.gone) return
        if (hit == null) { fromNet(); return }
        // Timed as if it had come at the current speed: the phone's copy says nothing about the connection.
        const s = (this as unknown as { stats: LoaderStats }).stats, now = performance.now(), size = typeof hit === 'string' ? hit.length : hit.byteLength
        s.loading.start = now - (size * 8000) / Math.max(rate(), 1e5); s.loading.first = s.loading.start; s.loading.end = now
        s.loaded = s.total = size; s.chunkCount = 1
        ;(ctx as { kept?: boolean }).kept = true
        cb.onSuccess({ url: ctx.url, data: hit, code: 200 }, s, ctx, null)
        if (typeof hit === 'string' && !isFinal(hit)) void fetch(ctx.url).then(r => (r.ok ? r.text() : '')).then(t => { if (isList(t)) void put(p, t) }).catch(() => {})
      })
    }
    abort() { this.gone = true; super.abort() }
    destroy() { this.gone = true; super.destroy() }
  }
}

/* The hls.js player behind each <video>, so a watched reel can be completed for offline viewing. */
const players = new WeakMap<HTMLVideoElement, { player: Hls; url: string }>()
export const registerPlayer = (v: HTMLVideoElement, player: Hls, url: string) => { players.set(v, { player, url }) }
export const unregisterPlayer = (v: HTMLVideoElement) => { players.delete(v) }

/**
 * Makes the video playing in `v` whole on this phone: the quality with the most pieces already here is completed, so only
 * what is missing is fetched (nothing, usually). Null when it isn't an adaptive video here or a piece can't be had.
 */
export async function keepWhole(v: HTMLVideoElement): Promise<{ hls: string; id: string } | null> {
  const at = players.get(v), top = at && parseSigned(at.url)
  if (!at || !top || !usable()) return null
  const { player, url } = at
  const c = await caches.open(SEGMENTS)
  const urls = (d?: { fragments: { url?: string; byteRange?: number[]; initSegment?: { url?: string } | null }[] }) =>
    (d ? [...new Set(d.fragments.flatMap(f => [f.initSegment?.url, f.url]).filter((u): u is string => !!u))] : [])
  const missing = async (us: string[]) => { const out: string[] = []; for (const u of us) { const p = parseSigned(u); if (!p || !(await c.match(p.key))) out.push(u) } return out }
  let best: { need: string[]; all: number; height: number } | null = null
  for (const l of player.levels) {
    const all = urls(l.details as never); if (!all.length) continue
    const need = await missing(all)
    if (!best || need.length / all.length < best.need.length / best.all) best = { need, all: all.length, height: l.height }
  }
  if (!best) return null
  const need = [...best.need, ...await missing(urls(player.audioTracks[player.audioTrack]?.details as never))]
  for (const u of need) {
    const p = parseSigned(u); if (!p) return null
    const r = await fetch(u); if (!r.ok) return null
    await put(p, await r.arrayBuffer())
    if (!(await c.match(p.key))) return null
  }
  const k = idx()[top.id]; if (!k) return null
  k.full = best.height; save()
  return { hls: url, id: top.id }
}
/** Tests only. */
export const _resetSegments = () => { index = {}; cap = null }
