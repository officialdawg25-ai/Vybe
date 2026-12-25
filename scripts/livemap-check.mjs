// Browser checks for update 126: Find my circle on an event page, Share my location (once / live, chosen people, set
// time), the always-visible sharing bar with Stop, the Trusted circle page, organisers' meeting points, and the admin
// map limits. Run against the mock build: BASE_URL=… CHROMIUM_PATH=… node scripts/livemap-check.mjs
import { readFileSync } from 'node:fs'
import { launch, open, ME, AUTHOR } from './media-harness.mjs'
const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const b = await launch()
const EV = '0000c501-0000-4000-8000-000000000000', MP = '0000c5a1-0000-4000-8000-000000000000', SH = '0000c5b1-0000-4000-8000-000000000000'
const BEN = 'cccccccc-0000-4000-8000-00000000000b', CAT = 'cccccccc-0000-4000-8000-00000000000c'
const soon = new Date(Date.now() + 864e5).toISOString(), now = new Date().toISOString(), ago = m => new Date(Date.now() - m * 60_000).toISOString()
const host = { id: AUTHOR, username: 'thandi', display_name: 'Thandi', avatar_path: null }
const ben = { id: BEN, username: 'ben', display_name: 'Ben', avatar_path: null }, cat = { id: CAT, username: 'cat', display_name: 'Cat', avatar_path: null }
const event = { id: EV, host: AUTHOR, title: 'Summer Festival', description: '', starts_at: soon, ends_at: null, timezone: 'Africa/Johannesburg', visibility: 'public', status: 'active',
  capacity: null, community_id: null, organization_id: null, price_cents: 0, currency: null, ticket_url: null, plan_kind: 'event', format: 'in_person', city: 'Cape Town', venue: 'The Park', lat: -33.92, lng: 18.42, profiles: host, created_at: now }
const point = { id: MP, event_id: EV, name: 'Main stage', kind: 'main_stage', details: 'Left of the sound desk', lat: -33.9201, lng: 18.4202, sort: 0 }
// A fixed, fake device position: nothing real is read, and every request for it is counted.
const GEO = () => {
  window.__geo = { asks: 0, watches: 0, cleared: 0 }
  const pos = () => ({ coords: { latitude: -33.921234, longitude: 18.421234, accuracy: 12 }, timestamp: Date.now() })
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition: ok => { window.__geo.asks++; setTimeout(() => ok(pos()), 20) },
    watchPosition: ok => { window.__geo.watches++; setTimeout(() => ok(pos()), 20); return 7 },
    clearWatch: () => { window.__geo.cleared++ },
  } })
}
const scan = async (page, sel) => { await page.evaluate(axe); return (await page.evaluate(s => axe.run(document.querySelector(s), { resultTypes: ['violations'] }), sel)).violations.filter(x => x.impact === 'serious' || x.impact === 'critical').map(x => `${x.id} ${x.nodes[0].html.slice(0, 80)}`) }

// 1. Not going yet: the card explains, and nothing about anyone is shown; meeting points still help.
{
  const t = await open(b, `/app/plans/${EV}`, { init: GEO, tables: { events: [event], event_meeting_points: [point] }, rpc: { can_manage_event: () => false, event_circle: () => ({ attending: false, circle: 0, people: [], me: null }) } })
  const card = t.page.locator('section[aria-labelledby="lm-h"]'); await card.waitFor({ timeout: 12000 }).catch(() => {})
  await card.getByText('Main stage').waitFor({ timeout: 8000 }).catch(() => {})
  const txt = await card.innerText().catch(() => '')
  check('people who haven’t said they’re going see no one, and are asked to RSVP first', txt.includes('Say you’re going') && await card.locator('.lm-person').count() === 0, txt)
  check('the meeting points the organiser set are listed', txt.includes('Main stage') && txt.includes('Left of the sound desk'))
  check('nothing asks for the device location just by opening the page', await t.page.evaluate(() => window.__geo.asks + window.__geo.watches) === 0)
  check('no page errors (not going)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. Going: circle members who are going too, what they said, and a location only if they shared it (with its age).
let circle = { attending: true, circle: 2, me: { status: null, meeting_point_id: null, note: null, updated_at: now }, people: [
  { ...ben, rsvp: 'going', status: 'arrived', note: 'By the flag', updated_at: ago(3), meeting_point: point, share: { id: SH, mode: 'live', lat: -33.9205, lng: 18.4207, accuracy_m: 20, captured_at: ago(9), expires_at: soon } },
  { ...cat, rsvp: 'going', status: null, note: null, updated_at: null, meeting_point: null, share: null },
] }
{
  const t = await open(b, `/app/plans/${EV}`, { init: GEO, tables: { events: [event], event_meeting_points: [point], event_rsvps: [{ user_id: ME, status: 'going', profiles: { id: ME, username: 'alice' } }] },
    rpc: { can_manage_event: () => false, event_circle: () => circle, presence_set: () => null, my_circle: () => [{ ...ben, state: 'member', since: now }, { ...cat, state: 'member', since: now }, { id: 'x', username: 'x', display_name: 'Xan', avatar_path: null, state: 'sent', since: now }],
      location_share_start: () => SH, location_share_update: () => true, location_share_stop: () => 1 } })
  const card = t.page.locator('section[aria-labelledby="lm-h"]'); await card.locator('.lm-person').first().waitFor({ timeout: 12000 }).catch(() => {})
  const rows = await card.locator('.lm-person').allInnerTexts()
  check('circle members going to this event are listed', rows.length === 2 && rows[0].includes('Ben') && rows[1].includes('Cat'), JSON.stringify(rows))
  check('what they said is shown as what they said, never as being there', rows[0].includes('Says they’re here') && rows[1].includes('Said they’re going') && !/is here|at the event|has a ticket/i.test(rows.join(' ')))
  check('a shared location shows how old it is, and an old live one is marked as possibly out of date', /Last updated 9 min ago · may have moved/.test(rows[0]) && await card.locator('.lm-tag.stale').count() === 1, rows[0])
  check('their meeting point is shown', rows[0].includes('Meet at Main stage'))
  check('someone who shared nothing has no location link', rows[1].includes('Cat') && !rows[1].includes('Open their location'))
  await card.getByRole('button', { name: 'I’m here' }).click(); await t.page.waitForTimeout(300)
  check('“I’m here” is sent to the server as the member’s own statement', t.seen.rpc.some(r => r.fn === 'presence_set' && r.args.p_event === EV && r.args.p_status === 'arrived'))
  await card.getByRole('button', { name: 'Share my location' }).click()
  const sheet = t.page.getByRole('dialog', { name: 'Share my location' }); await sheet.waitFor({ timeout: 8000 })
  await sheet.locator('.lm-pick .lm-pname').first().waitFor({ timeout: 8000 }).catch(() => {})
  const names = await sheet.locator('.lm-pick .lm-pname').allInnerTexts()
  check('only accepted trusted-circle members can be chosen (not pending invites)', JSON.stringify(names.map(n => n.trim())) === JSON.stringify(['Ben', 'Cat']), JSON.stringify(names))
  check('nobody is chosen for you', await sheet.getByRole('button', { name: 'Choose who can see it' }).isDisabled())
  check('still no location read before Share is tapped', await t.page.evaluate(() => window.__geo.asks + window.__geo.watches) === 0)
  await sheet.locator('.lm-pick .lm-pname', { hasText: 'Ben' }).click(); await t.page.getByRole('radio', { name: '4 hours' }).click(); await t.page.waitForTimeout(700)
  const a11y = await scan(t.page, '.sheet'); await sheet.locator('.lm-pick .lm-pname', { hasText: 'Ben' }).click()
  check('no serious accessibility findings in the share sheet', a11y.length === 0, a11y.join(' | '))
  await sheet.locator('.lm-pick label', { hasText: 'Ben' }).click()
  await sheet.getByRole('radio', { name: 'Live while VYBE is open' }).click()
  await sheet.getByRole('radio', { name: '2 hours' }).click()
  await sheet.getByLabel('Meet me at (optional)').selectOption(MP)
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/livemap-share.png` }).catch(() => {})
  await sheet.getByRole('button', { name: 'Share with 1' }).click(); await t.page.waitForTimeout(800)
  const start = t.seen.rpc.find(r => r.fn === 'location_share_start')
  check('sharing sends the chosen person, live, 2 hours, the meeting point and one location reading', start && start.args.p_mode === 'live' && JSON.stringify(start.args.p_recipients) === JSON.stringify([BEN]) && start.args.p_minutes === 120
    && start.args.p_meeting_point === MP && start.args.p_event === EV && start.args.p_lat === -33.921234 && start.args.p_accuracy === 12, JSON.stringify(start))
  const bar = t.page.locator('.lm-bar'); await bar.waitFor({ timeout: 8000 }).catch(() => {})
  check('a bar on screen says the location is being shared, until when, with Stop', /Sharing your live location until/.test(await bar.innerText().catch(() => '')) && await bar.getByRole('button', { name: 'Stop' }).isVisible().catch(() => false))
  await t.page.waitForTimeout(600)
  check('live updates go to the server while the app is open', t.seen.rpc.some(r => r.fn === 'location_share_update' && r.args.p_share === SH))
  check('only share ids and end times are kept on the device, never coordinates', await t.page.evaluate(() => !/-33\.9|18\.4/.test(localStorage.getItem('vybe:live-shares') ?? '')))
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/livemap-bar.png` }).catch(() => {})
  await bar.getByRole('button', { name: 'Stop' }).click(); await t.page.waitForTimeout(500)
  check('Stop ends every share on the server and the bar goes away', t.seen.rpc.some(r => r.fn === 'location_share_stop') && await t.page.locator('.lm-bar').count() === 0)
  check('and the device stops watching the location', await t.page.evaluate(() => window.__geo.cleared) >= 1)
  check('no page errors (going)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. The Trusted circle page: invitations to answer, members, shares with you (fresh and stale), invite a friend.
{
  const shared = [{ id: SH, mode: 'live', lat: -33.9205, lng: 18.4207, accuracy_m: 15, captured_at: ago(0.3), expires_at: soon, note: null, event_id: EV, event_title: 'Summer Festival', meeting_point: { id: MP, name: 'Main stage', kind: 'main_stage', details: null, lat: null, lng: null }, owner: ben }]
  const t = await open(b, '/app/find', { init: GEO, rpc: {
    my_circle: () => [{ ...ben, state: 'member', since: now }, { ...cat, state: 'received', since: now }], location_shares_mine: () => [], location_shared_with_me: () => shared,
    circle_respond: () => 'accepted', circle_invite: () => 'pending', circle_leave: () => null, location_share_hide: () => null,
    friends_list: () => [{ ...ben, close: false, since: now }, { ...cat, close: false, since: now }, { id: 'dddddddd-0000-4000-8000-00000000000d', username: 'dee', display_name: 'Dee', avatar_path: null, close: false, since: now }] } })
  await t.page.getByRole('heading', { name: 'Shared with you' }).waitFor({ timeout: 12000 }).catch(() => {})
  const sw = await t.page.locator('section[aria-labelledby="sw-h"]').innerText().catch(() => '')
  check('a fresh live location is marked live, with accuracy, meeting point and end time', /Live · updated just now/.test(sw) && sw.includes('±15 m') && sw.includes('Meet at Main stage') && sw.includes('Shared until'), sw)
  const href = await t.page.getByRole('link', { name: 'Open on a map' }).getAttribute('href').catch(() => '')
  check('“Open on a map” opens Google Maps at the shared point (no paid API call)', href === 'https://www.google.com/maps/search/?api=1&query=-33.920500,18.420700', href)
  await t.page.getByRole('button', { name: 'Accept' }).click(); await t.page.waitForTimeout(300)
  check('accepting an invitation is the member’s own answer', t.seen.rpc.some(r => r.fn === 'circle_respond' && r.args.p_other === CAT && r.args.p_accept === true))
  await t.page.getByRole('button', { name: 'Invite' }).first().click(); await t.page.waitForTimeout(300)
  check('only friends not already in the circle can be invited', t.seen.rpc.some(r => r.fn === 'circle_invite' && r.args.p_friend === 'dddddddd-0000-4000-8000-00000000000d'))
  await t.page.getByRole('button', { name: /Hide Ben/ }).click(); await t.page.waitForTimeout(300)
  check('a recipient can stop seeing someone’s location', t.seen.rpc.some(r => r.fn === 'location_share_hide' && r.args.p_share === SH))
  const a11y = await scan(t.page, 'main'); check('no serious accessibility findings on the page', a11y.length === 0, a11y.join(' | '))
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/livemap-circle.png`, fullPage: true }).catch(() => {})
  check('no page errors (circle)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3b. An empty trusted circle: the page says what it is for and leads straight to inviting someone.
{
  const t = await open(b, '/app/find', { init: GEO, rpc: { my_circle: () => [], location_shares_mine: () => [], location_shared_with_me: () => [], friends_list: () => [{ ...ben, close: false, since: now }] } })
  await t.page.getByRole('heading', { name: 'Find your people, even in a crowd.' }).waitFor({ timeout: 12000 }).catch(() => {})
  const txt = await t.page.locator('main').innerText().catch(() => '')
  check('the page opens with what the circle is for and how it works', txt.includes('Find your people, even in a crowd.') && txt.includes('Invite') && txt.includes('for up to 8 hours') && txt.includes('Stop any time'), txt.slice(0, 300))
  check('with nobody yet, it leads to inviting a first friend instead of empty location cards', await t.page.getByRole('link', { name: 'Invite your first friend' }).count() === 1 && txt.includes('Start with one friend') && !txt.includes('Shared with you'))
  const a11y = await scan(t.page, 'main'); check('no serious accessibility findings (empty circle)', a11y.length === 0, a11y.join(' | '))
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/livemap-empty.png`, fullPage: true }).catch(() => {})
  check('no page errors (empty circle)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4. Before update 126: the event page has no card and the page says it is coming, without errors.
{
  const missing = { code: 'PGRST202', message: 'Could not find the function', status: 404 }
  const t = await open(b, `/app/plans/${EV}`, { init: GEO, tables: { events: [event] }, rpc: { can_manage_event: () => false }, rpcError: { event_circle: missing } })
  await t.page.locator('.ev-hero').waitFor({ timeout: 12000 }).catch(() => {}); await t.page.waitForTimeout(800)
  check('before the update the event page simply has no Find my circle card', await t.page.locator('section[aria-labelledby="lm-h"]').count() === 0)
  await t.ctx.close()
  const f = await open(b, '/app/find', { rpcError: { my_circle: missing, location_shares_mine: missing, location_shared_with_me: missing } })
  await f.page.getByText('Coming soon').waitFor({ timeout: 10000 }).catch(() => {})
  check('and the circle page says it is coming soon', await f.page.getByText('Coming soon').isVisible().catch(() => false))
  check('no page errors (before the update)', t.errors.length === 0 && f.errors.length === 0, [...t.errors, ...f.errors].join(' | '))
  await f.ctx.close()
}

// 5. Organisers add meeting points in the console (written straight to the table; the server checks they may).
{
  const t = await open(b, `/app/plans/${EV}`, { init: GEO, tables: { events: [{ ...event, host: ME }], event_meeting_points: [point] }, rpc: { can_manage_event: () => true } })
  await t.page.getByRole('tab', { name: 'Settings' }).click().catch(() => {})
  await t.page.locator('#mp-h').waitFor({ timeout: 10000 }).catch(() => {})
  check('the console lists the meeting points', (await t.page.locator('#mp-h').locator('..').innerText().catch(() => '')).includes('Main stage'))
  await t.page.getByLabel('Kind').selectOption('food')
  await t.page.getByLabel('How to find it (optional)').fill('Behind the bar')
  await t.page.getByRole('button', { name: 'Use where I’m standing' }).click(); await t.page.waitForTimeout(200)
  await t.page.getByRole('button', { name: 'Add meeting point' }).click(); await t.page.waitForTimeout(400)
  const w = (t.seen.writes ?? []).find(x => x.table === 'event_meeting_points' && x.method === 'POST')
  check('adding one saves its kind, directions and the organiser’s pin', w && w.body.kind === 'food' && w.body.name === 'Food court' && w.body.details === 'Behind the bar' && w.body.lat === -33.92123 && w.body.event_id === EV, JSON.stringify(w))
  check('no page errors (console)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 6. Admin: today's Google Maps calls against VYBE's own daily limits.
{
  const t = await open(b, '/admin/discover', { rpc: { is_admin: () => true, is_staff: () => true, maps_usage_today: () => ({ caps: { autocomplete: 322, place: 322, route: 322, static: 322 }, used: { route: 17 }, week: {} }), maps_set_caps: a => a.p_caps },
    fn: { maps: () => [{ configured: true, browser_key: null }] } })
  await t.page.getByRole('heading', { name: /Google Maps: today/ }).waitFor({ timeout: 12000 }).catch(() => {})
  const txt = await t.page.locator('section[aria-labelledby="maps-budget-h"]').innerText().catch(() => '')
  check('admins see today’s calls per kind and that alerts alone don’t stop spending', txt.includes('Travel times') && /17/.test(txt) && txt.includes('don’t stop spending'), txt)
  await t.page.getByLabel('Daily limit for Travel times').fill('100')
  await t.page.getByRole('button', { name: 'Save limits' }).click(); await t.page.waitForTimeout(300)
  check('changing a limit is saved on the server', t.seen.rpc.some(r => r.fn === 'maps_set_caps' && r.args.p_caps.route === 100))
  await t.ctx.close()
}

await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll LiveMap checks passed')
process.exit(failed ? 1 : 0)
