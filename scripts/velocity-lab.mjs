// VYBE Velocity lab (lab measurement, never field data). A local production build built with
// VITE_SUPABASE_URL=https://mock.supabase.test runs against a MOCKED backend; feed pictures and avatars are real JPEGs served by
// a real local HTTP server, so Chrome's network emulation applies to them (mocked API answers bypass it, so each gets API_MS
// of simulated server time instead). Phone viewport, CPU slowed 4×.
//
// Per network profile it reports, as medians of RUNS runs:
//   cold   first paint, first post on screen, first feed picture painted, API requests and duplicates, picture bytes
//   warm   the same app opened again in the same browser (service worker, saved feed and pictures on the device)
//   scroll a scripted read of the feed: the share of feed pictures already shown at the moment they enter the screen
//          ("ready on arrival") and how long the others stayed blank
//
//   BASE_URL=http://localhost:4174 NETS=4g,slow RUNS=3 API_MS=600 node scripts/velocity-lab.mjs
// Compare builds only on the same machine with the same settings.
import { chromium } from 'playwright'
import { createServer } from 'node:http'

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const RUNS = Number(process.env.RUNS ?? 3)
const API_MS = Number(process.env.API_MS ?? 600)
const MEDIA_PORT = Number(process.env.MEDIA_PORT ?? 4179)
const NETS = { wifi: { latency: 20, down: 30e6, up: 10e6 }, '4g': { latency: 80, down: 9e6, up: 2e6 }, slow: { latency: 150, down: 1.6e6, up: 0.75e6 }, '2g': { latency: 400, down: 0.4e6, up: 0.2e6 } }
const ME = 'aaaaaaaa-0000-4000-8000-000000000001'
const AUTHORS = Array.from({ length: 6 }, (_, i) => `bbbbbbbb-0000-4000-8000-00000000000${i + 2}`)
const now = Date.now()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(now / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(now / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'a@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', avatar_path: null, onboarded_at: new Date(now).toISOString(), interests: ['Music'], dm_policy: 'friends', notif_prefs: {} }
const profiles = AUTHORS.map((id, i) => ({ id, username: `member${i}`, display_name: `Member ${i}`, avatar_path: `${id}/avatar.jpg`, verified_until: null }))
const POSTS = 30
const posts = Array.from({ length: POSTS }, (_, i) => {
  const a = profiles[i % profiles.length], path = `${a.id}/photo-${i}.jpg`
  return { id: `p${String(i).padStart(3, '0')}`, author: a.id, body: `Post ${i}: an afternoon worth remembering`, media_path: path, media_type: 'image', visibility: 'public', community_id: null, event_id: null,
    created_at: new Date(now - i * 60_000).toISOString(), edited_at: null, organization_id: null, org: null, event: null, profiles: a, reactions: [{ count: 3 }], comments: [{ count: 1 }], mine_reaction: [], mine_save: [],
    post_media: [{ path, type: 'image', display_path: `${a.id}/photo-${i}-display.jpg`, poster_path: null, sort: 0 }], tags: [], is_reel: false }
})

// ---------------------------------------------------------------- real pictures over a real (throttled) connection
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
async function jpeg(w, h, q) {
  const p = await browser.newPage()
  const url = await p.evaluate(([w, h, q]) => {
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d')
    const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#5b3ef0'); g.addColorStop(1, '#f0a35b'); x.fillStyle = g; x.fillRect(0, 0, w, h)
    for (let i = 0; i < 2500; i++) { x.fillStyle = `hsla(${Math.random() * 360},60%,60%,.35)`; x.fillRect(Math.random() * w, Math.random() * h, 4 + Math.random() * 40, 4 + Math.random() * 40) }
    return c.toDataURL('image/jpeg', q)
  }, [w, h, q])
  await p.close()
  return Buffer.from(url.split(',')[1], 'base64')
}
const PHOTO = await jpeg(1080, 1350, 0.82), AVATAR = await jpeg(256, 256, 0.8)
let bytes = 0
const media = createServer((req, res) => {
  const h = { 'access-control-allow-origin': '*', 'timing-allow-origin': '*', 'cache-control': 'private, max-age=31536000' }
  if (req.method === 'OPTIONS') { res.writeHead(204, h); return res.end() }
  const body = req.url.includes('avatar') ? AVATAR : PHOTO
  bytes += body.length
  res.writeHead(200, { ...h, 'content-type': 'image/jpeg', 'content-length': body.length }); res.end(body)
}).listen(MEDIA_PORT)
const mediaUrl = p => `http://localhost:${MEDIA_PORT}/storage/v1/object/sign/media/${p}?token=t`

const med = xs => { const s = xs.filter(x => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }

async function context(net) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'allow' })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  await ctx.addInitScript(() => {
    window.__lab = { post: 0, img: 0 }
    new MutationObserver(() => {
      if (!window.__lab.post && document.querySelector('article.igp')) window.__lab.post = performance.now()
      if (!window.__lab.img) { const i = [...document.querySelectorAll('article.igp img')].find(i => i.complete && i.naturalWidth > 1 && /photo-/.test(i.currentSrc)); if (i) window.__lab.img = performance.now() }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'class'] })
    document.addEventListener('load', e => { const i = e.target; if (!window.__lab.img && i?.tagName === 'IMG' && /photo-/.test(i.currentSrc) && i.closest?.('article.igp')) window.__lab.img = performance.now() }, true)
  })
  const api = []
  await ctx.route('https://mock.supabase.test/**', async route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    api.push(`${r.method()} ${u.pathname}${u.search} ${r.postData() ?? ''}`)
    if (API_MS) await new Promise(res => setTimeout(res, API_MS))
    const one = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    const json = b => route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
    if (u.pathname === '/functions/v1/media-url') {
      const b = JSON.parse(r.postData() ?? '{}')
      if (b.action === 'sign') return json({ urls: Object.fromEntries(b.paths.map(p => [p, mediaUrl(p)])), expires: Object.fromEntries(b.paths.map(p => [p, Date.now() + 7_200_000])), processing: [], missing: [] })
      return json({})
    }
    if (u.pathname === '/rest/v1/rpc/my_profile') return json(me)
    if (u.pathname === '/rest/v1/rpc/legal_pending') return json([])
    if (u.pathname === '/rest/v1/profiles') return json(one ? me : [me, ...profiles])
    if (u.pathname === '/rest/v1/posts') {
      const lt = /created_at=lt\.([^&]+)/.exec(u.search)?.[1], lim = Number(/limit=(\d+)/.exec(u.search)?.[1] ?? 10)
      const from = lt ? posts.filter(p => p.created_at < decodeURIComponent(lt)) : posts
      return json(one ? from[0] : from.slice(0, lim))
    }
    return json(one ? null : [])
  })
  const page = await ctx.newPage()
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: net.latency, downloadThroughput: net.down / 8, uploadThroughput: net.up / 8 })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  return { ctx, page, api }
}

async function open(page, api) {
  api.length = 0; bytes = 0
  await page.goto(BASE + '/app', { waitUntil: 'load' })
  await page.waitForFunction(() => window.__lab.img > 0, null, { timeout: 30_000 }).catch(() => {})
  await page.waitForTimeout(1500)
  const m = await page.evaluate(() => ({ fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null, post: window.__lab.post || null, img: window.__lab.img || null }))
  const counts = new Map(); for (const k of api) counts.set(k, (counts.get(k) ?? 0) + 1)
  return { ...m, api: api.length, dupes: [...counts.values()].reduce((a, n) => a + n - 1, 0), kb: bytes / 1024 }
}

/** Reads down the feed like a person: a flick, a pause to look, repeated. Records each picture as its card comes on screen. */
async function read(page) {
  await page.evaluate(() => {
    window.__arrivals = []
    const seen = new Set()
    const io = new IntersectionObserver(es => {
      for (const e of es) {
        if (!e.isIntersecting || seen.has(e.target)) continue
        seen.add(e.target)
        const img = e.target.querySelector('img'), t0 = performance.now()
        const done = () => img && img.complete && img.naturalWidth > 1 && /photo-/.test(img.currentSrc)
        const rec = { ready: done(), blank: 0 }
        window.__arrivals.push(rec)
        if (!rec.ready) { const tick = () => { if (done()) rec.blank = performance.now() - t0; else if (performance.now() - t0 < 15_000) requestAnimationFrame(tick); else rec.blank = 15_000 }; tick() }
      }
    }, { threshold: 0.01 })
    const watch = () => document.querySelectorAll('article.igp .igp-slide:first-child').forEach(el => io.observe(el))
    watch(); new MutationObserver(watch).observe(document.body, { subtree: true, childList: true })
  })
  for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, 700); await page.waitForTimeout(250); await page.waitForTimeout(900) }
  await page.waitForTimeout(2500)
  const a = await page.evaluate(() => window.__arrivals.filter(r => r))
  const late = a.filter(r => !r.ready).map(r => r.blank)
  return { cards: a.length, ready: a.length ? (a.length - late.length) / a.length : null, blank: med(late) ?? 0 }
}

for (const name of (process.env.NETS ?? '4g,slow').split(',')) {
  const net = NETS[name]; if (!net) throw new Error(`unknown network ${name}`)
  const cold = [], warm = [], scroll = []
  for (let i = 0; i < RUNS; i++) {
    const { ctx, page, api } = await context(net)
    cold.push(await open(page, api))
    scroll.push(await read(page))
    warm.push(await open(page, api))
    await ctx.close()
  }
  const row = (label, rs) => {
    const p = k => med(rs.map(r => r[k]))
    return `  ${label.padEnd(5)} first paint ${Math.round(p('fcp'))} ms · first post ${Math.round(p('post'))} ms · first picture ${p('img') ? Math.round(p('img')) + ' ms' : '—'} · ${p('api')} API calls (${p('dupes')} duplicate) · ${Math.round(p('kb'))} KB pictures`
  }
  console.log(`[${name}] ${net.down / 1e6} Mbps, ${net.latency} ms RTT, API ${API_MS} ms, ${RUNS} runs`)
  console.log(row('cold', cold)); console.log(row('warm', warm))
  const s = k => med(scroll.map(r => r[k]))
  console.log(`  read  ${s('cards')} pictures reached · ${Math.round(100 * s('ready'))}% ready on arrival · late ones blank for ${Math.round(s('blank'))} ms (median)`)
}
media.close()
await browser.close()
