// Profile work, lifestyle, booking and connections screens against a MOCKED backend.
import { launch, open, me } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null)
const ID = 'cccccccc-0000-4000-8000-000000000003'
const prof = { id: ID, username: 'yen', display_name: 'Yen', bio: 'DJ, producer and photographer', avatar_path: null, location: null, interests: ['Music'], dm_policy: 'everyone' }
const creator = { user_id: ID, headline: 'DJ & Music Producer', about: '', open_to: ['bookings', 'collaborations'], visibility: 'public', collab_types: ['music_feature', 'live_show', 'editorial'] }
const svc = (n, title, price) => ({ id: `eeeeeeee-0000-4000-8000-00000000000${n}`, creator: ID, title, description: 'A set built around your crowd.', price_cents: price, duration_minutes: 120, active: true, sort: n })
const rel = (n, kind, title) => ({ id: `ffffffff-0000-4000-8000-00000000000${n}`, owner: ID, kind, title, genre: 'Amapiano', artwork_path: null, release_date: '2026-05-01', description: '', status: 'published', visibility: 'public', created_at: '2026-05-01T00:00:00Z' })
const tables = {
  creator_profiles: [creator],
  creator_disciplines: [{ slug: 'dj', label: 'DJ', category: 'music', discipline: 'dj', is_primary: true, since_year: 2019 }, { slug: 'photographer', label: 'Photographer', category: 'visual', discipline: 'photographer', is_primary: false, since_year: 2021 }],
  creator_profile_disciplines: [{ discipline: 'dj', is_primary: true, since_year: 2019 }, { discipline: 'photographer', is_primary: false, since_year: 2021 }],
  booking_services: [svc(1, 'Club set', 200000), svc(2, 'Wedding', 450000), svc(3, 'Studio production', null)],
  portfolio_items: [], music_releases: [rel(1, 'single', 'Night Drive'), rel(2, 'single', 'Sunrise'), rel(3, 'album', 'Home')],
}
const rpc = {
  profile_stats: () => ({ friends: 4, posts: 3, followers: 6, following: 11, i_follow: false, follows_me: false, likes: 2500, i_like: true }),
  profile_world: () => ({ enabled: true, interests: ['Music'], can: {} }),
  common_ground: () => ({ friends: true, mutual: [], plans: [] }),
  start_dm: () => 'abababab-0000-4000-8000-000000000001',
}
const browser = await launch()
const go = url => open(browser, url, { profile: prof, rpc, tables })

let t = await go('/app/u/yen?tab=work')
await t.page.locator('.wk-views').waitFor({ timeout: 8000 }).catch(() => {})
await t.page.waitForTimeout(600)
check('work: three side-by-side tabs', (await t.page.locator('.wk-views [role=tab]').count()) === 3)
check('work: no sideways scroll', !(await t.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)))
await shot(t.page, 'work')
await t.page.getByRole('button', { name: 'Collaborate' }).first().click()
await t.page.locator('.clb-msg textarea').waitFor({ timeout: 4000 }).catch(() => {})
check('collab: the types they chose, with a ready message', (await t.page.locator('.clb-kind').count()) === 3 && (await t.page.locator('.clb-msg textarea').inputValue()).startsWith('Hi Yen'))
await t.page.waitForTimeout(700); await shot(t.page, 'collab')
await t.page.getByRole('button', { name: 'Open chat with this message' }).click()
await t.page.waitForURL(/\/app\/messages\//, { timeout: 5000 }).catch(() => {})
check('collab: opens the chat with the words waiting', new URL(t.page.url()).pathname.startsWith('/app/messages/'))
await t.ctx.close()

t = await go('/app/u/yen?w=life')
await t.page.locator('.ls-dial, .pw').first().waitFor({ timeout: 8000 }).catch(() => {})
await t.page.waitForTimeout(800)
check('header: availability and one work button', (await t.page.locator('.pf-strip .pf-cell').count()) === 2)
check('lifestyle: the four parts of a day', (await t.page.locator('.ls-part').count()) === 4)
await shot(t.page, 'header-life')
await t.page.locator('.pf-work').click()
await t.page.locator('.wsh').first().waitFor({ timeout: 4000 }).catch(() => {})
await t.page.waitForTimeout(700); await shot(t.page, 'worksheet')
check('work button unwraps each kind of work', (await t.page.locator('.wsh').count()) >= 2)
await t.ctx.close()

t = await go('/app/book/yen')
await t.page.locator('.bk-bar').waitFor({ timeout: 8000 }).catch(() => {})
const send = t.page.getByRole('button', { name: 'Send booking request' })
check('book: cannot send until complete', await send.isDisabled())
await shot(t.page, 'book-top')
await t.page.getByLabel('Date').fill('2027-06-01'); await t.page.getByLabel('Start time').fill('18:00')
await t.page.getByLabel('What do you need?').fill('A two hour set for a birthday.')
check('book: still blocked without a place', await send.isDisabled())
await t.page.locator('#bk-l').fill('Johan')
await t.page.locator('.plc-list').waitFor({ timeout: 4000 }).catch(() => {})
check('book: places are suggested while typing', (await t.page.locator('.plc-list [role=option]').count()) > 0)
await t.page.locator('#bk-l').scrollIntoViewIfNeeded(); await shot(t.page, 'book-where')
await t.page.locator('.plc-list [role=option]').first().click()
check('book: ready once everything is in', await send.isEnabled())
check('book: no sideways scroll', !(await t.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)))
await t.ctx.close()

t = await go('/app/u/yen/music')
await t.page.locator('.am-rail').first().waitFor({ timeout: 8000 }).catch(() => {})
check('music: releases on sideways rails', (await t.page.locator('.am-rail').count()) === 2)
await shot(t.page, 'music')
await t.ctx.close()

const maps = body => [body.op === 'status' ? { configured: true } : body.op === 'autocomplete' ? { results: [{ place_id: 'ChIJabcdefghij', text: 'Thavhani Mall, Thohoyandou', main: 'Thavhani Mall', secondary: 'Thohoyandou' }] } : { name: null, address: 'Thohoyandou', lat: -22.9781, lng: 30.4516, city: 'Thohoyandou', country: 'South Africa' }]
t = await open(browser, '/app/discover', { fn: { maps } })
await t.page.locator('.dloc').first().click()
await t.page.getByRole('dialog').getByRole('button', { name: /Pick another town or city/ }).click()
await t.page.getByRole('textbox').or(t.page.getByRole('searchbox')).last().fill('Thavh')
const hit = t.page.getByRole('button', { name: /Thavhani Mall/ })
await hit.waitFor({ timeout: 5000 }).catch(() => {})
check('town box: Google suggests places, not only cities', await hit.count() === 1)
await shot(t.page, 'town-search')
await hit.click(); await t.page.waitForTimeout(600)
check('town box: the picked place becomes where Discover looks', (await t.page.evaluate(() => localStorage.getItem('vybe:place') ?? '')).includes('Thavhani Mall'))
await t.ctx.close()

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall passed')
process.exit(failed ? 1 : 0)
