// Offline-first browser checks (service worker + device-kept Home feed), against the MOCKED backend of media-harness.mjs.
// Build with VITE_SUPABASE_URL=https://mock.supabase.test, serve on :4174, then:
//   PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1 MEDIA_DIR=<fixtures> CHROMIUM_PATH=... node scripts/offline-check.mjs
// (the env var lets Playwright's mock routes also answer requests the service worker makes).
import { launch, open, post, AUTHOR } from './media-harness.mjs'

const results = []
const check = (name, ok, extra) => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? `  — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`) }

const b = await launch()
const PHOTO = '70000001-0000-4000-8000-000000000001'
const posts = [
  post(PHOTO, { body: 'Saved photo post', media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }] }),
  ...Array.from({ length: 3 }, (_, i) => post(`${String(700 + i).padStart(8, '0')}-0000-4000-8000-000000000002`, { body: `Text post ${i}`, created_at: new Date(Date.now() - (i + 1) * 60000).toISOString() })),
]
const t = await open(b, '/app', { posts, sw: true })
const imgOk = () => t.page.evaluate(() => [...document.querySelectorAll('.igp-slide img')].some(i => i.complete && i.naturalWidth > 0))

// 1. online: the worker takes control, the photo loads (and is kept)
await t.page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 15000 }).catch(() => {})
check('service worker controls the app', await t.page.evaluate(() => Boolean(navigator.serviceWorker?.controller)))
await t.page.reload(); await t.page.waitForSelector('.igp-slide img', { timeout: 15000 }).catch(() => {})
await t.page.waitForFunction(() => [...document.querySelectorAll('.igp-slide img')].some(i => i.complete && i.naturalWidth > 0), null, { timeout: 15000 }).catch(() => {})
check('online: photo shows', await imgOk())
await t.page.waitForTimeout(2500)              // the device records are written shortly after (debounced)
const kept = await t.page.evaluate(() => ({ feed: Boolean(localStorage.getItem('vybe:feed:v1')), urls: Object.keys(JSON.parse(localStorage.getItem('vybe:media-urls:v1') ?? '{}')).length }))
check('the Home feed and picture addresses are kept on the device', kept.feed && kept.urls > 0, kept)
const cached = await t.page.evaluate(async () => (await (await caches.open('vybe-media-v1')).keys()).map(r => new URL(r.url).pathname))
check('the picture is in the cache, keyed by path without the signature', cached.some(p => p.endsWith('/square.jpg')) && !cached.some(p => p.includes('token')), cached)

// 2. offline cold start: the app opens (no error page), shows the saved posts and the saved photo, and says it is offline
// Playwright's mock routes would still answer API calls with the network off, so refuse them all while offline.
const cut = r => r.abort('internetdisconnected')
await t.ctx.route('https://mock.supabase.test/**', cut)
await t.ctx.setOffline(true)
const t0 = Date.now()
await t.page.reload().catch(() => {})
await t.page.waitForFunction(() => document.body.innerText.includes('Saved photo post'), null, { timeout: 4000 }).catch(() => {})
const shownMs = Date.now() - t0
const body = await t.page.locator('body').innerText().catch(() => '')
if (process.env.SHOTS) await t.page.screenshot({ path: `${process.env.SHOTS}/offline-home.png` })
check('offline: the app opens instead of an error page', !/You’re offline\s*VYBE needs an internet connection/.test(body) && await t.page.locator('#root *').count() > 0, body.slice(0, 120))
check('offline: previously seen posts are shown within 4 s of opening', /Saved photo post/.test(body) && /Text post 0/.test(body), { shownMs })
await t.page.waitForSelector('.billboard .bb-title', { timeout: 4000 }).catch(() => {})
check('offline: the billboard shows its last content (no dark box)', await t.page.locator('.billboard .bb-title').count() >= 1)
check('offline: no raw network error text on screen', !/Failed to fetch|TypeError/.test(body))
await t.page.waitForFunction(() => [...document.querySelectorAll('.igp-slide img')].some(i => i.complete && i.naturalWidth > 0), null, { timeout: 8000 }).catch(() => {})
check('offline: the previously seen photo shows', await imgOk())
check('offline: a connection bar says so (no full-screen error)', await t.page.locator('.conn-banner').count() === 1 && await t.page.locator('.feed-refresh, [role="alert"].error').count() <= 1)

// 3. back online: the bar goes and the feed re-checks the server
let reads = 0
t.page.on('request', r => { if (new URL(r.url()).pathname === '/rest/v1/posts') reads++ })
await t.ctx.unroute('https://mock.supabase.test/**', cut)
await t.ctx.setOffline(false)
await t.page.evaluate(() => window.dispatchEvent(new Event('online')))
await t.page.waitForTimeout(2500)
check('back online: the bar goes away', await t.page.locator('.conn-banner').count() === 0)
check('back online: the feed re-checks the server', reads >= 1, { reads })
check('no page errors', t.errors.length === 0, t.errors)
await t.ctx.close()

await b.close()
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
