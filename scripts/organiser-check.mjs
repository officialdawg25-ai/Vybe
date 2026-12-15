// The organiser's event console (pages/PlanDetail + components/plans/EventConsole), in a real browser against a MOCKED
// backend: every number comes from the mocked server rows (tickets sold per type, paid orders, door dashboard), the launch
// checklist follows the event's real fields, sections switch, buttons sit side by side without overlapping, and attendees
// never see the console. Build with VITE_SUPABASE_URL=https://mock.supabase.test, serve on BASE_URL. SHOTS=<dir> saves screenshots.
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')

const BASE = process.env.BASE_URL ?? 'http://localhost:4174', SHOTS = process.env.SHOTS
const ME = 'aaaaaaaa-0000-4000-8000-000000000001', EV = 'cccccccc-0000-4000-8000-000000000001'
const GA = 'dddddddd-0000-4000-8000-000000000001', VIP = 'dddddddd-0000-4000-8000-000000000002'
const now = new Date().toISOString(), later = new Date(Date.now() + 9 * 86400_000).toISOString()
const day = n => new Date(Date.now() - n * 86400_000).toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'alice@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: null, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone' }
const baseEvent = { id: EV, host: ME, title: 'Soweto Jazz Night', description: 'Live jazz under the stars.', cover_path: null, starts_at: later, ends_at: null, timezone: 'Africa/Johannesburg', location: 'Orlando', visibility: 'public', capacity: 300, community_id: null, price_cents: 15000, currency: 'ZAR', ticket_url: null, status: 'active', format: 'in_person', organization_id: null, city: 'Soweto', venue: 'Orlando Amphitheatre', address: 'Mooki St', sales_review: 'approved', sales_review_note: '', category: 'concerts', profiles: { id: ME, username: 'alice', display_name: 'Alice', avatar_path: null } }
const types = [
  { id: GA, event_id: EV, name: 'General', description: '', kind: 'single', group_size: 1, price_cents: 15000, currency: 'ZAR', quantity_total: 200, max_per_order: 6, sales_start: null, sales_end: null, status: 'active', sort: 0, seating: 'general', seat_selection: null },
  { id: VIP, event_id: EV, name: 'VIP', description: 'Front tables', kind: 'single', group_size: 1, price_cents: 45000, currency: 'ZAR', quantity_total: 40, max_per_order: 4, sales_start: null, sales_end: null, status: 'active', sort: 1, seating: 'general', seat_selection: null },
]
const taken = { [GA]: 74, [VIP]: 31 }
// Paid orders over the last week: 7 orders, R 3 900 in ticket sales.
const orders = [[0, 30000], [0, 45000], [1, 90000], [2, 15000], [3, 60000], [5, 105000], [6, 45000]].map(([d, c], i) => ({ id: `ffffffff-0000-4000-8000-00000000000${i}`, subtotal_cents: c, fee_cents: 0, total_cents: c, status: 'paid', created_at: day(d), paid_at: day(d) }))

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }) }
const a11y = async (page, sel) => page.evaluate(async ([src, s]) => { eval(src); const r = await axe.run(s, { runOnly: ['wcag2a', 'wcag2aa'] }); return r.violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => `${v.id}:${v.nodes.map(n => n.target.join(' ')).join(',')}`) }, [axe, sel])

async function open(w = {}, viewport = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 900, isMobile: viewport.width < 900 })
  const seen = { rpc: [], patch: [] }
  const event = { ...baseEvent, ...(w.event ?? {}) }
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  await ctx.route('https://mock.supabase.test/**', route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = (b, status = 200, extra = {}) => route.fulfill({ status, headers: { ...h, ...extra }, contentType: 'application/json', body: JSON.stringify(b) })
    const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    const body = () => { try { return JSON.parse(r.postData() ?? 'null') } catch { return null } }
    const p = u.pathname
    if (p.startsWith('/rest/v1/rpc/')) {
      const fn = p.slice('/rest/v1/rpc/'.length), a = body(); seen.rpc.push({ fn, args: a })
      if (fn === 'my_profile') return json(me)
      if (fn === 'can_manage_event') return json(!w.buyer)
      if (fn === 'ticket_units_taken') return json(taken[a?.tt] ?? 0)
      if (fn === 'admission_dashboard') return json({ admitted: 0, issued: 105, inside_now: 0, capacity: 300, by_decision: {}, by_gate: [], repeat_denials: [], active_scanners: [], unseated: 0 })
      if (fn === 'event_social') return json({ going: 58, interested: 21, saved: false, mine: null, people: [] })
      return json(null)
    }
    if (r.method() === 'PATCH') { seen.patch.push({ p, body: body() }); return json(null, 204) }
    if (p === '/rest/v1/events') { const ev = w.buyer ? { ...event, host: 'bbbbbbbb-0000-4000-8000-000000000002' } : event; return json(obj ? ev : [ev]) }
    if (p === '/rest/v1/ticket_types') {
      if ((r.headers().prefer ?? '').includes('count=exact')) return json([], 200, { 'content-range': `0-0/${w.noTickets ? 0 : 2}` })
      return json(w.noTickets ? [] : types)
    }
    if (p === '/rest/v1/orders') {
      if ((r.headers().prefer ?? '').includes('count=exact')) return json([], 200, { 'content-range': '*/0' })
      return json(obj ? null : orders)
    }
    if (p === '/rest/v1/event_lineup') return json(w.lineup ? [{ id: 'l1', name: 'Thandi Ntuli', role: 'headliner', bio: '', image_path: null, sort: 0, status: 'confirmed', status_note: '' }] : [])
    if (p === '/rest/v1/profiles') return json(obj ? me : [me])
    return json(obj ? null : [])
  })
  const page = await ctx.newPage(); const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/app/plans/${EV}`)
  return { ctx, page, seen, errors }
}

/** No two visible buttons/links in `sel` overlap each other. */
const overlaps = page => page.evaluate(() => {
  const els = [...document.querySelectorAll('main button, main a.btn, main .btn')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[aria-hidden="true"]') })
  const out = []
  for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
    if (els[i].contains(els[j]) || els[j].contains(els[i])) continue
    const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect()
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    if (x > 2 && y > 2) out.push(`${els[i].textContent.trim().slice(0, 24) || els[i].getAttribute('aria-label')} × ${els[j].textContent.trim().slice(0, 24) || els[j].getAttribute('aria-label')}`)
  }
  return out
})

if (process.env.BEFORE) {
  const t = await open()
  await t.page.waitForSelector('.ev-hero', { timeout: 15000 }); await t.page.waitForTimeout(1500)
  await shot(t.page, 'organiser-before')
  console.log('overlaps:', (await overlaps(t.page)).join(' | ') || 'none')
  await t.ctx.close(); await browser.close(); process.exit(0)
}

// 1. The console: real numbers, checklist from the event's fields, sections.
{
  const t = await open()
  await t.page.waitForSelector('.ec', { timeout: 15000 }); await t.page.waitForTimeout(800)
  const stats = await t.page.locator('.ec-stats').innerText()
  check('tickets sold = sum of each type’s taken units (74 + 31 of 240)', /105\s*\/\s*240/.test(stats), stats.replace(/\n/g, ' | '))
  check('ticket sales = sum of paid orders (R 3 900)', /R\s?3\s?900/.test(stats), stats.replace(/\n/g, ' | '))
  check('RSVPs come from the server’s count (58 going)', /58/.test(stats))
  check('days to go is counted from the start date', /9\s*days/i.test(await t.page.locator('.ec-head').innerText()))
  const list = await t.page.locator('.ec-steps').innerText()
  check('checklist: no cover photo is an open step with a button', /cover/i.test(list) && await t.page.locator('.ec-step:not(.done)').filter({ hasText: /cover/i }).getByRole('button').count() === 1, list.replace(/\n/g, ' | '))
  check('checklist: tickets on sale and approved count as done', await t.page.locator('.ec-step.done').filter({ hasText: /tickets/i }).count() >= 1)
  check('the sales chart has one bar per day of the last 14', await t.page.locator('.ec-spark i').count() === 14)
  check('no buttons overlap on a phone', (await overlaps(t.page)).length === 0, (await overlaps(t.page)).join(' | '))
  await shot(t.page, 'organiser-overview')
  let ax = await a11y(t.page, '.ec'); check('console overview: no serious accessibility findings', ax.length === 0, ax.join(' | '))
  for (const [tab, marker] of [['Tickets', '#tix-h'], ['Door', '.ec-door'], ['Promote', '#ot-h'], ['Audience', '#rq-h']]) {
    await t.page.getByRole('tab', { name: tab }).click(); await t.page.waitForTimeout(400)
    check(`the ${tab} section opens`, await t.page.locator(marker).count() > 0)
    const o = await overlaps(t.page); check(`${tab}: no buttons overlap`, o.length === 0, o.join(' | '))
    await shot(t.page, `organiser-${tab.toLowerCase()}`)
  }
  await t.page.getByRole('tab', { name: 'Settings' }).click(); await t.page.waitForTimeout(300)
  check('settings holds edit, cancel and delete', await t.page.getByRole('button', { name: /Edit details/ }).count() === 1 && await t.page.getByRole('button', { name: /Cancel this plan/ }).count() === 1 && await t.page.getByRole('button', { name: /Delete/ }).count() >= 1)
  await shot(t.page, 'organiser-settings')
  ax = await a11y(t.page, '.ec'); check('console settings: no serious accessibility findings', ax.length === 0, ax.join(' | '))
  // Quick action: the cover photo step opens the cover sheet.
  await t.page.getByRole('tab', { name: 'Overview' }).click()
  await t.page.locator('.ec-step').filter({ hasText: /cover/i }).getByRole('button').click()
  check('the cover step opens the cover photo sheet', await t.page.getByRole('dialog').count() === 1)
  check('no page errors', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. Attendee view: no console, the public page as before.
{
  const t = await open({ buyer: true })
  await t.page.waitForSelector('.ev-hero', { timeout: 15000 }); await t.page.waitForTimeout(800)
  check('attendees never see the console', await t.page.locator('.ec').count() === 0)
  check('attendees still see the tickets', await t.page.locator('#tix-h').count() === 1)
  await t.ctx.close()
}

// 3. A new event without tickets: the checklist leads to adding them; the "see as guests" switch shows the public page.
{
  const t = await open({ noTickets: true, event: { description: '', sales_review: 'not_submitted' } })
  await t.page.waitForSelector('.ec', { timeout: 15000 }); await t.page.waitForTimeout(600)
  const next = await t.page.locator('.ec-next').innerText()
  check('next best step names the missing tickets first', /ticket/i.test(next), next.replace(/\n/g, ' | '))
  await t.page.getByRole('button', { name: /See it as guests do/ }).click(); await t.page.waitForTimeout(300)
  check('guest preview hides the console and shows the public page', await t.page.locator('.ec-body').count() === 0 && await t.page.locator('.guide').count() >= 1)
  await shot(t.page, 'organiser-preview')
  await t.ctx.close()
}

// 4. Desktop: the console sits in a wide layout without overlaps.
{
  const t = await open({}, { width: 1280, height: 900 })
  await t.page.waitForSelector('.ec', { timeout: 15000 }); await t.page.waitForTimeout(600)
  const o = await overlaps(t.page); check('desktop: no buttons overlap', o.length === 0, o.join(' | '))
  await shot(t.page, 'organiser-desktop')
  await t.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll organiser console checks passed')
process.exit(failures ? 1 : 0)
