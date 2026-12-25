// Browser checks for VYBE STAGE paid live stages (migration 50) against a MOCKED backend, at phone and desktop widths:
// the Live list, the stage page for a fan (buy, confirming, holding a pass), the host's sales view, Creator HQ → Stage
// and admin Finance → Stage passes. Database rules are tested in tests/db, payment routing in tests/unit.
// Build with VITE_SUPABASE_URL=https://mock.supabase.test; SHOTS=<dir> saves screenshots.
import { chromium } from 'playwright'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', BOB = 'bbbbbbbb-0000-4000-8000-000000000002'
const ST = 'eeeeeeee-0000-4000-8000-000000000050', PASS = 'ffffffff-0000-4000-8000-000000000050'
const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const SHOTS = process.env.SHOTS
const now = new Date().toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const session = uid => ({ access_token: `${b64({ alg: 'none' })}.${b64({ sub: uid, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: uid, aud: 'authenticated', email: 'x@example.com', app_metadata: {}, user_metadata: {} } })
const prof = (id, username, display_name) => ({ id, username, display_name, bio: '', avatar_path: null, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone', created_at: now })
const PEOPLE = [prof(ME, 'alice', 'Alice'), prof(BOB, 'bob', 'Bob Beats')]
const stage = (o = {}) => ({ id: ST, host: BOB, title: 'Album launch, live', status: 'scheduled', visibility: 'public', scheduled_for: new Date(Date.now() + 86400_000).toISOString(), access: 'paid', price_cents: 6000, started_at: null, ended_at: null, host_published_at: null, event_id: null, viewers_peak: 0, profiles: { id: BOB, username: 'bob', display_name: 'Bob Beats', avatar_path: null }, ...o })
const pass = (o = {}) => ({ id: PASS, stream_id: ST, holder: ME, price_cents: 6000, commission_bps: 1000, commission_cents: 600, commission_vat_cents: 78, host_net_cents: 5400, status: 'active', issue_note: '', released_at: null, refund_ref: null, refunded_at: null, created_at: now, ...o })
const RATES = { music_sale: 1000, booking: 1000, stage_ticket: 1000, tip: 500 }

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }) }
const noOverflow = async page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function open(url, w = {}, viewport = { width: 390, height: 844 }) {
  const uid = w.uid ?? ME
  const ctx = await browser.newContext({ viewport })
  const seen = { rpc: [], writes: [], fn: [] }
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session(uid)))
  await ctx.route('https://mock.supabase.test/**', route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = (b, status = 200) => route.fulfill({ status, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
    const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    const body = () => { try { return JSON.parse(r.postData() ?? 'null') } catch { return null } }
    const p = u.pathname, m = r.method()
    if (m !== 'GET' && m !== 'HEAD' && p.startsWith('/rest/v1/')) seen.writes.push({ m, p, q: u.search, body: body() })
    if (p.startsWith('/rest/v1/rpc/')) {
      const fn = p.slice('/rest/v1/rpc/'.length); seen.rpc.push({ fn, args: body() })
      if (fn === 'my_profile') return json(PEOPLE.find(x => x.id === uid))
      if (fn === 'is_staff' || fn === 'is_admin') return json(Boolean(w.admin))
      if (fn === 'admin_finance_summary') return json({})
      if (fn === 'my_commercial_terms') return json({ plan: 'creator_free', rates: RATES })
      if (fn === 'commercial_terms') return json([])
      if (fn === 'stage_create') return json(ST)
      if (fn === 'create_stage_order') return json({ id: 'order-50' })
      return json(null)
    }
    if (p === '/rest/v1/creator_profiles') { const c = { user_id: uid, headline: 'DJ', about: '', open_to: [], visibility: 'public', links: [] }; return json(obj ? c : [c]) }
    if (p === '/rest/v1/creator_disciplines') return json([{ slug: 'dj', label: 'DJ', category: 'music' }])
    if (p === '/rest/v1/creator_profile_disciplines') return json([])
    if (p === '/rest/v1/creator_brand_kits') return json(null)
    if (p === '/rest/v1/live_streams') { const rows = w.stages ?? [stage()]; return m === 'GET' ? json(obj ? rows[0] ?? null : rows) : json(null, 204) }
    if (p === '/rest/v1/stage_passes') { const rows = w.passes ?? []; return json(obj ? rows[0] ?? null : rows) }
    if (p === '/rest/v1/profiles') return json(obj ? PEOPLE.find(x => x.id === uid) : PEOPLE)
    if (p.startsWith('/functions/v1/')) { seen.fn.push({ name: p.split('/').pop(), body: body() }); return json({ action: 'https://sandbox.payfast.example/eng/process', method: 'POST', fields: { a: '1' } }) }
    return json(obj ? null : [])
  })
  await ctx.route('https://sandbox.payfast.example/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>provider</p>' }))
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  page.on('dialog', d => d.accept())
  await page.goto(BASE + url)
  return { ctx, page, seen, errors }
}
const text = t => t.page.locator('main').innerText()

// 1. The Live list labels a paid stage and sends fans to its pass page (phone).
{
  const t = await open('/app/live')
  const link = t.page.getByRole('link', { name: 'Get a pass' })
  await link.waitFor({ timeout: 15000 }).catch(() => {})
  check('paid stage shows its pass price', /VYBE STAGE · Pass R\s?60,00/.test(await text(t)))
  check('fans are sent to the pass page, not straight into the room', (await link.getAttribute('href')) === `/app/stage/${ST}`)
  check('no page errors (live list)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. A fan without a pass buys one (phone).
{
  const t = await open(`/app/stage/${ST}`)
  await t.page.getByRole('button', { name: 'Pay securely' }).waitFor({ timeout: 15000 })
  const tx = await text(t)
  check('stage page shows host, price and the refund promise', /Bob Beats/.test(tx) && /Get a pass · R\s?60,00/.test(tx) && /you get a full refund/.test(tx))
  check('no way into the room without a pass', await t.page.getByRole('link', { name: /Enter the stage|Open the stage/ }).count() === 0)
  await shot(t.page, 's01-stage-buy-phone')
  check('no horizontal scroll on a phone (stage)', await noOverflow(t.page))
  await t.page.getByRole('radio', { name: 'Instant EFT (Ozow)' }).click()
  await t.page.locator('.pcs input').last().check(); await t.page.getByRole('button', { name: 'Pay securely' }).click(); await t.page.waitForTimeout(800)
  const o = t.seen.rpc.find(x => x.fn === 'create_stage_order')?.args
  check('pay creates the stage order with the chosen provider and no price from the app', o?.p_stream === ST && o?.p_provider === 'ozow' && typeof o?.p_idem === 'string' && Object.keys(o).length === 3, JSON.stringify(o))
  check('then asks pay-start for the signed checkout', t.seen.fn.some(x => x.name === 'pay-start' && x.body?.order_id === 'order-50'))
  check('no page errors (buy)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. Back from checkout without a confirmed pass: "confirming", never a pass (phone).
{
  const t = await open(`/app/stage/${ST}?order=order-50`)
  await t.page.waitForSelector('p.notice[role="status"]', { timeout: 15000 }).catch(() => {})
  const tx = await text(t)
  check('shows "confirming", not a pass', /Confirming your payment with the provider/.test(tx) && !/Your pass ·/.test(tx) && !/Enter the stage|Open the stage/.test(tx))
  await t.ctx.close()
}

// 4. A fan holding a pass on a live stage enters it and can report a problem (phone).
{
  const t = await open(`/app/stage/${ST}`, { stages: [stage({ status: 'live', started_at: now })], passes: [pass()] })
  const enter = t.page.getByRole('link', { name: 'Enter the stage' })
  await enter.waitFor({ timeout: 15000 }).catch(() => {})
  check('pass holder gets the way in', (await enter.getAttribute('href')) === `/app/live/${ST}`)
  check('no buy panel for a holder', await t.page.getByRole('button', { name: 'Pay securely' }).count() === 0)
  await t.page.getByRole('button', { name: 'Report a problem' }).click()
  await t.page.fill('#st-i', 'The sound cut out after two minutes.')
  await shot(t.page, 's04-stage-holder-phone')
  await t.page.getByRole('button', { name: 'Report problem' }).click(); await t.page.waitForTimeout(300)
  check('problem goes through stage_report_issue', JSON.stringify(t.seen.rpc.find(x => x.fn === 'stage_report_issue')?.args) === JSON.stringify({ p_pass: PASS, p_note: 'The sound cut out after two minutes.' }))
  check('no page errors (holder)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 5. The host sees what sold (stored server numbers), can go live and cancel; price is locked once sold (desktop).
{
  const passes = [pass(), pass({ id: 'p2', holder: 'x2' }), pass({ id: 'p3', holder: 'x3', status: 'refunded' })]
  const t = await open(`/app/stage/${ST}`, { uid: BOB, passes }, { width: 1280, height: 900 })
  await t.page.waitForSelector('section[aria-label="Sales"]', { timeout: 15000 })
  const tx = await text(t)
  check('sales: 2 passes, commission and what the host receives', /Passes sold\s+2/.test(tx) && /VYBE commission \(10%\)\s+−R\s?12,00/.test(tx) && /You receive\s+R\s?108,00/.test(tx), tx.slice(0, 500))
  check('refunded passes are not counted as sold', /Refunded or being refunded\s+1/.test(tx))
  check('host can go live from here', (await t.page.getByRole('link', { name: 'Go live' }).getAttribute('href')) === `/app/live/${ST}/host`)
  check('price cannot change once sold', await t.page.locator('#st-p').count() === 0)
  await t.page.getByRole('button', { name: 'Cancel stage' }).click(); await t.page.waitForTimeout(300)
  const w = t.seen.writes.find(x => x.p === '/rest/v1/live_streams')
  check('cancel marks the stream cancelled (the database refunds holders)', w?.m === 'PATCH' && w?.body?.status === 'cancelled', JSON.stringify(w))
  await shot(t.page, 's05-stage-host-desktop')
  check('no page errors (host)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 6. Creator HQ → Stage: the same sheet as Go live creates a paid stage (phone).
{
  const t = await open('/app/hq?tab=stage', { stages: [] })
  await t.page.getByRole('button', { name: /^Sell passes/ }).waitFor({ timeout: 15000 }); await t.page.waitForTimeout(200)
  const tx = await text(t)
  check('shows the server commission for stage passes', /you keep 90% of each pass after VYBE’s 10%/i.test(tx), tx.slice(0, 500))
  await t.page.getByRole('button', { name: /^Sell passes/ }).click(); await t.page.waitForSelector('#l-price', { timeout: 10000 })
  await t.page.fill('#l-title', 'Album launch, live'); await t.page.fill('#l-price', '5')
  await t.page.getByRole('button', { name: 'Create paid stage' }).click(); await t.page.waitForTimeout(200)
  check('a price under R10 is refused before sending', !t.seen.rpc.some(x => x.fn === 'stage_create'))
  await t.page.fill('#l-price', '60'); await t.page.getByRole('radio', { name: /^Friends only/ }).click()
  await shot(t.page, 's06-hq-stage-phone')
  check('no horizontal scroll on a phone (HQ stage)', await noOverflow(t.page))
  await t.page.getByRole('button', { name: 'Create paid stage' }).click()
  await t.page.getByRole('link', { name: 'Open stage and sales' }).waitFor({ timeout: 5000 }).catch(() => {})
  const a = t.seen.rpc.find(x => x.fn === 'stage_create')?.args
  check('stage_create gets the price in cents and the audience', a?.p_title === 'Album launch, live' && a?.p_price_cents === 6000 && a?.p_visibility === 'friends' && a?.p_when === null, JSON.stringify(a))
  check('the new stage is one tap away', (await t.page.getByRole('link', { name: 'Open stage and sales' }).getAttribute('href')) === `/app/stage/${ST}`)
  check('no page errors (HQ stage)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 7. Admin → Finance → Stage passes (desktop).
{
  const passes = [{ ...pass({ status: 'refund_due' }), live_streams: { id: ST, title: 'Album launch, live', host: BOB, status: 'cancelled' } }]
  const t = await open('/admin/finance', { admin: true, passes }, { width: 1280, height: 900 })
  await t.page.getByRole('tab', { name: 'Stage passes' }).click({ timeout: 15000 })
  await t.page.getByRole('button', { name: 'Mark refunded' }).waitFor({ timeout: 5000 }).catch(() => {})
  check('refund owed is listed with the stage', /Album launch, live/.test(await text(t)) && /Refund owed to the pass holder/.test(await text(t)))
  await t.page.getByLabel('Provider refund reference').fill('PF-REF-50'); await t.page.getByRole('button', { name: 'Mark refunded' }).click(); await t.page.waitForTimeout(300)
  check('refund recorded through admin_mark_stage_refunded', JSON.stringify(t.seen.rpc.find(x => x.fn === 'admin_mark_stage_refunded')?.args) === JSON.stringify({ p_pass: PASS, p_ref: 'PF-REF-50' }))
  await shot(t.page, 's07-admin-stage')
  check('no horizontal scroll (admin stage)', await noOverflow(t.page))
  check('no page errors (admin stage)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
