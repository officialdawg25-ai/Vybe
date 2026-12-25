// Browser checks for VYBE CONNECT bookings (migration 49) against a MOCKED backend, at phone and desktop widths:
// the Book button on a creator's profile, the Book page, one booking for the creator and the client, Creator HQ →
// Bookings and admin Finance → Bookings. Database rules are tested in tests/db, payment routing in tests/unit.
// Build with VITE_SUPABASE_URL=https://mock.supabase.test; SHOTS=<dir> saves screenshots.
import { chromium } from 'playwright'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', BOB = 'bbbbbbbb-0000-4000-8000-000000000002'
const BK = 'eeeeeeee-0000-4000-8000-000000000049', SV = 'ffffffff-0000-4000-8000-000000000049'
const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const SHOTS = process.env.SHOTS
const now = new Date().toISOString()
const later = new Date(Date.now() + 7 * 86400_000).toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const session = uid => ({ access_token: `${b64({ alg: 'none' })}.${b64({ sub: uid, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: uid, aud: 'authenticated', email: 'x@example.com', app_metadata: {}, user_metadata: {} } })
const prof = (id, username, display_name) => ({ id, username, display_name, bio: '', avatar_path: null, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone', created_at: now })
const CAROL = 'cccccccc-0000-4000-8000-000000000003'
const DAN = 'dddddddd-0000-4000-8000-000000000004'
const PEOPLE = [prof(ME, 'alice', 'Alice'), prof(BOB, 'bob', 'Bob Beats'), prof(CAROL, 'carol', 'Carol'), prof(DAN, 'dan', 'Dan')]
const creatorOf = (uid, open_to) => ({ user_id: uid, headline: 'DJ', about: '', open_to, visibility: 'public', links: [] })
const service = { id: SV, creator: BOB, title: 'DJ set', description: 'Two hours of amapiano.', duration_minutes: 120, price_cents: 250000, active: true, sort: 0 }
const booking = (o = {}) => ({ id: BK, client: ME, creator: BOB, service_id: SV, title: 'DJ set', starts_at: later, duration_minutes: 120, location: 'Durban', message: 'Birthday party for 80 people.', status: 'requested', price_cents: 250000, commission_bps: null, commission_cents: null, commission_vat_cents: null, creator_net_cents: null, creator_note: '', paid_at: null, completed_at: null, cancel_reason: '', cancelled_by: null, issue_note: '', refund_due_cents: 0, refunded_at: null, created_at: now, ...o })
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
      if (fn === 'booking_request') return json(BK)
      if (fn === 'create_booking_order') return json({ id: 'order-1' })
      if (fn === 'booking_split_view') return json(w.split ?? null)
      if (fn === 'booking_share_invite') return json('share-new')
      return json(null)
    }
    if (p === '/rest/v1/creator_disciplines') return json([{ slug: 'dj', label: 'DJ', category: 'music' }])
    if (p === '/rest/v1/creator_profiles') {
      if (m !== 'GET') return json(null, 204)
      const who = (u.searchParams.get('user_id') ?? '').replace('eq.', '') || uid
      const c = (w.creators ?? {})[who] ?? null
      return json(obj ? c : c ? [c] : [])
    }
    if (p === '/rest/v1/creator_profile_disciplines') return json([])
    if (p === '/rest/v1/friendships') return json(w.friends ?? [])
    if (p === '/rest/v1/creator_brand_kits') return json(null)
    if (p === '/rest/v1/booking_services') return m === 'GET' ? json(w.services ?? [service]) : json(null, 201)
    if (p === '/rest/v1/bookings') {
      const rows = w.bookings ?? [booking()]
      return json(obj ? rows[0] ?? null : rows)
    }
    if (p === '/rest/v1/profiles') {
      const want = (u.searchParams.get('username') ?? '').toLowerCase()
      if (want) { const hit = PEOPLE.filter(x => want === `ilike.${x.username}` || want === `eq.${x.username}`); return json(obj ? hit[0] ?? null : hit) }
      const ids = u.searchParams.get('id')
      if (ids?.startsWith('eq.')) { const hit = PEOPLE.find(x => x.id === ids.slice(3)); return json(obj ? hit ?? null : hit ? [hit] : []) }
      return json(obj ? PEOPLE.find(x => x.id === uid) : PEOPLE)
    }
    if (p.startsWith('/functions/v1/')) { seen.fn.push({ name: p.split('/').pop(), body: body() }); return json({ action: 'https://sandbox.payfast.example/eng/process', method: 'POST', fields: { a: '1' } }) }
    return json(obj ? null : [])
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(BASE + url)
  return { ctx, page, seen, errors }
}

// 1. A creator's profile shows a Book button only when they take bookings (phone).
{
  const t = await open('/app/u/bob', { creators: { [BOB]: creatorOf(BOB, ['bookings']) } })
  const btn = t.page.getByRole('link', { name: 'Book Bob Beats' })
  await btn.waitFor({ timeout: 15000 }).catch(() => {})
  check('Book button shows on a creator who takes bookings', await btn.count() === 1)
  check('Book button opens the in-app booking page', (await btn.getAttribute('href')) === '/app/book/bob')
  await shot(t.page, 'b01-profile-book-phone')
  check('no horizontal scroll on a phone (profile)', await noOverflow(t.page))
  check('no page errors (profile)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
  const t2 = await open('/app/u/bob', { creators: { [BOB]: creatorOf(BOB, ['collabs']) } })
  await t2.page.waitForSelector('main h1, main .pf-name', { timeout: 15000 }).catch(() => {}); await t2.page.waitForTimeout(800)
  check('no Book button when bookings are off', await t2.page.getByRole('link', { name: /^Book / }).count() === 0)
  await t2.ctx.close()
  const t3 = await open('/app/u/alice', { creators: { [ME]: creatorOf(ME, ['bookings']) } })
  await t3.page.waitForTimeout(1500)
  check('no Book button on your own profile', await t3.page.getByRole('link', { name: /^Book / }).count() === 0)
  await t3.ctx.close()
}

// 2. The Book page sends a request through booking_request and opens the booking (phone).
{
  const t = await open('/app/book/bob', { creators: { [BOB]: creatorOf(BOB, ['bookings']) } })
  await t.page.waitForSelector('#bk-m', { timeout: 15000 })
  const text = await t.page.locator('main').innerText()
  check('services list with length and price', /DJ set/.test(text) && /R\s?2[\s,]?500[\s\S]{0,12}2 h/.test(text), text.slice(0, 300))
  check('says nothing is charged yet', /Nothing is charged now/.test(text))
  const d = new Date(Date.now() + 3 * 86400_000)
  await t.page.fill('#bk-d', d.toISOString().slice(0, 10)); await t.page.fill('#bk-t', '18:00')
  check('the request can’t be sent until every part is filled in', await t.page.getByRole('button', { name: 'Send booking request' }).isDisabled() && !t.seen.rpc.some(x => x.fn === 'booking_request'))
  await t.page.fill('#bk-l', 'Durban'); await t.page.fill('#bk-m', 'Birthday party for 80 people.')
  await shot(t.page, 'b02-book-phone')
  check('no horizontal scroll on a phone (book)', await noOverflow(t.page))
  await t.page.getByRole('button', { name: 'Send booking request' }).click()
  await t.page.waitForURL(`**/app/bookings/${BK}`, { timeout: 5000 }).catch(() => {})
  const a = t.seen.rpc.find(x => x.fn === 'booking_request')?.args
  check('request carries creator, service and no client-side price', a?.p_creator === BOB && a?.p_service === SV && a?.p_duration === null && !('p_price_cents' in (a ?? {})), JSON.stringify(a))
  check('sending opens the booking', t.page.url().endsWith(`/app/bookings/${BK}`))
  check('no page errors (book)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. The creator answers a custom request with a price (desktop).
{
  const t = await open(`/app/bookings/${BK}`, { uid: BOB, bookings: [booking({ service_id: null, title: 'Custom request', price_cents: null })] }, { width: 1280, height: 900 })
  await t.page.waitForSelector('#bk-p', { timeout: 15000 })
  await t.page.getByRole('button', { name: 'Accept' }).click(); await t.page.waitForTimeout(200)
  check('cannot accept without a price', !t.seen.rpc.some(x => x.fn === 'booking_respond'))
  await t.page.fill('#bk-p', '2500'); await t.page.getByRole('button', { name: 'Accept' }).click(); await t.page.waitForTimeout(300)
  check('accepting sends the price in cents through booking_respond', JSON.stringify(t.seen.rpc.find(x => x.fn === 'booking_respond')?.args) === JSON.stringify({ p_booking: BK, p_accept: true, p_price_cents: 250000, p_note: '' }))
  await shot(t.page, 'b03-booking-creator-desktop')
  check('no page errors (creator booking)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4. The creator sees the server's split once accepted; the client pays (phone).
{
  const acc = booking({ status: 'awaiting_payment', commission_bps: 1000, commission_cents: 25000, commission_vat_cents: 3261, creator_net_cents: 225000 })
  const c = await open(`/app/bookings/${BK}`, { uid: BOB, bookings: [acc] })
  await c.page.waitForSelector('section[aria-label="Price"]', { timeout: 15000 })
  const ct = await c.page.locator('main').innerText()
  check('creator sees the commission and what they receive, as stored', /VYBE commission \(10%/.test(ct) && /You receive\s+R\s?2[\s,]?250/.test(ct), ct.slice(0, 400))
  await c.ctx.close()
  const t = await open(`/app/bookings/${BK}`, { bookings: [acc] })
  await t.page.waitForSelector('#bk-pay', { timeout: 15000 })
  const text = await t.page.locator('main').innerText()
  check('client sees no added booking fee', /No booking fee is added/.test(text) && !/You receive/.test(text))
  await t.page.getByRole('radio', { name: 'Instant EFT (Ozow)' }).click()
  await t.page.route('https://sandbox.payfast.example/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>provider</p>' }))
  await shot(t.page, 'b04-booking-pay-phone')
  check('no horizontal scroll on a phone (booking)', await noOverflow(t.page))
  await t.page.locator('.pcs input').first().check()
  await t.page.getByRole('button', { name: 'Pay securely' }).click(); await t.page.waitForTimeout(800)
  const o = t.seen.rpc.find(x => x.fn === 'create_booking_order')?.args
  check('pay creates the order with the chosen provider', o?.p_booking === BK && o?.p_provider === 'ozow' && typeof o?.p_idem === 'string', JSON.stringify(o))
  check('then asks pay-start for the signed checkout', t.seen.fn.some(x => x.name === 'pay-start' && x.body?.order_id === 'order-1'))
  check('no page errors (pay)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4b. Group booking (migration 93): the client invites a friend for a share; the friend accepts, then pays only their share.
{
  const acc = booking({ status: 'awaiting_payment' })
  const split = { enabled: true, price: 250000, paid: 0, client_due: 200000, rows: [{ id: 'share-1', member: CAROL, username: 'carol', name: 'Carol', avatar_path: null, cents: 50000, status: 'invited' }] }
  const t = await open(`/app/bookings/${BK}`, { bookings: [acc], split, friends: [{ requester: ME, addressee: CAROL }, { requester: DAN, addressee: ME }] })
  await t.page.waitForSelector('#bk-split', { timeout: 15000 })
  const text = await t.page.locator('main').innerText()
  check('client sees the split, the invited share and their own part', /Split with friends/.test(text) && /Carol/.test(text) && /R\s?2[\s,]?000/.test(text), text.slice(0, 500))
  await t.page.getByRole('button', { name: 'Add a friend’s share' }).click()
  await t.page.locator(`#bk-sw option[value="${DAN}"]`).waitFor({ state: 'attached', timeout: 5000 }).catch(() => {})
  check('friends already in the split are not offered again', !(await t.page.locator(`#bk-sw option[value="${CAROL}"]`).count()))
  await t.page.locator('#bk-sw').selectOption(DAN)
  await t.page.locator('#bk-sa').fill('300')
  await t.page.getByRole('button', { name: 'Invite' }).click(); await t.page.waitForTimeout(500)
  const inv = t.seen.rpc.find(x => x.fn === 'booking_share_invite')?.args
  check('inviting goes through booking_share_invite in cents', inv?.p_booking === BK && inv?.p_member === DAN && inv?.p_cents === 30000, JSON.stringify(inv))
  await shot(t.page, 'b04b-split-client-phone')
  check('no horizontal scroll (split, client)', await noOverflow(t.page))
  check('no page errors (split, client)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
  const mine = { enabled: true, client_due: 200000, rows: [{ ...split.rows[0], status: 'accepted' }] }
  const f = await open(`/app/bookings/${BK}`, { uid: CAROL, bookings: [acc], split: mine })
  await f.page.waitForSelector('#bk-ms', { timeout: 15000 })
  const ft = await f.page.locator('main').innerText()
  check('the friend sees only their share and no full-price pay button', /Your share: R\s?500/.test(ft) && !/Pay securely/.test(ft), ft.slice(0, 400))
  await f.page.locator('.pcs input').first().check()
  await f.page.getByRole('button', { name: /^Pay R/ }).click(); await f.page.waitForTimeout(800)
  const o = f.seen.rpc.find(x => x.fn === 'create_booking_order')?.args
  check('the friend pays through create_booking_order (server prices the share)', o?.p_booking === BK, JSON.stringify(o))
  check('no page errors (split, friend)', f.errors.length === 0, f.errors.join(' | '))
  await f.ctx.close()
  const n = await open(`/app/bookings/${BK}`, { uid: CAROL, bookings: [acc], split: { ...mine, rows: [{ ...mine.rows[0], status: 'invited' }] } })
  await n.page.waitForSelector('#bk-ms', { timeout: 15000 })
  check('an invited friend must accept before any payment is offered', await n.page.getByRole('button', { name: 'Accept my share' }).isVisible() && !(await n.page.getByRole('button', { name: /^Pay R/ }).count()))
  await n.ctx.close()
}

// 5. Coming back from checkout never shows success until the server says so (phone).
{
  const t = await open(`/app/bookings/${BK}?order=order-1`, { bookings: [booking({ status: 'awaiting_payment' })] })
  await t.page.waitForSelector('p.notice[role="status"]', { timeout: 15000 }).catch(() => {})
  const text = await t.page.locator('main').innerText()
  check('shows "confirming", not paid', /Confirming your payment with the provider/.test(text) && !/Confirmed and paid/.test(text), text.slice(0, 300))
  await t.ctx.close()
}

// 6. Creator HQ → Bookings (phone).
{
  const t = await open('/app/hq?tab=bookings', { creators: { [ME]: creatorOf(ME, []) }, services: [], bookings: [] })
  await t.page.waitForSelector('#cb-on', { timeout: 15000 }); await t.page.waitForTimeout(300)
  const text = await t.page.locator('main').innerText()
  check('bookings switch reads off', /Bookings are off/.test(text))
  check('shows the server commission for bookings', /90%/.test(text) && /10%/.test(text), text.slice(0, 400))
  await t.page.getByRole('button', { name: 'Turn on bookings' }).click(); await t.page.waitForTimeout(300)
  const up = t.seen.writes.find(x => x.p === '/rest/v1/creator_profiles')
  check('turning on saves open_to with bookings', JSON.stringify(up?.body ?? '').includes('bookings'), JSON.stringify(up))
  await t.page.getByRole('button', { name: 'Add a service' }).click(); await t.page.fill('#sv-t', 'DJ set'); await t.page.fill('#sv-h', '2'); await t.page.fill('#sv-p', '2500')
  await t.page.getByRole('button', { name: 'Add service' }).click(); await t.page.waitForTimeout(300)
  const ins = t.seen.writes.find(x => x.p === '/rest/v1/booking_services' && x.m === 'POST')?.body
  check('service saved in minutes and cents, creator set by the database', ins?.title === 'DJ set' && ins?.duration_minutes === 120 && ins?.price_cents === 250000 && !('creator' in (ins ?? {})), JSON.stringify(ins))
  await shot(t.page, 'b06-hq-bookings-phone')
  check('no horizontal scroll on a phone (HQ bookings)', await noOverflow(t.page))
  check('no page errors (HQ bookings)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 7. Admin → Finance → Bookings (desktop).
{
  const t = await open('/admin/finance', { admin: true, bookings: [booking({ status: 'disputed', paid_at: now, issue_note: 'No show', commission_bps: 1000, commission_cents: 25000, creator_net_cents: 225000 })] }, { width: 1280, height: 900 })
  await t.page.getByRole('tab', { name: 'Bookings' }).click({ timeout: 15000 })
  await t.page.getByRole('button', { name: 'Refund the client' }).waitFor({ timeout: 5000 }).catch(() => {})
  check('disputed booking is listed with its problem', /No show/.test(await t.page.locator('main').innerText()))
  await t.page.getByRole('button', { name: 'Refund the client' }).click(); await t.page.waitForTimeout(300)
  const r = t.seen.rpc.find(x => x.fn === 'admin_resolve_booking')?.args
  check('refund decision goes through admin_resolve_booking', r?.p_booking === BK && r?.p_release === false, JSON.stringify(r))
  await shot(t.page, 'b07-admin-bookings')
  check('no horizontal scroll (admin bookings)', await noOverflow(t.page))
  check('no page errors (admin bookings)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
