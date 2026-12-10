/* VYBE service worker: offline start-up and a bounded picture cache. Registered by src/lib/offlineMode.tsx.
 *
 * - Pages: network first (so a deploy reaches people at once); with no connection, or no answer within 8 s, the last app
 *   shell is served, so the app opens and shows what this device already has instead of an error page.
 * - Built files (/assets/*, content-hashed) and the app's own static files: cache first.
 * - Pictures from storage, R2, the media edge (/m/) and brand media: cache first, keyed by the file's path WITHOUT the signing query, so a fresh
 *   signature for the same file is not downloaded again, and a saved picture still shows offline. At most MEDIA_MAX
 *   pictures (oldest dropped first); nothing over 8 MB; videos are never cached here (they stream).
 * - Never touches API calls, sign-in, uploads, live video or anything that is not a GET.
 * - On sign-out the app sends {type: 'clear-media'} and the picture cache is deleted.
 */
const VERSION = 'v1'
const SHELL = `vybe-shell-${VERSION}`
const MEDIA = `vybe-media-${VERSION}`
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
    for (const k of await caches.keys()) if (k.startsWith('vybe-') && k !== SHELL && k !== MEDIA) await caches.delete(k)
    await self.clients.claim()
  })())
})
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'clear-media') e.waitUntil(caches.delete(MEDIA))
})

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

async function picture(req, url) {
  const key = url.origin + url.pathname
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
    e.respondWith(cacheFirst(req, SHELL, req, SHELL_MAX).catch(() => fetch(req))); return
  }
  if (isPicture(req, url)) e.respondWith(picture(req, url))
})
