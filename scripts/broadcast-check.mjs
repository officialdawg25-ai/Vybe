// Browser checks for update 127: an event's broadcast card, the broadcast screen (waiting, no ticket, playing, another
// device), the organiser's control room (stream details hidden until asked, stats, ending), the console Broadcast tab
// (terms before set-up), ticket access modes on the event page and in the ticket form, and Admin → Finance → Broadcasts.
// Run against the mock build: BASE_URL=… CHROMIUM_PATH=… node scripts/broadcast-check.mjs
import { readFileSync } from 'node:fs'
import { launch, open, AUTHOR } from './media-harness.mjs'
const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const b = await launch()
const EV = '0000b501-0000-4000-8000-000000000000', BID = '0000b5b1-0000-4000-8000-000000000000'
const soon = new Date(Date.now() + 3600e3).toISOString(), now = new Date().toISOString()
const host = { id: AUTHOR, username: 'thandi', display_name: 'Thandi', avatar_path: null }
const event = { id: EV, host: AUTHOR, title: 'Summer Festival', description: '', starts_at: soon, ends_at: null, timezone: 'Africa/Johannesburg', visibility: 'public', status: 'active',
  capacity: null, community_id: null, organization_id: null, price_cents: 0, currency: null, ticket_url: null, plan_kind: 'event', format: 'hybrid', city: 'Cape Town', venue: 'The Park', lat: null, lng: null, profiles: host, created_at: now, sales_review: 'approved' }
const bc = (o = {}) => ({ id: BID, title: 'Main stage', access: 'tickets', status: 'ready', scheduled_start: soon, scheduled_end: null, went_live_at: null, ended_at: null, record: true, replay_days: 7, replay: false, replay_until: null, entitlement: 'paid', ...o })
const types = [
  { id: 't1', event_id: EV, name: 'General', description: '', kind: 'single', group_size: 1, price_cents: 20000, quantity_total: 100, max_per_order: 6, sales_start: null, sales_end: null, status: 'active', sort: 1, access_mode: 'hybrid' },
  { id: 't2', event_id: EV, name: 'Online', description: '', kind: 'single', group_size: 1, price_cents: 8000, quantity_total: 500, max_per_order: 6, sales_start: null, sales_end: null, status: 'active', sort: 2, access_mode: 'stream' },
  { id: 't3', event_id: EV, name: 'Door only', description: '', kind: 'single', group_size: 1, price_cents: 15000, quantity_total: 50, max_per_order: 6, sales_start: null, sales_end: null, status: 'active', sort: 3, access_mode: 'venue' },
]
const scan = async (page, sel) => { await page.evaluate(axe); return (await page.evaluate(s => axe.run(document.querySelector(s), { resultTypes: ['violations'] }), sel)).violations.filter(x => x.impact === 'serious' || x.impact === 'critical').map(x => `${x.id} ${x.nodes[0].html.slice(0, 80)}`) }
const tables = (o = {}) => ({ events: [event], event_broadcasts: [{ id: BID, event_id: EV }], ticket_types: types, ...o })

// 1. Event page: the broadcast card and what each ticket includes.
{
  const t = await open(b, `/app/plans/${EV}`, { tables: tables(), rpc: { can_manage_event: () => false, event_broadcasts_for: () => [bc({ entitlement: null })], ticket_units_taken: () => 0 } })
  const card = t.page.locator('section[aria-labelledby="bc-event-h"]'); await card.waitFor({ timeout: 12000 }).catch(() => {})
  const txt = await card.innerText().catch(() => '')
  check('the event page shows its broadcast', txt.includes('Main stage'), txt)
  check('without a ticket that includes it, it says so and points to tickets', txt.includes('Get a ticket to watch'))
  await t.page.locator('.tix-item').first().waitFor({ timeout: 8000 }).catch(() => {})
  const tix = await t.page.locator('.tk-access').evaluateAll(n => n.map(x => x.className.replace('tk-access', '').trim()))
  check('each ticket says what it includes', JSON.stringify(tix) === JSON.stringify(['hybrid', 'stream', 'venue']), JSON.stringify(tix))
  const hy = (await t.page.locator('.tk-access.hybrid').innerText().catch(() => '')).toLowerCase()
  check('a hybrid ticket is printed as both, with its own Hybrid tag', /venue[\s\S]*online[\s\S]*hybrid/.test(hy) && await t.page.locator('.tk.tk-hybrid').count() === 1, hy)
  check('…and screen readers hear what it means', await t.page.getByRole('note', { name: 'Hybrid ticket: get in at the venue, or watch online' }).count() === 1)
  check('no page errors (event page)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 1b. The ticket form: the live preview stays on top, Includes is three clear choices, and Hybrid is printed on the ticket.
{
  const t = await open(b, `/app/plans/${EV}`, { tables: tables(), viewport: { width: 390, height: 844 }, rpc: { can_manage_event: () => true, event_broadcasts_for: () => [bc({ entitlement: 'manager' })], ticket_units_taken: () => 0 } })
  await t.page.getByRole('tab', { name: 'Tickets' }).click({ timeout: 12000 }).catch(() => {})
  await t.page.getByRole('button', { name: 'Add ticket type' }).click({ timeout: 12000 }).catch(() => {})
  const dlg = t.page.getByRole('dialog'); await dlg.waitFor({ timeout: 8000 }).catch(() => {})
  await dlg.getByLabel('Name').fill('Weekend pass').catch(() => {})
  const choices = await dlg.getByRole('radiogroup', { name: 'What this ticket includes' }).getByRole('radio').allInnerTexts().catch(() => [])
  check('Includes offers Venue + online (marked Hybrid), Venue only and Watch online only', choices.length === 3 && /Venue \+ online[\s\S]*Hybrid/i.test(choices[0]) && /Venue only/.test(choices[1]) && /Watch online only/.test(choices[2]), JSON.stringify(choices))
  check('the preview prints a hybrid ticket as both', await dlg.locator('.tkd-preview .tk-access.hybrid').count() === 1)
  const tiers = await dlg.getByRole('radiogroup', { name: 'Ticket tier' }).getByRole('radio').evaluateAll(n => n.map(x => x.getAttribute('aria-label')))
  check('organisers pick from Early bird, General, VIP, VVIP, Backstage and Student', JSON.stringify(tiers) === JSON.stringify(['Early bird', 'General', 'VIP', 'VVIP', 'Backstage', 'Student']), JSON.stringify(tiers))
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/ticket-form-top.png` }).catch(() => {})
  await dlg.getByRole('radio', { name: /Watch online only/ }).click().catch(() => {})
  check('choosing online only reprints the preview as an online pass', await dlg.locator('.tkd-preview .tk-access.stream').count() === 1 && /online pass/i.test(await dlg.locator('.tkd-preview .tk-foot').innerText().catch(() => '')))
  await dlg.getByRole('radio', { name: /Venue \+ online/ }).click().catch(() => {})
  await dlg.getByRole('radio', { name: 'VVIP' }).click().catch(() => {})
  await dlg.getByLabel('Price (R)').fill('950').catch(() => {})
  await dlg.locator('.tkd-sec').nth(2).scrollIntoViewIfNeeded().catch(() => {})
  const pinned = await dlg.locator('.tkd-preview').evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < 200 }).catch(() => false)
  check('the preview stays in view while the form scrolls', pinned)
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/ticket-form-scrolled.png` }).catch(() => {})
  const a11y = await scan(t.page, '[role="dialog"]'); check('no serious accessibility findings (ticket form)', a11y.length === 0, a11y.join(' | '))
  await dlg.getByRole('button', { name: 'Add', exact: true }).last().click().catch(() => {})
  await t.page.waitForTimeout(500)
  const ins = (t.seen.tableWrites ?? []).find(x => x.path === '/rest/v1/ticket_types' && x.method === 'POST')
  check('saving sends the access mode and tier', ins?.body?.access_mode === 'hybrid' && ins?.body?.tier === 'vvip', JSON.stringify(ins?.body))
  check('no page errors (ticket form)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. Broadcast screen, not started yet: waiting room, polling the state.
{
  const t = await open(b, `/app/broadcast/${BID}`, { tables: tables(), rpc: { event_broadcasts_for: () => [bc()] }, fn: { broadcast: q => q.op === 'play' ? [{ error: 'The broadcast hasn’t started yet' }, 409] : q.op === 'state' ? [{ status: 'ready' }] : [{}] } })
  await t.page.getByText('The broadcast hasn’t started yet').waitFor({ timeout: 12000 }).catch(() => {})
  const txt = await t.page.locator('.bc-page').innerText().catch(() => '')
  check('before the encoder connects, viewers see a waiting room that starts by itself', txt.includes('starts playing as soon as it does'), txt)
  check('the waiting room asks for the state through the function', (t.seen.fn ?? []).some(f => f.name === 'broadcast' && f.body.op === 'state'))
  const a11y = await scan(t.page, '.bc-page')
  check('no serious accessibility findings (waiting room)', a11y.length === 0, a11y.join(' | '))
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/broadcast-waiting.png` }).catch(() => {})
  check('no page errors (waiting room)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. No ticket that includes it (e.g. venue only): told which tickets include it, and play is never asked.
{
  const t = await open(b, `/app/broadcast/${BID}`, { tables: tables(), rpc: { event_broadcasts_for: () => [bc({ status: 'live', entitlement: null })] }, fn: { broadcast: () => [{}] } })
  await t.page.getByText('You need a ticket that includes the broadcast').waitFor({ timeout: 12000 }).catch(() => {})
  check('a member without the right ticket is told which tickets include it', await t.page.getByText('Venue + online and Watch online only tickets include it').count() === 1)
  check('no playback link is asked for without an entitlement', !(t.seen.fn ?? []).some(f => f.body?.op === 'play'))
  await t.ctx.close()
}

// 4. Live: the player mounts with the signed URL; a stream that can't load says it is retrying, with no page errors.
{
  const HLS = 'https://customer-x.cloudflarestream.com/tok/manifest/video.m3u8'
  const t = await open(b, `/app/broadcast/${BID}`, { tables: tables(), rpc: { event_broadcasts_for: () => [bc({ status: 'live' })], broadcast_heartbeat: () => 'replaced', broadcast_stop: () => null },
    fn: { broadcast: q => q.op === 'play' ? [{ session: 's1', entitlement: 'paid', status: 'live', title: 'Main stage', replay_until: null, expires_at: new Date(Date.now() + 2700e3).toISOString(), sources: [{ kind: 'live', hls: HLS, poster: '' }] }] : [{ status: 'live' }] },
    routes: ctx => ctx.route('https://customer-x.cloudflarestream.com/**', r => r.fulfill({ status: 404, body: '' })) })
  await t.page.locator('.bc-video video').waitFor({ timeout: 12000 }).catch(() => {})
  const play = (t.seen.fn ?? []).find(f => f.body?.op === 'play')
  check('playing asks the function with this device’s id', play && /^[A-Za-z0-9_-]{8,64}$/.test(play.body.device), JSON.stringify(play?.body))
  check('the player mounts and the LIVE badge shows', await t.page.locator('.bc-video video').count() === 1 && await t.page.locator('.bc-pill.on').count() === 1)
  await t.page.getByText(/Trying again|can’t play/).waitFor({ timeout: 15000 }).catch(() => {})
  check('a stream that can’t load says so instead of failing silently', await t.page.getByText(/Trying again|can’t play/).count() > 0)
  check('no page errors (playing)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 5. Control room: stream details hidden until asked, the key masked until shown, stats, End broadcast.
{
  const t = await open(b, `/app/broadcast/${BID}/control`, { tables: tables(), rpc: { can_manage_event: () => true, event_broadcasts_for: () => [bc({ entitlement: 'manager' })],
      broadcast_dashboard: () => ({ watching: 12, peak: 30, viewer_minutes: 1234, replay_views: 0, has_input: true, state_checked_at: now, tickets: { hybrid: 40, stream: 25, venue: 10 }, free_viewer_cap: 100, delivery_fee_cents: 500, recordings: 0 }) },
    fn: { broadcast: q => q.op === 'status' ? [{ configured: true }] : q.op === 'ingest' ? [{ ingest: { rtmps: { url: 'rtmps://live.cloudflare.com:443/live/', key: 'SECRETKEY123456' }, srt: { url: 'srt://live.cloudflare.com:778', stream_id: 'SID', passphrase: 'PASS' } } }] : q.op === 'outputs' ? [{ outputs: [] }] : [{ status: 'ready' }] } })
  await t.page.getByText('Right now').waitFor({ timeout: 12000 }).catch(() => {})
  const txt = await t.page.locator('.bc-page').innerText().catch(() => '')
  check('the control room shows who’s watching now, the peak and minutes watched', txt.includes('12') && txt.includes('30') && txt.includes('1,234'), txt.slice(0, 300))
  check('ticket counts by what they include', txt.includes('65 (40 venue + broadcast, 25 online only)'))
  check('the delivery charge is stated', /R\s?5[.,]00 broadcast delivery charge/.test(txt))
  check('no stream details are fetched until asked', !(t.seen.fn ?? []).some(f => f.body?.op === 'ingest'))
  await t.page.getByRole('button', { name: 'Show stream details' }).click()
  await t.page.getByText('RTMPS (most software)').waitFor({ timeout: 8000 }).catch(() => {})
  const shown = await t.page.locator('.bc-creds').first().innerText().catch(() => '')
  check('the server is shown, the key is masked until revealed', shown.includes('rtmps://live.cloudflare.com:443/live/') && !shown.includes('SECRETKEY123456'), shown)
  await t.page.getByRole('button', { name: 'Show Stream key' }).click()
  check('the key shows when asked', (await t.page.locator('.bc-creds').first().innerText()).includes('SECRETKEY123456'))
  await t.page.getByText('How to set up OBS, vMix, a phone and others').click()
  const guide = await t.page.locator('.bc-guide').innerText().catch(() => '')
  check('encoder guides are there (OBS, vMix, Larix, ATEM)', ['OBS Studio', 'vMix', 'Larix', 'ATEM'].every(x => guide.includes(x)), guide)
  const a11y = await scan(t.page, '.bc-page')
  check('no serious accessibility findings (control room)', a11y.length === 0, a11y.join(' | '))
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/broadcast-control.png`, fullPage: true }).catch(() => {})
  t.page.once('dialog', d => d.accept())
  await t.page.getByRole('button', { name: 'End broadcast' }).click(); await t.page.waitForTimeout(600)
  check('End broadcast asks first and then calls the function', (t.seen.fn ?? []).some(f => f.body?.op === 'end'))
  check('no page errors (control room)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 6. Someone who isn't an organiser can't use the control room.
{
  const t = await open(b, `/app/broadcast/${BID}/control`, { tables: tables(), rpc: { can_manage_event: () => false, event_broadcasts_for: () => [bc()] }, fn: { broadcast: () => [{ configured: true }] } })
  await t.page.getByText('Organisers only').waitFor({ timeout: 12000 }).catch(() => {})
  check('the control room is for organisers only', await t.page.getByText('Organisers only').count() === 1)
  check('…and asks for no stream details', !(t.seen.fn ?? []).some(f => f.body?.op === 'ingest' || f.body?.op === 'setup'))
  await t.ctx.close()
}

// 7. Admin → Finance → Broadcasts: usage and pricing.
{
  const t = await open(b, `/admin/finance`, { rpc: { is_admin: () => true, is_staff: () => true, admin_finance_summary: () => ({}),
    broadcast_usage_admin: () => ({ months: [{ month: '2026-12', viewer_minutes: 5400, viewers: 60, broadcasts: 2 }], delivery_charges: [{ month: '2026-12', cents: 12500, tickets: 25 }], live_now: 1, settings: { delivery_fee_cents: 500, free_viewer_cap: 100, max_replay_days: 30, max_per_event: 4 } }),
    broadcast_settings_set: q => q.p } })
  await t.page.getByRole('tab', { name: 'Broadcasts' }).click({ timeout: 12000 }).catch(() => {})
  await t.page.getByText('Broadcast pricing').waitFor({ timeout: 8000 }).catch(() => {})
  const txt = await t.page.locator('main').innerText().catch(() => '')
  check('admins see minutes watched and delivery charges by month', /5[ ,\u00a0]?400/.test(txt) && /R\s?125[.,]00 \(25 tickets\)/.test(txt), txt.slice(0, 400))
  await t.page.getByLabel('Delivery charge per paid online-only ticket (R)').fill('6.00')
  await t.page.getByRole('button', { name: 'Save' }).click(); await t.page.waitForTimeout(500)
  const set = t.seen.rpc.find(r => r.fn === 'broadcast_settings_set')
  check('the delivery charge is saved in cents', set?.args?.p?.delivery_fee_cents === 600, JSON.stringify(set?.args))
  check('no page errors (admin)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll broadcast checks passed')
process.exit(failed ? 1 : 0)
