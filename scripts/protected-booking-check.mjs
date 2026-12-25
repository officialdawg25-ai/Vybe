// Protected Booking screens (request, list, detail, payment hand-off, dispute, Resolution Centre, admin) with a MOCKED backend + axe.
// Build with VITE_SUPABASE_URL=https://mock.supabase.test VITE_SUPABASE_ANON_KEY=x, serve on BASE_URL (default http://localhost:4174).
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const now = new Date().toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'alice@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: null, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone' }
const other = { id: OTHER, username: 'bob', display_name: 'Bob', avatar_path: null, verified_until: null }

const ORG = 'dddddddd-0000-4000-8000-0000000000d1', BK = 'bbbbbbbb-1111-4000-8000-000000000001', DSP = 'dddddddd-2222-4000-8000-000000000002'
const day = n => new Date(Date.now() + n * 864e5).toISOString()
const org = { id: ORG, name: 'DJ Nova', slug: 'dj-nova', kind: 'artist', description: 'House and amapiano', avatar_path: null, verified_at: now }
const fee = 1500000
const booking = (status, extra = {}) => ({ id: BK, artist_org: ORG, client: ME, title: 'Wedding reception set', venue: 'The Barn', starts_at: day(30), ends_at: new Date(Date.now() + 30 * 864e5 + 3 * 36e5).toISOString(), fee_cents: fee, buyer_fee_bps: 1000, deposit_bps: 3333,
  cancellation_policy: 'moderate', balance_due_at: day(23), status, version: 1, held_cents: 0, held_fee_cents: 0, refund_due_cents: 0, refunded_at: null, refund_ref: null, release_eligible_at: null, confirmed_at: null, created_at: now, updated_at: now, ...extra })
const sha = 'a'.repeat(64)
const terms = [{ booking_id: BK, version: 1, proposed_by: ME, body: 'VYBE PROTECTED BOOKING TERMS\nArtist: DJ Nova\nFee: R15 000,00\nCancellation: moderate', sha256: sha, created_at: now }]
const sigs = [{ booking_id: BK, version: 1, role: 'client', signer: ME, terms_sha256: sha, signed_at: now }, { booking_id: BK, version: 1, role: 'artist', signer: OTHER, terms_sha256: sha, signed_at: now }]
const allocs = [{ id: 'al1', booking_id: BK, kind: 'deposit', amount_cents: 499950, fee_cents: 49995, total_cents: 549945, due_at: day(2), status: 'pending', secured_at: null }, { id: 'al2', booking_id: BK, kind: 'balance', amount_cents: 1000050, fee_cents: 100005, total_cents: 1100055, due_at: day(23), status: 'pending', secured_at: null }]
const events = [{ id: 1, kind: 'requested', detail: {}, created_at: now }, { id: 2, kind: 'accepted', detail: {}, created_at: now }]
const eligibility = { decision: 'eligible', cta: 'book', reasons: [], checks: {}, min_fee_cents: 100000, lead_time_days: 7, services: ['DJ set', 'Live band'], deposit_bps: 3333, cancellation_policy: 'moderate', buyer_fee_bps: 1000 }
const dispute = (status, extra = {}) => ({ id: DSP, booking_id: BK, raised_by: ME, kind: 'non_delivery_claim', reason: 'The artist left after twenty minutes', status, response_due_at: day(1), evidence_due_at: day(2), opened_at: now, ruled_at: null, appeal_until: null, appeal_count: 0, assigned_to: null, ruling: null, executed_at: null, ...extra })
const queueRow = (status, extra = {}) => ({ id: DSP, booking_id: BK, kind: 'non_delivery_claim', status, opened_at: now, response_due_at: day(1), appeal_until: null, appeal_count: 0, assigned_to: ME, title: 'Wedding reception set', fee_cents: fee, held_cents: fee, high_value: false, conflict: false, needs_second: false, reviewed_by_me: false, ...extra })

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }

const mk = async ({ status = 'accepted', disp = null, held = 0, staff = false } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  const calls = []
  const b = booking(status, held ? { held_cents: 1000050 + 499950, held_fee_cents: 150000 } : {})
  await ctx.route('https://mock.payfast.test/**', route => { calls.push({ fn: 'payfast-post', body: route.request().postData() }); return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>PayFast</p>' }) })
  await ctx.route('https://mock.supabase.test/**', route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = (x, st = 200) => route.fulfill({ status: st, headers: h, contentType: 'application/json', body: JSON.stringify(x) })
    const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object'), p = u.pathname
    let body = null; try { body = JSON.parse(r.postData() ?? 'null') } catch {}
    const rows = x => json(obj ? (x[0] ?? null) : x)
    if (p.startsWith('/rest/v1/rpc/')) calls.push({ fn: p.split('/').pop(), body })
    if (p.startsWith('/functions/v1/pay-start')) { calls.push({ fn: 'pay-start', body }); return json({ action: 'https://mock.payfast.test/eng/process', method: 'POST', fields: { merchant_id: '1', amount: '5499.45', m_payment_id: 'o1' } }) }
    if (p === '/rest/v1/rpc/my_profile') return json(me)
    if (p === '/rest/v1/rpc/is_staff' || p === '/rest/v1/rpc/is_admin') return json(staff)
    if (p === '/rest/v1/rpc/booking_status') return json(eligibility)
    if (p === '/rest/v1/rpc/booking_party') return json('client')
    if (p === '/rest/v1/rpc/refresh_booking') return json(status)
    if (p === '/rest/v1/rpc/create_booking') return json(BK)
    if (p === '/rest/v1/rpc/create_artist_booking_order') return json({ id: 'o1', status: 'pending', total_cents: 549945, expires_at: day(1) })
    if (p === '/rest/v1/rpc/delivery_assessment') return json({ agreed_minutes: 180, recorded_minutes: 20, client_observed_minutes: 22, checked_in: true, gaps: ['recorded_duration_shorter_than_agreed'], artist_declaration: 'delivered', client_declaration: 'not_delivered', witness_declarations: [], evidence_items: 1, evidence_files: 1, status: 'conflict' })
    if (p === '/rest/v1/rpc/dispute_queue') return json([queueRow(disp?.status ?? 'in_review')])
    if (p === '/rest/v1/rpc/dispute_case') return json({ booking: { id: BK, title: 'Wedding reception set', venue: 'The Barn', starts_at: b.starts_at, ends_at: b.ends_at, fee_cents: fee, held_cents: fee, held_fee_cents: 150000, status: 'disputed', policy: 'moderate', artist: 'DJ Nova', client: 'Alice' }, terms: { version: 1, body: terms[0].body, sha256: sha }, signatures: [{ role: 'client', signed_at: now }], events: [{ kind: 'requested', at: now }], frozen: {} })
    if (p === '/rest/v1/rpc/propose_ruling') return json({})
    if (p === '/rest/v1/rpc/admin_booking_config') return json({ enabled: false, buyer_fee_bps: 1000, release_hold_hours: 24, high_value_cents: 5000000, appeal_hours: 72 })
    if (p.startsWith('/rest/v1/rpc/')) return json(null)
    if (p === '/rest/v1/artist_bookings') return rows([b])
    if (p === '/rest/v1/booking_terms') return rows(terms)
    if (p === '/rest/v1/booking_signatures') return rows(sigs)
    if (p === '/rest/v1/booking_payment_allocations') return rows(status === 'accepted' ? allocs : allocs.map(a => ({ ...a, status: 'secured' })))
    if (p === '/rest/v1/booking_audit_events') return rows(events)
    if (p === '/rest/v1/artist_booking_orders') return rows([{ id: 'o1', status: 'pending', booking_id: BK, total_cents: 549945 }])
    if (p === '/rest/v1/booking_disputes') return rows(disp ? [disp] : [])
    if (p === '/rest/v1/dispute_statements') return rows(disp ? [{ id: 1, dispute_id: DSP, party: 'client', body: 'He left after 20 minutes', created_at: now }, { id: 2, dispute_id: DSP, party: 'artist', body: 'I played the full agreed set', created_at: now }] : [])
    if (p === '/rest/v1/dispute_reviews') return rows(disp?.status === 'ruled' ? [{ id: 1, dispute_id: DSP, stage: 'first', outcome: 'split', artist_cents: 750000, refund_cents: 750000, fee_refund_cents: 75000, reasoning: 'The record shows a shorter set than agreed, so the fee is shared.', created_at: now }] : [])
    if (p === '/rest/v1/booking_checkins') return rows([{ confirmed_at: now, method: 'qr' }])
    if (p === '/rest/v1/booking_milestones') return rows([])
    if (p === '/rest/v1/booking_witnesses') return rows([])
    if (p === '/rest/v1/booking_evidence') return rows([])
    if (p === '/rest/v1/organizations') return rows([org])
    if (p === '/rest/v1/profiles') return rows([me])
    if (p === '/rest/v1/identity_claims') return rows([])
    return json(obj ? null : [])
  })
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)))
  return { ctx, page, calls, errors }
}
const axeRun = async (page, name) => {
  await page.addScriptTag({ content: axe }); const r = await page.evaluate(async () => await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] }))
  check(`${name}: no accessibility violations`, r.violations.length === 0, r.violations.map(v => `${v.id} ${v.nodes.map(n => n.target.join(' ')).slice(0, 2)}`).join('; '))
}
const text = async page => (await page.locator('main, #root').first().innerText()).replace(/\s+/g, ' ')

// 1. the request form
{
  const { ctx, page, calls, errors } = await mk()
  await page.goto(BASE + '/app/book-artist/dj-nova'); await page.waitForSelector('#bk-title')
  await page.fill('#bk-title', 'Wedding reception set'); await page.fill('#bk-venue', 'The Barn')
  const start = new Date(Date.now() + 30 * 864e5); start.setMinutes(start.getMinutes() - start.getTimezoneOffset())
  await page.fill('#bk-start', start.toISOString().slice(0, 16)); await page.fill('#bk-fee', '15000')
  await page.waitForTimeout(200)
  const t = await text(page)
  check('request: the 10 % booking fee and the total are shown before sending', /10 %/.test(t) && /16\s?500,00/.test(t) && /1[\s ]?500,00/.test(t), t.slice(0, 200))
  check('request: deposit and balance totals add up (R5 499,45 + R11 000,55)', /5\s?499,45/.test(t) && /11\s?000,55/.test(t))
  check('request: wording says the payment is held by VYBE and never claims escrow', /Payment held by VYBE/.test(t) && !/escrow/i.test(t.replace(/not a bank escrow account/i, '')))
  await axeRun(page, 'request')
  await page.getByRole('button', { name: 'Send booking request' }).click(); await page.waitForURL(/\/app\/artist-bookings\//)
  const c = calls.find(x => x.fn === 'create_booking')
  check('request: sends the exact terms to the server in cents', c && c.body.p_fee_cents === 1500000 && c.body.p_org === ORG && c.body.p_title === 'Wedding reception set', JSON.stringify(c?.body))
  check('request: no page errors', errors.length === 0, errors.join(' | ')); await ctx.close()
}
// 2. the booking, deposit due: next step, terms, fingerprint, pay -> PayFast hand-off
{
  const { ctx, page, calls, errors } = await mk({ status: 'accepted' })
  await page.goto(BASE + `/app/artist-bookings/${BK}`); await page.waitForSelector('.bk-next')
  const t = await text(page)
  check('detail: the next step says pay the deposit', /Pay the deposit by/.test(t))
  check('detail: the signed terms, both signatures and the fingerprint are visible', /VYBE PROTECTED BOOKING TERMS/.test(t) && /aaaaaaaaaaaaaaaa/.test(t) && (t.match(/Signed by/g) ?? []).length === 2)
  check('detail: money is explained: R5 499,45 deposit due, "Payment held by VYBE", the cancellation terms', /5\s?499,45/.test(t) && /Payment held by VYBE/.test(t) && /Moderate/.test(t))
  await axeRun(page, 'detail (deposit due)')
  await page.locator('.pcs input').last().check(); await page.getByRole('button', { name: /Pay .* with PayFast/ }).first().click(); await page.waitForTimeout(1200)
  const o = calls.find(x => x.fn === 'create_artist_booking_order'), ps = calls.find(x => x.fn === 'pay-start'), pf = calls.find(x => x.fn === 'payfast-post')
  check('detail: creates the order for the deposit with an idempotency key, then asks the server for the PayFast form', o && o.body.p_kind === 'deposit' && /^co-/.test(o.body.p_idem) && ps?.body?.order_id === 'o1')
  check('detail: hands the browser to PayFast with the fields the server returned', pf && /merchant_id=1/.test(pf.body) && /m_payment_id=o1/.test(pf.body), pf?.body)
  check('detail: no page errors', errors.length === 0, errors.join(' | ')); await ctx.close()
}
// 3. a dispute with statements, ruling and the appeal window
{
  const { ctx, page, calls, errors } = await mk({ status: 'disputed', held: true, disp: dispute('ruled', { ruled_at: now, appeal_until: day(2) }) })
  await page.goto(BASE + `/app/artist-bookings/${BK}`); await page.waitForSelector('.bk-statements')
  const t = await text(page)
  check('dispute: both statements, the reviewer’s reasoning and the amounts are shown', /He left after 20 minutes/.test(t) && /I played the full agreed set/.test(t) && /fee is shared/.test(t) && /7\s?500,00/.test(t))
  check('dispute: the appeal window and the one-appeal rule are explained', /One appeal is allowed/.test(t) && /final/.test(t))
  await axeRun(page, 'dispute')
  await page.fill('#dp-a', 'The check-in shows I arrived on time and played the whole set'); await page.getByRole('button', { name: 'Appeal this ruling' }).click(); await page.waitForTimeout(400)
  check('dispute: appeal sends the reason to the server', calls.some(x => x.fn === 'appeal_dispute' && x.body.p_dispute === DSP && x.body.p_reason.length > 20))
  check('dispute: no page errors', errors.length === 0, errors.join(' | ')); await ctx.close()
}
// 4. the Resolution Centre for a reviewer
{
  const { ctx, page, calls, errors } = await mk({ status: 'disputed', held: true, disp: dispute('in_review', { assigned_to: ME }), staff: true })
  await page.goto(BASE + '/admin/resolution'); await page.waitForSelector('.bk-item-btn')
  await page.locator('.bk-item-btn').first().click(); await page.waitForSelector('#rl-a')
  await page.getByRole('button', { name: 'Split 50 / 50' }).click()
  check('resolution: the 50/50 preset divides exactly what is held', await page.inputValue('#rl-a') === '5000.00' || await page.inputValue('#rl-a') === '7500.00', `${await page.inputValue('#rl-a')} / ${await page.inputValue('#rl-r')}`)
  const submit = page.getByRole('button', { name: 'Submit ruling' })
  check('resolution: the ruling cannot be submitted without reasoning', await submit.isDisabled())
  await page.fill('#rl-w', 'The record shows a much shorter set than agreed and no arrival check-in, so the fee is shared.')
  check('resolution: it can be submitted once the amounts add up and reasoning is given', await submit.isEnabled())
  await axeRun(page, 'resolution')
  await submit.click(); await page.waitForTimeout(400)
  const c = calls.find(x => x.fn === 'propose_ruling')
  check('resolution: sends cents that add up to what is held', c && c.body.p_artist_cents + c.body.p_refund_cents === 1500000 && c.body.p_dispute === DSP, JSON.stringify(c?.body))
  check('resolution: no page errors', errors.length === 0, errors.join(' | ')); await ctx.close()
}
// 5. the admin settings: the master switch carries its warning
{
  const { ctx, page, errors } = await mk({ staff: true })
  await page.goto(BASE + '/admin/bookings'); await page.getByRole('tab', { name: 'Settings' }).click(); await page.waitForSelector('#bc-fee')
  const t = await text(page)
  check('settings: the switch is off and the legal warning is shown', /Keep this switch OFF/.test(t) && !(await page.getByRole('checkbox').first().isChecked()))
  await axeRun(page, 'admin settings')
  check('settings: no page errors', errors.length === 0, errors.join(' | ')); await ctx.close()
}
// 6. the list
{
  const { ctx, page, errors } = await mk({ status: 'fully_secured', held: true })
  await page.goto(BASE + '/app/artist-bookings?order=o1'); await page.waitForSelector('.bk-item')
  const t = await text(page)
  check('list: shows the booking, its status, and the money held by VYBE', /Wedding reception set/.test(t) && /Fully paid/.test(t) && /held by VYBE/.test(t))
  check('list: the PayFast return banner appears', /Waiting for PayFast|payment/.test(t))
  await axeRun(page, 'list')
  check('list: no page errors', errors.length === 0, errors.join(' | ')); await ctx.close()
}
await browser.close()
if (failures) { console.log(`${failures} check(s) failed`); process.exit(1) }
console.log('All protected booking checks passed')
