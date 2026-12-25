/**
 * VYBE media edge (the CDN for members' pictures, sounds and stored videos).
 *
 * GET /m/<key>?e=<expiry seconds>&s=<signature>
 *   <key> is the object's key in the private R2 bucket (media/<owner>/<file>). The `media-url` function signs it only after
 *   checking that the caller may see it (media_visible_many), exactly as it signed R2 links before:
 *   s = base64url(HMAC-SHA256(MEDIA_CDN_KEY, "<key>\n<e>")), valid until e (at most a few hours).
 * Nothing is served without a valid, unexpired signature. A valid request is answered from this data centre's cache when the
 * file is there (paths are unique per upload, so a file never changes), otherwise read from R2 through the bucket binding
 * and kept for later. The cache is only reachable through this check: it is never public.
 *
 * Served from the app's own address, so a phone reuses the connection it already has instead of opening one to R2.
 * Only the types VYBE accepts at upload (pictures, sounds, videos) are served, with nosniff and a sandbox policy, so an
 * uploaded file can never run as a page on the app's address. Byte ranges are supported (videos seek and stream).
 *
 * GET /m/_probe?e&s with key "_probe": 204 when the signing key matches and the bucket answers a head() (used when the key
 *   is installed: the media-cdn-key workflow).
 * GET /app, /app/* (the signed-in app, and what the Android and iPhone apps open): the same index.html without the
 * public landing page's prerendered markup and its stylesheet, which only "/" uses (scripts/prerender-landing.mjs).
 * That is one render-blocking stylesheet and the landing text less on every app start. Anything unexpected: unchanged.
 * GET /api/app/release: the newest Android release manifest (release.json, written and checked by android.yml), for the
 *   App Centre. Read from VYBE's GitHub release, validated with the app's own rules (src/lib/releaseManifest.ts) and kept
 *   at this data centre for 5 minutes, so opening the App Centre never reaches the database and rarely leaves Cloudflare.
 *   If GitHub can't be reached, the last good copy is served marked stale; with none, 503: never a made-up answer.
 * Everything else goes to the static app (ASSETS).
 */
import { manifestProblem, type ReleaseManifest } from '../src/lib/releaseManifest'
export interface Env {
  ASSETS: { fetch: (r: Request) => Promise<Response> }
  MEDIA: R2Like
  MEDIA_CDN_KEY?: string
}
interface R2Like {
  head(key: string): Promise<R2Obj | null>
  get(key: string, o?: { range?: { offset: number; length?: number } | { suffix: number }; onlyIf?: Headers }): Promise<R2Obj | null>
}
interface R2Obj { body?: ReadableStream; size: number; etag?: string; httpEtag?: string; httpMetadata?: { contentType?: string }; range?: { offset?: number; length?: number } }

export const SERVABLE = /^(image\/(jpeg|png|webp|gif)|audio\/(mpeg|mp4|x-m4a|aac|wav|x-wav|ogg|opus|flac|webm)|video\/(mp4|quicktime|webm))$/
const KEY = /^media\/[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,200}$/
const MAX_AHEAD_S = 6 * 3600                       // a signature never lives longer than this
const EDGE_TTL_S = 86400

const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export async function sign(secret: string, key: string, e: number): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64url(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${key}\n${e}`)))
}
const same = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0 }

function parseRange(h: string | null, size: number): { offset: number; length: number } | null | 'bad' {
  if (!h) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim())
  if (!m || (m[1] === '' && m[2] === '')) return 'bad'
  let start: number, end: number
  if (m[1] === '') { const n = Number(m[2]); start = Math.max(0, size - n); end = size - 1 }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1) }
  if (start > end || start >= size) return 'bad'
  return { offset: start, length: end - start + 1 }
}

const SAFE = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'same-site' }
const deny = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } })

export async function handleMedia(req: Request, env: Env, cache: Cache | null, now = Date.now()): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405)
  const url = new URL(req.url)
  const key = decodeURIComponent(url.pathname.slice(3))
  const e = Number(url.searchParams.get('e')), s = url.searchParams.get('s') ?? ''
  if (!env.MEDIA_CDN_KEY) return deny(404)
  if (!Number.isInteger(e) || e * 1000 < now || e * 1000 > now + MAX_AHEAD_S * 1000 || !s) return deny(403)
  if (!same(await sign(env.MEDIA_CDN_KEY, key, e), s)) return deny(403)
  // The probe also touches the bucket the way a real read does (head), so a key that matches but a binding or read that
  // fails answers 502, not 204: the key workflow then refuses to switch media-url to the edge.
  if (key === '_probe') { await env.MEDIA.head('media/_probe'); return new Response(null, { status: 204 }) }
  if (!KEY.test(key)) return deny(404)

  const browser = { ...SAFE, 'cache-control': `private, max-age=${Math.max(0, e - Math.floor(now / 1000))}`, 'accept-ranges': 'bytes' }
  const cacheKey = new Request(`https://media.vybe.internal/${key}`)
  const wantsRange = req.headers.get('range')

  // Whole file from this data centre's cache when it is there.
  if (cache && !wantsRange) {
    const hit = await cache.match(cacheKey)
    if (hit) {
      const h = new Headers(hit.headers); for (const [k, v] of Object.entries(browser)) h.set(k, v); h.set('x-vybe-cache', 'hit')
      return new Response(req.method === 'HEAD' ? null : hit.body, { status: 200, headers: h })
    }
  }

  // The object's size and type without its body. Must be head(): R2 refuses a zero-length range
  // ("The requested range is not satisfiable (10039)"), which made every media request a 502 (incident 2026-12-11).
  const head = await env.MEDIA.head(key)
  if (!head) return deny(404)
  const type = head.httpMetadata?.contentType ?? ''
  if (!SERVABLE.test(type)) return deny(404)                       // never serve anything that could run as a page
  const size = head.size
  const range = parseRange(wantsRange, size)
  if (range === 'bad') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}`, ...SAFE } })
  const base = { ...browser, 'content-type': type, ...(head.httpEtag ? { etag: head.httpEtag } : {}) }

  if (range) {
    const part = await env.MEDIA.get(key, { range })
    if (!part) return deny(404)
    return new Response(req.method === 'HEAD' ? null : part.body, { status: 206, headers: { ...base, 'content-length': String(range.length), 'content-range': `bytes ${range.offset}-${range.offset + range.length - 1}/${size}` } })
  }
  const obj = await env.MEDIA.get(key)
  if (!obj?.body) return deny(404)
  const res = new Response(req.method === 'HEAD' ? null : obj.body, { status: 200, headers: { ...base, 'content-length': String(size), 'x-vybe-cache': 'miss' } })
  if (cache && req.method === 'GET' && size <= 50 * 1024 * 1024) {
    const keep = res.clone()
    const h = new Headers(keep.headers); h.set('cache-control', `public, max-age=${EDGE_TTL_S}`)   // the cache's own copy, only reachable through the check above
    await cache.put(cacheKey, new Response(keep.body, { status: 200, headers: h })).catch(() => {})
  }
  return res
}

/** index.html for app routes: drops the landing stylesheet link and the #prerender block (pure, tested). */
export function appShell(html: string): string {
  const out = html
    .replace(/\s*<link rel="stylesheet" href="\/assets\/Landing-[^"]+\.css"\s*\/?>/, '')
    .replace(/\s*<link rel="preload" href="\/assets\/bricolage-grotesque-[^"]+\.woff2"[^>]*>/, '')
    .replace(/<div id="prerender">[\s\S]*?<\/div>\s*(?=<div id="root">)/, '')
  // Only if the result still looks like the app's page; otherwise serve the original.
  return out.includes('<div id="root"></div>') && out.includes('<script') ? out : html
}

/* ---------------------------------------------------------------- release manifest */
export const RELEASE_SOURCE = 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-latest/release.json'
const RELEASE_KEY = 'https://release.vybe.internal/android/v1'
const RELEASE_FRESH_MS = 5 * 60_000
const releaseJson = (body: unknown, status: number, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...extra } })

export async function handleRelease(req: Request, cache: Cache | null, get: typeof fetch = fetch, now = Date.now()): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return releaseJson({ error: 'method' }, 405, { allow: 'GET, HEAD' })
  const kept = cache ? await cache.match(RELEASE_KEY) : undefined
  const keptAt = Number(kept?.headers.get('x-fetched-at') ?? 0)
  let body: { manifest: ReleaseManifest; fetched_at: string; stale: boolean } | null = null
  if (kept && now - keptAt < RELEASE_FRESH_MS) body = { ...(await kept.clone().json()), stale: false }
  if (!body) {
    try {
      const r = await get(RELEASE_SOURCE, { redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { accept: 'application/octet-stream' } })
      const text = r.ok ? await r.text() : ''
      const m = text && text.length < 20_000 ? JSON.parse(text) as ReleaseManifest : null
      const problem = m ? manifestProblem(m) : `upstream ${r.status}`
      if (m && !problem) {
        body = { manifest: m, fetched_at: new Date(now).toISOString(), stale: false }
        if (cache) await cache.put(RELEASE_KEY, new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': 'public, s-maxage=604800', 'x-fetched-at': String(now) } }))
      } else console.error('release manifest rejected', String(problem).slice(0, 80))
    } catch (err) { console.error('release manifest unreachable', String((err as Error)?.message ?? err).slice(0, 120)) }
    if (!body && kept) body = { ...(await kept.clone().json()), stale: true }
  }
  if (!body) return releaseJson({ error: 'unavailable' }, 503, { 'cache-control': 'no-store', 'retry-after': '60' })
  const etag = `"${body.manifest.version}-${body.manifest.apk.sha256.slice(0, 16)}${body.stale ? '-s' : ''}"`
  const headers = { 'cache-control': body.stale ? 'no-store' : 'public, max-age=60', etag }
  if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers })
  return releaseJson(req.method === 'HEAD' ? null : body, 200, headers)
}

async function appPage(req: Request, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(req)
  if (req.method !== 'GET' || res.status !== 200 || !(res.headers.get('content-type') ?? '').includes('text/html')) return res
  const html = await res.text()
  const h = new Headers(res.headers); h.delete('content-length'); h.delete('etag')
  return new Response(appShell(html), { status: 200, headers: h })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname.startsWith('/m/')) {
      const cache = typeof caches !== 'undefined' ? (caches as unknown as { default: Cache }).default : null
      try { return await handleMedia(req, env, cache) } catch (err) {
        // Logged (Workers observability) so a failure is never silent again; the key and signature are never logged.
        console.error('media edge failed', String((err as Error)?.message ?? err).slice(0, 200))
        return deny(502)
      }
    }
    if (url.pathname === '/api/app/release') {
      const cache = typeof caches !== 'undefined' ? (caches as unknown as { default: Cache }).default : null
      try { return await handleRelease(req, cache) } catch { return releaseJson({ error: 'unavailable' }, 503, { 'cache-control': 'no-store' }) }
    }
    if (url.pathname === '/app' || url.pathname.startsWith('/app/')) {
      try { return await appPage(req, env) } catch { return env.ASSETS.fetch(req) }
    }
    const res = await env.ASSETS.fetch(req)
    // A built file that a newer release removed must be "not found", never the home page saved under its name.
    if (url.pathname.startsWith('/assets/') && (res.headers.get('content-type') ?? '').includes('text/html')) {
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } })
    }
    return res
  },
}
