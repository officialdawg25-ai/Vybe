// Home's shuffled order and Discover's category rail, in a real browser (real service worker) against a MOCKED backend:
//  - two separate visits to Home show the same posts in different orders; new unseen posts lead both;
//  - on the second visit to Discover, while discover_events is slow, every category card already shows its picture;
//  - the header's profile picture shows at once on a new visit while my_profile is slow (no initial letter).
// Build with VITE_SUPABASE_URL=https://mock.supabase.test, serve on BASE_URL (localhost: the service worker runs).
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'

process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'
const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const AV = `${ME}/r2-11111111-2222-4333-8444-555555555555.jpg`
const now = Date.now(), iso = h => new Date(now - h * 3600_000).toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(now / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(now / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'a@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'yen', display_name: 'Yen', bio: '', avatar_path: AV, cover_path: null, interests: [], onboarded_at: iso(900), verified_until: null }
const authors = Array.from({ length: 8 }, (_, i) => ({ id: `cccccccc-0000-4000-8000-00000000000${i}`, username: `p${i}`, display_name: `Person ${i}`, avatar_path: null }))
// One new post (1 h old), then 14 older posts, one a day, from 8 people.
const posts = [0.5 * 1, ...Array.from({ length: 14 }, (_, i) => 24 * (i + 1))].map((h, i) => {
  const a = authors[i % authors.length]
  return { id: `p${String(i).padStart(2, '0')}0000-0000-4000-8000-000000000000`.slice(0, 36), author: a.id, body: `Post number ${i}`, visibility: 'public', community_id: null, event_id: null, organization_id: null, created_at: iso(h), profiles: a, reactions: [{ count: 0 }], comments: [{ count: 0 }], mine_reaction: [], mine_save: [], post_media: [], tags: [] }
})
const cats = [{ slug: 'comedy', label: 'Comedy', group_key: 'comedy', sort: 1, active: true }, { slug: 'festivals', label: 'Festivals', group_key: 'festivals', sort: 2, active: true }]
const events = cats.map((c, i) => ({ id: `eeeeeeee-0000-4000-8000-00000000000${i}`, title: `${c.label} night`, category: c.slug, cover_path: `${OTHER}/r2-aaaaaaaa-0000-4000-8000-00000000000${i}.jpg`, starts_at: iso(-48), timezone: 'Africa/Johannesburg', format: 'in_person', city: 'Soweto', host: OTHER }))
const jpg = readFileSync(new URL('../public/og-image.jpg', import.meta.url))

let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
const slow = { events: 0, profile: 0 }

async function context() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'allow' })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); if (!localStorage.getItem('sb-mock-auth-token')) localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  await ctx.route('https://acct.r2.cloudflarestorage.com/**', route => route.fulfill({ status: 200, contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*', 'content-length': String(jpg.length) }, body: jpg }))
  await ctx.route('https://mock.supabase.test/**', async route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = b => route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
    const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    const p = u.pathname
    if (p === '/functions/v1/media-url') {
      const a = JSON.parse(r.postData() ?? '{}')
      return json({ urls: Object.fromEntries((a.paths ?? []).map(x => [x, `https://acct.r2.cloudflarestorage.com/media/${x}?X-Amz-Signature=${Date.now()}`])), expires: Object.fromEntries((a.paths ?? []).map(x => [x, Date.now() + 3600_000])) })
    }
    if (p === '/rest/v1/rpc/my_profile') { if (slow.profile) await new Promise(res => setTimeout(res, slow.profile)); return json(me) }
    if (p === '/rest/v1/rpc/discover_events') { if (slow.events) await new Promise(res => setTimeout(res, slow.events)); return json(events) }
    if (p === '/rest/v1/event_categories') return json(cats)
    if (p === '/rest/v1/posts') return json(u.searchParams.get('created_at') || (u.searchParams.get('or') ?? '').includes('created_at.lt') ? [] : posts)
    if (p === '/rest/v1/profiles') return json(obj ? me : [me])
    if (p.startsWith('/rest/v1/rpc/')) return json(null)
    return json(obj ? null : [])
  })
  return ctx
}
const order = async page => { await page.waitForSelector('.igp, article', { timeout: 15000 }); await page.waitForTimeout(800); return page.$$eval('article', els => els.map(e => (e.innerText.match(/Post number (\d+)/) ?? [])[1]).filter(Boolean)) }

// 1. Home: two separate visits (fresh app starts on two devices) give different orders; the new post leads both.
{
  const orders = []
  for (let i = 0; i < 3; i++) { const ctx = await context(); const pg = await ctx.newPage(); await pg.goto(`${BASE}/app`); orders.push(await order(pg)); await ctx.close() }
  check('every visit shows all 15 posts', orders.every(o => o.length === 15), orders.map(o => o.length).join(','))
  check('the new post leads every visit', orders.every(o => o[0] === '0'), orders.map(o => o[0]).join(','))
  check('the older posts come in a different order each visit', new Set(orders.map(o => o.join())).size === 3, orders.map(o => o.join(' ')).join(' / '))
  check('…and not newest first', orders.every(o => o.join() !== [...o].sort((a, b) => a - b).join()))
  check('never the same person twice in a row', orders.every(o => o.every((x, j) => j === 0 || Number(x) % 8 !== Number(o[j - 1]) % 8)))
}

// 2. Discover and the header on a second visit with a slow server.
{
  const ctx = await context(); const page = await ctx.newPage()
  await page.goto(`${BASE}/app/discover`)
  await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 20000 }).catch(() => {})
  await page.reload()
  await page.waitForSelector('.crail-tile.has-art', { timeout: 15000 })
  await page.waitForSelector('header .avatar-img.ready', { timeout: 15000 })
  await page.waitForTimeout(2500)                     // pins and the device records are written
  slow.events = 5000; slow.profile = 5000
  await page.reload()
  await page.waitForSelector('.crail-item', { timeout: 15000 })
  await page.waitForTimeout(600)
  const tiles = await page.$$eval('.crail-item:not([aria-hidden]) .crail-tile', els => els.map(e => ({ label: e.textContent.trim(), art: e.style.backgroundImage.length > 0 })))
  const comedy = tiles.find(t => t.label === 'Comedy'), fest = tiles.find(t => t.label === 'Festivals')
  check('second visit, server still answering: the category cards already show their pictures', Boolean(comedy?.art && fest?.art), JSON.stringify(tiles.slice(0, 6)))
  const head = await page.evaluate(() => { const w = document.querySelector('header .avatar-wrap'); return { cls: w?.className, initial: w ? getComputedStyle(w.querySelector('.avatar-initial')).visibility : '' } })
  check('the header shows your picture at once, not the letter', /has-pic/.test(head.cls ?? '') && head.initial === 'hidden', JSON.stringify(head))
  await ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll shuffle and rail checks passed')
process.exit(failures ? 1 : 0)
