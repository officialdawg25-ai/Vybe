// Browser checks for the control centre, switched-off areas, archiving, and the service worker's handling of a removed built file.
// Against a MOCKED backend (mock build served by `vite preview`); the database rules themselves are covered by tests/db.
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const ME = 'aaaaaaaa-0000-4000-8000-000000000001'
const now = new Date().toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'a@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: null, location: 'Cape Town', interests: [], dm_policy: 'friends', notif_prefs: {}, onboarded_at: now }
const KEYS = ['posting', 'reels', 'comments', 'memories', 'recaps', 'friend_requests', 'communities', 'messaging', 'group_chats', 'calls', 'group_calls', 'chat_actions', 'live', 'stage_live', 'music', 'ticket_sales', 'paid_stage', 'shop', 'creator_bookings', 'artist_bookings', 'group_bookings', 'paid_plans', 'paid_badges', 'boost', 'promoters', 'payouts', 'events', 'plans_pulse', 'opportunities', 'opportunity_booking', 'availability', 'new_organisations', 'verification_centre', 'trust_passport', 'participation', 'identity_world', 'ai_tools', 'unified_search', 'vybe_next', 'my_pulse', 'intents', 'action_graph', 'auto_suspend']
const state = new Map(KEYS.map(k => [k, k !== 'auto_suspend']))
const calls = []
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const SHOTS = process.env.SHOTS
const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${n}.png` }) }
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })

async function open(url, { sw = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 }, deviceScaleFactor: 2, serviceWorkers: sw ? 'allow' : 'block' })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  await ctx.route('https://mock.supabase.test/**', route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range', 'access-control-allow-methods': '*' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = b => route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
    const one = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    const [, table] = u.pathname.match(/\/rest\/v1\/([^/]+)$/) ?? []
    if (u.pathname.includes('/rest/v1/rpc/')) {
      const name = u.pathname.split('/').pop(), body = JSON.parse(r.postData() || '{}'); calls.push([name, body])
      if (name === 'admin_set_feature') state.set(body.p_key, body.p_enabled)
      if (name === 'is_staff' || name === 'is_admin') return json(true)
      if (name === 'admin_suspensions') return json([{ id: 'r1', user_id: 'u2', username: 'bob', display_name: 'Bob', reason_code: 'child_safety', since: now, automatic: true }])
      if (name === 'my_archived_posts') return json([{ id: 'p9', body: 'Last summer’s line-up', created_at: now, organisation: null }])
      return json(name === 'my_legal_status' ? [] : null)
    }
    if (table === 'feature_switches') {
      const rows = [...state].map(([key, enabled]) => ({ key, enabled, note: key }))
      return json(u.searchParams.get('enabled') === 'eq.false' ? rows.filter(x => !x.enabled) : rows)
    }
    if (table === 'profiles') return json(one ? me : [me])
    if (table === 'posts') return json(one ? null : [{ id: 'p1', body: 'Doors open at six on Friday', visibility: 'public', created_at: now, media_path: null, media_type: null }])
    return json(one ? null : [])
  })
  const page = await ctx.newPage(), errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(`${BASE}${url}`)
  return { ctx, page, errors }
}
const wide = p => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)

{
  const t = await open('/admin/control'), p = t.page
  await p.getByRole('heading', { name: 'Control centre' }).waitFor()
  check('seven areas, no long list', await p.locator('.ct-tile').count() === 7 && await p.locator('.ct-sw').count() === 0)
  check('who is suspended is listed with Lift', await p.getByRole('button', { name: 'Lift' }).isVisible() && await p.getByText('@bob · Automatic').isVisible())
  check('fits the phone', !await wide(p))
  await shot(p, 'control')
  await p.locator('.ct-tile', { hasText: 'Money' }).click()
  const sheet = p.getByRole('dialog', { name: 'Money' })
  check('money switches are marked regulated', await sheet.getByText('Regulated').count() >= 10)
  await p.waitForTimeout(500)
  await shot(p, 'control-money')
  p.once('dialog', d => d.accept())
  await sheet.getByRole('switch', { name: /Payout accounts/ }).click()
  await p.waitForFunction(() => document.querySelector('.sheet [aria-checked="false"]'))
  check('switching off calls the audited function', calls.some(([n, b]) => n === 'admin_set_feature' && b.p_key === 'payouts' && b.p_enabled === false))
  await sheet.getByRole('button', { name: 'Done' }).click()
  await p.getByLabel('Find a feature').fill('suspend')
  check('search finds one switch', await p.locator('.ct-sw').count() === 1 && await p.locator('.ct-sw').getAttribute('aria-checked') === 'false')
  check('no page errors', !t.errors.length, t.errors[0])
  await t.ctx.close()
}
{
  state.set('communities', false)
  const t = await open('/app/communities'), p = t.page
  await p.getByRole('heading', { name: 'Communities is unavailable' }).waitFor()
  check('a switched-off screen says so', await p.locator('#main h1:visible').count() === 1)
  await shot(p, 'closed')
  await p.getByRole('link', { name: 'Back to Home' }).click()
  await p.waitForURL(`${BASE}/app`)
  check('links into it are gone', await p.locator('a[href="/app/communities"]:visible').count() === 0)
  state.set('communities', true)
  await t.ctx.close()
}
{
  const t = await open('/app/profile/settings/posts'), p = t.page
  await p.getByRole('button', { name: 'Archive', exact: true }).waitFor()
  await shot(p, 'archive')
  await p.getByRole('button', { name: 'Archive', exact: true }).click()
  await p.getByRole('button', { name: 'Restore' }).click()
  await p.waitForTimeout(300)
  const sent = calls.filter(([n]) => n === 'post_archive').map(([, b]) => `${b.p_post}:${b.p_on}`)
  check('archive and restore are sent', sent.join() === 'p1:true,p9:false', sent.join())
  await t.ctx.close()
}
{
  // The service worker: a removed file answered with the home page is never kept, and a copy kept by the old worker is dropped.
  const t = await open('/app', { sw: true }), p = t.page
  await p.evaluate(() => navigator.serviceWorker.ready)
  await p.reload()
  await p.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  const r = await p.evaluate(async () => {
    const url = '/assets/Gone-abc123.js'
    const first = await fetch(url)                                   // vite preview answers it with index.html, as the Worker used to
    const c = await caches.open('vybe-shell-v2')
    const kept = Boolean(await c.match(url))
    await c.put(url, new Response('<html>', { headers: { 'content-type': 'text/html' } }))
    const second = await fetch(url)
    return { first: first.status, kept, second: second.status, still: Boolean(await c.match(url)) }
  })
  check('a missing file is "not found", not the home page', r.first === 404 && r.second === 404, JSON.stringify(r))
  check('and nothing bad stays cached', !r.kept && !r.still)
  await t.ctx.close()
}
await browser.close()
console.log(failures ? `${failures} failed` : 'all passed')
process.exit(failures ? 1 : 0)
