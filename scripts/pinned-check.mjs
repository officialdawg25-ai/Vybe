// Pinned pictures (lib/media pinPicture, public/sw.js "vybe-pinned"), in a real browser with the real service worker against a
// MOCKED backend: once a profile picture has been shown, the next visit paints it at once, without the initial letter, even
// while signing a new address is slow and after the old address expired; the picture is not downloaded again; sign-out
// removes it. Build with VITE_SUPABASE_URL=https://mock.supabase.test, serve on BASE_URL (localhost: the service worker runs).
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'

process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'
const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const ME = 'aaaaaaaa-0000-4000-8000-000000000001'
const AV = `${ME}/r2-11111111-2222-4333-8444-555555555555.jpg`
const now = new Date().toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'alice@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: AV, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone' }
const jpg = readFileSync(new URL('../public/og-image.jpg', import.meta.url))

let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'allow' })
await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); if (!localStorage.getItem('sb-mock-auth-token')) localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
const st = { signDelay: 0, round: 1, picGets: 0 }
await ctx.route('https://acct.r2.cloudflarestorage.com/**', route => { st.picGets++; route.fulfill({ status: 200, contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*', 'content-length': String(jpg.length) }, body: jpg }) })
await ctx.route('https://mock.supabase.test/**', async route => {
  const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range' }
  if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
  const json = b => route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
  const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object')
  const p = u.pathname
  if (p === '/functions/v1/media-url') {
    const a = JSON.parse(r.postData() ?? '{}')
    if (a.action !== 'sign') return json({})
    if (st.signDelay) await new Promise(res => setTimeout(res, st.signDelay))
    // Each round signs a different address for the same file, valid for a short time only.
    return json({ urls: Object.fromEntries((a.paths ?? []).map(x => [x, `https://acct.r2.cloudflarestorage.com/media/${x}?X-Amz-Signature=s${st.round}`])), expires: Object.fromEntries((a.paths ?? []).map(x => [x, Date.now() + 3600_000])) })
  }
  if (p === '/rest/v1/rpc/my_profile') return json(me)
  if (p === '/rest/v1/profiles') return json(obj ? me : [me])
  if (p.startsWith('/rest/v1/rpc/')) return json(null)
  return json(obj ? null : [])
})
const page = await ctx.newPage()
await page.goto(`${BASE}/app`)
await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 20000 }).catch(() => {})
check('the service worker controls the app', await page.evaluate(() => Boolean(navigator.serviceWorker?.controller)))
await page.reload()                                         // now under the service worker
await page.waitForFunction(() => navigator.serviceWorker?.controller)
const av = '.compose-bar .avatar-wrap'
await page.waitForSelector(`${av} .avatar-img.ready`, { timeout: 15000 })
await page.waitForTimeout(2500)                             // the pin message and the device list are written
const pinned = await page.evaluate(async () => (await (await caches.open('vybe-pinned-v1')).keys()).map(r => r.url))
check('the profile picture is in the pinned cache, keyed by path (no signature)', pinned.some(u => u.endsWith('.jpg') && !u.includes('?')), pinned.join(' | '))

// Next visit: the old address has expired, signing is slow (4 s) and gives a new address.
st.signDelay = 4000; st.round = 2
await page.evaluate(() => { const k = 'vybe:media-urls:v1'; const m = JSON.parse(localStorage.getItem(k) ?? '{}'); for (const v of Object.values(m)) if (Array.isArray(v)) v[1] = Date.now() - 1000; localStorage.setItem(k, JSON.stringify(m)) })
const gets = st.picGets
await page.reload()
await page.waitForSelector(av, { timeout: 15000 })
await page.waitForTimeout(400)
const early = await page.evaluate(sel => { const w = document.querySelector(sel); const img = w?.querySelector('img'); return { cls: w?.className, initial: w ? getComputedStyle(w.querySelector('.avatar-initial')).visibility : '', loaded: Boolean(img && img.complete && img.naturalWidth > 0), src: img?.getAttribute('src') ?? '' } }, av)
check('next visit: the picture is painted at once while signing is still slow', early.loaded && /has-pic/.test(early.cls) && /Signature=s1/.test(early.src), JSON.stringify(early))
check('…and the letter underneath never shows', early.initial === 'hidden')
await page.waitForTimeout(4500)
const after = await page.evaluate(sel => document.querySelector(sel)?.querySelector('img')?.getAttribute('src') ?? '', av)
check('the new address takes over without a visible change', /Signature=s2/.test(after) && await page.locator(`${av}.has-pic`).count() === 1, after)
check('the picture was not downloaded again', st.picGets === gets, `${st.picGets - gets} downloads`)

// Sign-out removes it from the device.
await page.evaluate(() => { localStorage.removeItem('sb-mock-auth-token') })
await page.evaluate(async () => { navigator.serviceWorker.controller.postMessage({ type: 'clear-media' }); await new Promise(r => setTimeout(r, 500)) })
check('clearing (as sign-out does) empties the pinned cache', !(await page.evaluate(async () => (await caches.keys()).includes('vybe-pinned-v1'))))

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll pinned picture checks passed')
process.exit(failures ? 1 : 0)
