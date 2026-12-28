// Browser checks for the network phases (updates 98–99): one search with "Looking for" alerts, My Pulse on
// Notifications, open times on the Book page, and booking hours in Creator HQ.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/network-check.mjs (preview on :4174, mock env)
import { launch, open, ME } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const b = await launch()
const id = n => `9b1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a${String(n).padStart(2, '0')}`
const day = 864e5, now = Date.now()

// ---- Search: one list across kinds, each with the real next step; save a "looking for" alert
const hits = [
  { kind: 'plan', id: id(1), title: 'Rooftop Jazz Night', subtitle: 'Durban', image_path: null, url_key: null, action: 'open', score: 3 },
  { kind: 'opportunity', id: id(2), title: 'Jazz trio wanted', subtitle: 'Durban', image_path: null, url_key: null, action: 'apply', score: 2 },
  { kind: 'service', id: id(3), title: 'Live jazz set', subtitle: 'Ben', image_path: null, url_key: 'ben', action: 'book', score: 1 },
]
const intents = []
let t = await open(b, '/app/search?q=jazz', { rpc: { search_all: () => hits, intent_save: a => { intents.push({ id: id(9), what: a.p_what, city: a.p_city, kinds: a.p_kinds, expires_at: new Date(now + 30 * day).toISOString(), matches: 0, last_matched_at: null }); return id(9) } }, tables: { intents } })
await t.page.getByText('Rooftop Jazz Night').waitFor({ timeout: 10000 }).catch(() => {})
check('All results show plans, opportunities and services together', await t.page.locator('.srch-hit').count() === 3)
check('each result opens the real flow', await t.page.getByRole('link', { name: 'See and apply' }).getAttribute('href') === `/app/discover/opportunities/${id(2)}` && await t.page.getByRole('link', { name: 'Request to book' }).getAttribute('href') === `/app/book/ben?service=${id(3)}`)
check('a "tell me when something matches" offer is shown', await t.page.getByText('Tell me when a new plan or opportunity matches “jazz”').isVisible())
await t.page.getByLabel('City (optional)').fill('Durban')
await t.page.getByRole('button', { name: 'Tell me' }).click()
await t.page.waitForTimeout(800)
const sv = t.seen.rpc.find(r => r.fn === 'intent_save')
check('saving asks the server with the words and city', sv?.args?.p_what === 'jazz' && sv?.args?.p_city === 'Durban', JSON.stringify(sv?.args))
check('the saved alert is listed as private, with a way to stop it', await t.page.getByText('You’re looking for (only you see this)').isVisible() && await t.page.getByRole('button', { name: 'Stop looking for jazz' }).isVisible())
check('no sideways scroll (search, phone)', await overflow(t.page) <= 0)
await t.page.screenshot({ path: `${SHOTS}/network-search.png` }).catch(() => {})
await t.page.getByRole('button', { name: 'Stop looking for jazz' }).click(); await t.page.waitForTimeout(500)
check('stopping deletes only that alert', (t.seen.writes ?? []).some(w => w.table === 'intents' && w.method === 'DELETE' && w.q.includes(id(9))))
check('no page errors (search)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()


// ---- Search tabs (update 131): ids come ranked from search_ids; without it the old filters are used
const people = (...rows) => ctx => ctx.route('https://mock.supabase.test/rest/v1/profiles?*', r => {
  const u = decodeURIComponent(r.request().url()); if (!/id=in\.|or=\(/.test(u)) return r.fallback()
  ;(people.asked ??= []).push(u); return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(rows) })
})
const missing = { code: 'PGRST202', message: 'Could not find the function public.search_ids(p_kind, p_limit, p_q) in the schema cache' }
const person = (n, username) => ({ id: id(n), username, display_name: username, avatar_path: null, bio: '' })
for (const [name, ids] of [['ranked ids', [id(8), id(7)]], ['no search_ids yet', null]]) {
  t = await open(b, '/app/search?q=thando&tab=people', {
    rpc: { search_ids: () => ids }, rpcError: ids ? {} : { search_ids: missing }, routes: people(person(7, 'thando_b'), person(8, 'thando')),
  })
  await t.page.getByText('@thando_b').waitFor({ timeout: 10000 }).catch(() => {})
  const names = await t.page.locator('.list .item .t-meta').allTextContents()
  check(`people search shows results (${name})`, ids ? names.join() === '@thando,@thando_b' : names.length === 2, names.join())
  check(`people search has no page errors (${name})`, t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}
people.asked = []
t = await open(b, '/app/search?q=thando&tab=people', { rpc: { search_ids: () => [] }, routes: people(person(7, 'thando_b')) })
check('no matches: says so and reads no profiles by filter', await t.page.getByText('No people found for “thando”').waitFor({ timeout: 10000 }).then(() => people.asked.length === 0, () => false), people.asked.join())
await t.ctx.close()


// ---- Notifications: My Pulse, from the server's own rows
const pulse = {
  needs_you: [{ kind: 'booking_request', id: id(4), title: 'Wedding shoot', who: 'Cat', at: new Date(now + 3 * day).toISOString() },
              { kind: 'applications', id: id(2), title: 'Jazz trio wanted', count: 2, at: new Date(now - day).toISOString() }],
  coming_up: [{ kind: 'plan', id: id(1), title: 'Rooftop Jazz Night', at: new Date(now + 2 * day).toISOString(), place: 'Durban' }],
  updates: [{ kind: 'application', id: id(5), title: 'Session drummer', status: 'accepted', at: new Date(now - 3600e3).toISOString() }],
}
t = await open(b, '/app/notifications', { rpc: { my_pulse: () => pulse } })
await t.page.getByRole('region', { name: 'My Pulse' }).waitFor({ timeout: 10000 }).catch(() => {})
const pr = t.page.getByRole('region', { name: 'My Pulse' })
check('My Pulse shows what needs you', await pr.getByText('Cat asked to book you: Wedding shoot').isVisible() && await pr.getByText('2 new applications for Jazz trio wanted').isVisible())
check('…what is coming up, with where', await pr.getByText('Rooftop Jazz Night').isVisible() && await pr.getByText(/Durban/).isVisible())
check('…and application news', await pr.getByText('Your application for Session drummer: accepted').isVisible())
check('rows open the real pages', await pr.getByRole('link', { name: /Wedding shoot/ }).getAttribute('href') === `/app/bookings/${id(4)}`)
check('no sideways scroll (notifications, phone)', await overflow(t.page) <= 0)
await t.page.screenshot({ path: `${SHOTS}/network-pulse.png` }).catch(() => {})
check('no page errors (notifications)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()
t = await open(b, '/app/notifications', { rpc: { my_pulse: () => null } })
await t.page.waitForTimeout(2000)
check('switched off (or nothing): no Pulse card at all', await t.page.getByRole('region', { name: 'My Pulse' }).count() === 0)
await t.ctx.close()

// ---- Book page: free start times from the creator's hours; tapping one fills the date and time
const slot = new Date(now + 3 * day); slot.setHours(10, 0, 0, 0)
const slot2 = new Date(slot.getTime() + 3600e3)
t = await open(b, '/app/book/alice', {
  rpc: { creator_open_slots: () => [{ starts_at: slot.toISOString() }, { starts_at: slot2.toISOString() }] },
  tables: { creator_profiles: [{ user_id: ME, headline: 'Photographer', about: '', open_to: ['bookings'], visibility: 'public', links: [] }], booking_services: [{ id: id(6), creator: ME, title: 'Portrait session', description: '', duration_minutes: 60, price_cents: 80000, active: true }] },
})
await t.page.getByText('Open times from').waitFor({ timeout: 10000 }).catch(() => {})
const csAll = t.seen.rpc.filter(r => r.fn === 'creator_open_slots'), cs = csAll[0]
check('open times are asked once, for the chosen service length', csAll.length === 1 && cs?.args?.p_minutes === 60, JSON.stringify(csAll))
check('free times are offered as quick picks', await t.page.locator('.book-slots .chip').count() === 2)
await t.page.locator('.book-slots .chip').first().click()
const dv = await t.page.getByLabel('Date').inputValue(), tv = await t.page.getByLabel('Start time').inputValue()
check('tapping a time fills date and start time', tv === '10:00' && dv.length === 10, `${dv} ${tv}`)
await t.page.screenshot({ path: `${SHOTS}/network-book.png` }).catch(() => {})
check('no page errors (book)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- Creator HQ → Bookings: weekly hours
t = await open(b, '/app/hq?tab=bookings', { rpc: { my_commercial_terms: () => ({ plan: 'creator_free', rates: { booking: 1500 } }) }, tables: { creator_profiles: [{ user_id: ME, headline: 'Photographer', about: '', open_to: ['bookings'], visibility: 'public', links: [] }], booking_availability: [{ id: id(7), weekday: 1, start_min: 540, end_min: 1020, timezone: 'Africa/Johannesburg' }] } })
await t.page.getByRole('heading', { name: 'Booking hours' }).waitFor({ timeout: 10000 }).catch(() => {})
check('your hours are listed', await t.page.getByText('Monday 09:00–17:00').isVisible())
check('it says hours are optional and bookings stay private', await t.page.getByText(/Nobody sees what is already booked/).isVisible())
await t.page.locator('#cb-hd').selectOption('3'); await t.page.locator('#cb-hf').fill('18:00'); await t.page.locator('#cb-ht').fill('22:00')
await t.page.getByRole('button', { name: 'Add hours' }).click(); await t.page.waitForTimeout(600)
const ins = (t.seen.writes ?? []).find(w => w.table === 'booking_availability' && w.method === 'POST')
check('adding saves the day and minutes (the server sets who)', ins?.body?.weekday === 3 && ins?.body?.start_min === 1080 && ins?.body?.end_min === 1320 && !('creator' in (ins?.body ?? {})), JSON.stringify(ins?.body))
check('no sideways scroll (HQ, phone)', await overflow(t.page) <= 0)
await t.page.getByRole('heading', { name: 'Booking hours' }).scrollIntoViewIfNeeded().catch(() => {})
await t.page.screenshot({ path: `${SHOTS}/network-hours.png` }).catch(() => {})
check('no page errors (HQ)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

await b.close()
console.log(failed ? `${failed} network check(s) failed` : 'all network checks passed')
process.exit(failed ? 1 : 0)
