/* VYBE service worker: offline start-up and a bounded picture cache. Registered by src/lib/offlineMode.tsx.
 *
 * - Pages: network first (so a deploy reaches people at once); with no connection, or no answer within 8 s, the last app
 *   shell is served, so the app opens and shows what this device already has instead of an error page.
 * - Built files (/assets/*, content-hashed) and the app's own static files: cache first.
 * - Pictures from storage, R2, the media edge (/m/) and brand media: cache first, keyed by the file's path WITHOUT the signing query, so a fresh
 *   signature for the same file is not downloaded again, and a saved picture still shows offline. At most MEDIA_MAX
 *   pictures (oldest dropped first); nothing over 8 MB; videos are never cached here (they stream).
 * - Never touches API calls, sign-in, uploads, live video or anything that is not a GET.
 * - Pinned pictures (profile pictures, covers, logos, Discover artwork): the app sends {type: 'pin', url} once it shows one,
 *   and it is copied into its own cache (PINNED, at most PINNED_MAX, least recently pinned dropped first), apart from feed
 *   photos, so a long scroll never pushes a face or a cover out. Looked up first, by path, so an expired address still paints.
 * - On sign-out the app sends {type: 'clear-media'} and both picture caches are deleted.
 */
// The shell is versioned on its own: v2 drops copies where a missing built file had been saved as the home page.
const SHELL = 'vybe-shell-v2'
const MEDIA = 'vybe-media-v1'
const PINNED = 'vybe-pinned-v1'
const PINNED_MAX = 1500
const SHELL_KEY = '/__vybe_shell'
const MEDIA_MAX = 400
const SHELL_MAX = 300
const MAX_BYTES = 8 * 1024 * 1024
const NAV_TIMEOUT_MS = 8000

self.addEventListener('install', e => {
  self.skipWaiting()
  e.waitUntil(caches.open(SHELL).then(c => c.add(new Request('/offline.html', { cache: 'reload' }))).catch(() => {}))
})
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('vybe-') && k !== SHELL && k !== MEDIA && k !== PINNED && !k.startsWith('vybe-brand-video-')) await caches.delete(k)
    await self.clients.claim()
  })())
})
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'clear-media') e.waitUntil(Promise.all([caches.delete(MEDIA), caches.delete(PINNED)]))
  if (e.data && e.data.type === 'pin' && typeof e.data.url === 'string') e.waitUntil(pin(e.data.url).catch(() => {}))
})

let pins = 0
async function pin(raw) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') return
  if (!isPicture({ destination: 'image' }, url)) return
  const key = url.origin + url.pathname
  const p = await caches.open(PINNED)
  const had = await p.match(key)
  if (had) { await p.delete(key); await p.put(key, had); return }          // most recently pinned last
  let res = await (await caches.open(MEDIA)).match(key)
  if (!res) {
    const got = await fetch(new Request(raw, { mode: 'cors', credentials: 'omit' }))
    if (!got.ok || got.type === 'opaque' || Number(got.headers.get('content-length') || 0) > MAX_BYTES) return
    res = got
  }
  await p.put(key, res)
  if (++pins % 20 === 0) void trim(PINNED, PINNED_MAX)
}

const isMediaPath = p => p.startsWith('/storage/v1/object/') || p.startsWith('/functions/v1/brand-media/')
function isPicture(req, url) {
  if (req.destination !== 'image') return false
  if (url.hostname.endsWith('.r2.cloudflarestorage.com')) return true
  if (url.origin === self.location.origin && url.pathname.startsWith('/m/media/')) return true      // the media edge (worker/index.ts)
  return isMediaPath(url.pathname)
}

let puts = 0
async function trim(name, max) {
  const c = await caches.open(name), keys = await c.keys()
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i])
}

async function page(req) {
  const c = await caches.open(SHELL)
  try {
    const res = await Promise.race([fetch(req), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), NAV_TIMEOUT_MS))])
    // Every app route serves the same index.html, so one copy is the shell for all of them.
    if (res.ok && res.headers.get('content-type')?.includes('text/html')) await c.put(SHELL_KEY, res.clone())
    return res
  } catch {
    return (await c.match(SHELL_KEY)) || (await c.match('/offline.html')) || Response.error()
  }
}

async function cacheFirst(req, name, key, max) {
  const c = await caches.open(name)
  const hit = await c.match(key)
  if (hit) return hit
  const res = await fetch(req)
  if (res.ok && res.type !== 'opaque' && Number(res.headers.get('content-length') || 0) <= MAX_BYTES) {
    await c.put(key, res.clone())
    if (++puts % 20 === 0) void trim(name, max)
  }
  return res
}

// A built file is never a web page. A host that answers a missing one with index.html must not have that kept, or the screen
// that needs it fails on every reload.
const isPage = res => (res.headers.get('content-type') || '').includes('text/html')
async function asset(req) {
  const c = await caches.open(SHELL)
  const hit = await c.match(req)
  if (hit && !isPage(hit)) return hit
  if (hit) await c.delete(req)
  let res = await fetch(req)
  if (isPage(res)) res = await fetch(req, { cache: 'reload' })          // the browser's own copy may be the bad one
  if (isPage(res)) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
  if (res.ok && res.type !== 'opaque' && Number(res.headers.get('content-length') || 0) <= MAX_BYTES) {
    await c.put(req, res.clone())
    if (++puts % 20 === 0) void trim(SHELL, SHELL_MAX)
  }
  return res
}

async function picture(req, url) {
  const key = url.origin + url.pathname
  const kept = await (await caches.open(PINNED)).match(key)
  if (kept) return kept
  try {
    // Asked for with CORS so the answer can be stored without the large padding opaque answers carry.
    return await cacheFirst(new Request(req.url, { mode: 'cors', credentials: 'omit' }), MEDIA, key, MEDIA_MAX)
  } catch {
    const hit = await (await caches.open(MEDIA)).match(key)
    return hit || fetch(req)
  }
}

self.addEventListener('fetch', e => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (req.mode === 'navigate' && url.origin === self.location.origin) { e.respondWith(page(req)); return }
  if (url.origin === self.location.origin && (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/brand/') || url.pathname.startsWith('/icons/'))) {
    e.respondWith(asset(req).catch(() => fetch(req))); return
  }
  if (isPicture(req, url)) e.respondWith(picture(req, url))
})
