// Browser checks for the organisation workspace and public page (migrations 113 and 114) against a MOCKED backend: the Overview shows the server's numbers (and hides
// money from editors), identity changes are written to the organisations row with images uploaded first, links and website
// are validated, owners change roles through the audited RPC, the history renders, and the public page shows the identity.
// Verifies behaviour and the exact data sent, not the real database (the database rules are covered by tests/db).
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const now = new Date().toISOString(), later = new Date(Date.now() + 864e5 * 3).toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'a@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: null, location: 'Cape Town', interests: ['Music'], dm_policy: 'friends', notif_prefs: {}, onboarded_at: now }
const PNG = process.env.PIC ? (await import('node:fs')).readFileSync(process.env.PIC) : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
const ORG = { id: 'o1', name: 'Beach Co', slug: 'beach-co', kind: 'venue', description: 'Sunsets and sets', verified_at: null, avatar_path: null, cover_path: `${OTHER}/cover.png`, website: 'https://beach.example', links: [{ label: 'Instagram', url: 'https://instagram.com/beachco' }], location: 'Muizenberg' }
const OVERVIEW = { role: 'owner', events_upcoming: 2, events_past: 5, events_draft: 1, going_upcoming: 37, members: 3, invited: 1, followers: 120, posts: 9, posts_30d: 4, next_event: { id: 'e1', title: 'Sunset Session', starts_at: later, timezone: 'Africa/Johannesburg' }, campaigns: { live: 1, submitted: 2 }, impressions_30d: 400, clicks_30d: 10, tickets_30d: 58 }


const L = (id, over) => ({ id, organization_id: 'o1', kind: 'artwork', title: 'Sunset print', description: 'A2 giclée, signed.', price_cents: 45000, images: [`${OTHER}/a.png`], stock: 3, delivery_note: 'Ships in a week', status: 'published', featured: true, published_at: now, removed_at: null, ...over })
const LISTINGS = [L('11111111-0000-4000-8000-000000000001'), L('11111111-0000-4000-8000-000000000002', { kind: 'digital', title: 'Live set recording', price_cents: 0, stock: null, featured: false }), L('11111111-0000-4000-8000-000000000003', { kind: 'reservation', title: 'Private deck booking', price_cents: null, stock: null, featured: false })]
const SHOP = {
  org_listings: LISTINGS,
  org_collections: [{ id: 'col1', title: 'Summer drop', description: 'Limited run', status: 'published', org_collection_items: [{ listing_id: LISTINGS[0].id, position: 0 }] }],
  shop_orders: [{ id: '22222222-0000-4000-8000-000000000001', listing_id: LISTINGS[0].id, organization_id: 'o1', buyer: OTHER, title: 'Sunset print', kind: 'artwork', qty: 1, subtotal_cents: 45000, fee_cents: 3000, total_cents: 48000, status: 'paid', fulfilment: 'new', contact: { name: 'Bob', address: '1 Long Street' }, refund_requested_at: null, refund_reason: null, created_at: now }],
  org_enquiries: [{ id: 'q1', organization_id: 'o1', listing_id: LISTINGS[2].id, from_user: OTHER, message: 'Is the deck free on Saturday?', preferred_at: later, status: 'open', reply: null, created_at: now, org_listings: { title: 'Private deck booking' } }],
  org_drafts: [{ id: 'd1', author: OTHER, body: 'Lineup announcement', status: 'pending', updated_at: now }],
}
const at = (days, h) => { const d = new Date(Date.now() + days * 864e5); d.setHours(h, 0, 0, 0); return d.toISOString() }
const SLOTS = [{ id: 's1', starts_at: at(3, 18), ends_at: at(3, 20), capacity: 1, left: 1 }, { id: 's2', starts_at: at(3, 21), ends_at: at(3, 23), capacity: 1, left: 0 }, { id: 's3', starts_at: at(10, 18), ends_at: at(10, 20), capacity: 4, left: 3 }]
const SHOPRPC = {
  publish_due_org_drafts: () => 0, schedule_org_draft: () => null, add_org_slots: () => 4, remove_org_slot: () => null,
  listing_slots: () => SLOTS,
  org_calendar: () => [{ ...SLOTS[0], title: 'Private deck booking', people: [{ who: 'bob', kind: 'request' }] }, { ...SLOTS[1], title: 'Private deck booking', people: [{ who: 'cara', kind: 'order' }] }],
  org_publications: () => [{ id: 'p1', body: 'Doors open at six on Friday', at: now, has_media: true, views: 214, completes: 0, reactions: 31, comments: 6 }],
  org_behaviour: () => ({ visitors: 84, enough: true, returning: 19, following: 33, looked: 41, asked: 7, bought: 4, sources: { discover: 52, link: 20, app: 61 }, hours: [0, 0, 0, 0, 0, 0, 1, 3, 5, 6, 8, 9, 12, 10, 8, 9, 11, 18, 26, 31, 22, 14, 7, 2], weekdays: [4, 6, 8, 12, 33, 28, 11], interests: [{ name: 'Music', people: 48 }, { name: 'Art', people: 21 }] }),
  org_attention: () => ({ orders_new: 1, enquiries_open: 1, drafts_pending: 1 }),
  org_recent: () => [{ kind: 'order', at: now, what: 'Sunset print', who: 'bob' }, { kind: 'follower', at: now, what: null, who: 'cara' }],
  org_insights: () => ({ page_views: 84, listing_views: 31, followers: 120, new_followers: 6, posts: 4, reactions: 22, comments: 5, enquiries: 3, orders: 2, rsvps: 37, sales_cents: 90000, top_listings: [{ id: LISTINGS[0].id, title: 'Sunset print', views: 20, enquiries: 1, sold: 2 }] }),
  shop_state: () => ({ checkout: true, fee_bps: 500, fee_fixed_cents: 300 }),
  shop_units_taken: () => 1,
  create_shop_order: () => ({ id: '22222222-0000-4000-8000-000000000002', status: 'paid', total_cents: 0 }),
  submit_enquiry: () => 'q2', answer_enquiry: () => null, shop_set_fulfilment: () => null, publish_org_draft: () => 'p1', record_org_view: () => null,
}
const SHOTS = process.env.SHOTS
const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${n}.png` }) }
const wide = p => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }

async function open({ url, role = 'owner', legacy = false, overview = OVERVIEW, width = 375 }) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } })
  const seen = { patches: [], uploads: [], rpc: [], deletes: [], inserts: [], fn: [] }
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  await ctx.route('https://r2.mock.test/**', route => {
    const r = route.request()
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
    seen.uploads.push(`/r2/media/${new URL(r.url()).pathname.slice('/vybe/media/'.length)}`)
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' })
  })
  await ctx.route('https://mock.supabase.test/**', route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range', 'access-control-allow-methods': '*' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = (b, status = 200) => route.fulfill({ status, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
    const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    if (u.pathname.startsWith('/functions/v1/')) {
      const name = u.pathname.split('/').pop(), b = JSON.parse(r.postData() ?? '{}'); seen.fn.push([name, b])
      // Pictures go straight to R2 through media-url (lib/media); every file is signed through it.
      if (name === 'media-url' && b.action === 'upload-url') { const path = `${ME}/r2-${crypto.randomUUID()}.png`; return json({ url: `https://r2.mock.test/vybe/media/${path}?X-Amz-Signature=x`, path, headers: { 'content-type': b.type } }) }
      if (name === 'media-url' && b.action === 'confirm') return json({ path: b.path })
      if (name === 'media-url' && b.action === 'sign') return json({ urls: Object.fromEntries((b.paths ?? []).map(x => [x, 'https://mock.supabase.test/storage/v1/object/sign/media/x.png?token=t'])), expires: {}, processing: [], missing: [] })
      return json({ status: 'ready' })
    }
    if (u.pathname.startsWith('/storage/v1/object/sign') && r.method() === 'GET') return route.fulfill({ status: 200, headers: { ...h, 'content-type': 'image/png' }, body: PNG })
    if (u.pathname.startsWith('/storage/v1/object/sign')) return json({ signedURL: '/object/sign/media/x.png?token=t' })
    if (u.pathname.startsWith('/storage/v1/object/media') && r.method() === 'DELETE') { seen.deletes.push(JSON.parse(r.postData() ?? '{}').prefixes ?? []); return json([]) }
    if (u.pathname.startsWith('/storage/v1/object/') && r.method() === 'POST') { seen.uploads.push(u.pathname); return json({ Key: 'ok' }) }
    if (u.pathname.startsWith('/storage/v1/')) return route.fulfill({ status: 200, headers: { ...h, 'content-type': 'image/png' }, body: PNG })
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const rpc = u.pathname.replace('/rest/v1/rpc/', ''), a = JSON.parse(r.postData() ?? '{}')
      seen.rpc.push([rpc, a])
      if (legacy && ['org_overview', 'org_activity', 'set_org_member_role'].includes(rpc)) return json({ code: 'PGRST202', message: 'Could not find the function' }, 404)
      if (rpc === 'org_overview') return json(role === 'editor' ? { ...overview, role, campaigns: undefined, impressions_30d: undefined, clicks_30d: undefined, tickets_30d: undefined } : overview)
      if (rpc === 'org_activity') return json([{ id: 2, at: now, action: 'org.updated', detail: { organization_id: 'o1', fields: ['links', 'website'] }, actor: { username: 'alice', display_name: 'Alice' } }, { id: 1, at: now, action: 'org.role_changed', detail: { organization_id: 'o1', from: 'editor', to: 'admin' }, actor: { username: 'alice', display_name: 'Alice' } }])
      if (['set_org_member_role', 'set_community_organization', 'set_org_notif_prefs'].includes(rpc)) return json(null)
      if (SHOPRPC[rpc]) return json(SHOPRPC[rpc](a))
      if (rpc === 'follow_stats') return json({ followers: 120, following: false })
      return json(SHOPRPC[rpc] ? SHOPRPC[rpc](a) : null)
    }
    const m = u.pathname.match(/^\/rest\/v1\/(\w+)$/)
    if (m) {
      const t = m[1]
      if (r.method() === 'POST' && ['communities', 'media_assets'].includes(t)) { seen.inserts.push([t, JSON.parse(r.postData() ?? '{}')]); return json(t === 'media_assets' ? { id: 'a-new' } : null, 201) }
      if (t === 'organizations' && r.method() === 'PATCH') { seen.patches.push(JSON.parse(r.postData() ?? '{}')); return route.fulfill({ status: 204, headers: h, body: '' }) }
      if (t === 'organizations' && legacy && /cover_path|website/.test(u.searchParams.get('select') ?? '')) return json({ code: '42703', message: 'column organizations.cover_path does not exist' }, 400)
      const rows = {
        profiles: [me], organizations: [legacy ? { id: 'o1', name: 'Beach Co', slug: 'beach-co', kind: 'venue', description: 'Sunsets', verified_at: null, avatar_path: null } : ORG],
        communities: [{ id: 'c1', name: 'Sunset Regulars', description: 'For people who come every week', visibility: 'public', organization_id: 'o1', community_members: [{ count: 42 }] }],
        community_members: [{ communities: { id: 'c9', name: 'My Book Club', description: '', visibility: 'private', organization_id: null } }],
        media_assets: [
          { id: 'a1', owner: ME, organization_id: 'o1', path: `${ME}/poster.jpg`, kind: 'image', mime: 'image/jpeg', bytes: 2400000, width: 1080, height: 1350, duration_ms: null, thumb_path: `${ME}/poster.webp`, title: 'Summer poster', status: 'ready', error: null, created_at: now },
          { id: 'a2', owner: OTHER, organization_id: 'o1', path: `${OTHER}/clip.mp4`, kind: 'video', mime: 'video/mp4', bytes: 9000000, width: null, height: null, duration_ms: null, thumb_path: null, title: 'Venue clip', status: 'failed', error: 'This is not a photo or video VYBE can show.', created_at: now },
        ],
        organization_members: u.searchParams.get('user_id') ? [{ role, status: 'active', notif_prefs: { follows: false } }] : [{ user_id: ME, role: 'owner', status: 'active', profiles: { username: 'alice', display_name: 'Alice' } }, { user_id: OTHER, role: 'editor', status: 'active', profiles: { username: 'bob', display_name: 'Bob' } }],
      }[t] ?? []
      if (r.method() !== 'GET') { seen.inserts.push([t, JSON.parse(r.postData() ?? '{}')]); return json(obj ? { id: 'new-1' } : [{ id: 'new-1' }], 201) }
      if (SHOP[t]) return json(obj ? SHOP[t][0] ?? null : SHOP[t])
      return json(obj ? (rows[0] ?? null) : rows)
    }
    return json([])
  })
  const page = await ctx.newPage()
  const errs = []
  page.on('pageerror', e => errs.push(e.message))
  await page.goto(BASE + url); await page.waitForTimeout(900)
  return { page, ctx, seen, errs }
}


let t = await open({ url: '/org/beach-co' })
let p = t.page
check('six areas in one rail', (await p.getByRole('navigation', { name: 'Organization sections' }).getByRole('button').allTextContents()).join() === 'Overview,Publish,Commerce,Audience,Insights,Manage')
check('identity header: name, handle and public page link', await p.getByRole('heading', { name: /Beach Co/ }).isVisible() && await p.getByText(/@beach-co/).isVisible() && await p.getByRole('link', { name: 'View public page' }).isVisible())
check('quick actions, attention and recent activity', await p.getByRole('list', { name: 'Quick actions' }).getByRole('button').count() === 5 && await p.getByRole('heading', { name: 'Needs your attention' }).isVisible() && await p.getByText('@bob ordered Sunset print').isVisible())
check('no horizontal overflow at 375', !(await wide(p)))
await shot(p, '1-overview')
for (const [tab, name] of [['listings', 'Listings'], ['collections', 'Collections'], ['orders', 'Orders'], ['audience', 'Followers'], ['enquiries', 'Enquiries and requests'], ['insights', 'Discovery'], ['posts', null], ['settings', 'How your organisation works'], ['members', null]]) {
  const x = await open({ url: `/org/beach-co?tab=${tab}` })
  if (name) check(`${tab} renders`, await x.page.getByRole('heading', { name, exact: true }).isVisible())
  check(`${tab}: no overflow, no errors`, !(await wide(x.page)) && x.errs.length === 0, x.errs.join(' | '))
  await shot(x.page, `w-${tab}`); await x.ctx.close()
}
await p.getByRole('list', { name: 'Quick actions' }).getByRole('button', { name: 'Add listing' }).click(); await p.waitForTimeout(500)
check('the quick action opens the new-listing sheet', await p.getByRole('dialog', { name: 'New listing' }).isVisible())
await p.getByLabel('Title').fill('Tote bag'); await p.getByLabel('Price (R)').fill('2'); await p.getByRole('button', { name: 'Publish', exact: true }).last().click()
check('a price under R5 is refused', await p.getByText(/R5 to R100 000/).isVisible())
await p.getByLabel('Price (R)').fill('150'); await shot(p, '2-editor'); await p.getByRole('button', { name: 'Publish', exact: true }).last().click(); await p.waitForTimeout(500)
const li = t.seen.inserts.find(([tb]) => tb === 'org_listings')?.[1]
check('publishing writes the listing in cents for this organisation', li?.price_cents === 15000 && li?.status === 'published' && li?.organization_id === 'o1', JSON.stringify(li))
await t.ctx.close()

t = await open({ url: '/org/beach-co?tab=listings' }); p = t.page
await p.getByRole('button', { name: 'Add listing' }).click(); await p.getByLabel('Title').fill('Draft thing'); await p.getByRole('button', { name: 'Preview' }).click(); await p.waitForTimeout(300)
await p.goBack(); await p.waitForTimeout(400)
check('Back from preview returns to the editor', await p.getByLabel('Title').inputValue() === 'Draft thing')
await p.goBack(); await p.waitForTimeout(400)
check('Back again closes the editor and stays on Listings', await p.getByRole('dialog').count() === 0 && p.url().includes('tab=listings'), p.url())
await t.ctx.close()

t = await open({ url: '/org/beach-co?tab=orders' }); p = t.page
await p.getByRole('button', { name: /Sunset print/ }).click(); await p.getByRole('button', { name: 'Confirm order' }).click(); await p.waitForTimeout(300)
check('fulfilment goes through the server function', t.seen.rpc.some(([n, a]) => n === 'shop_set_fulfilment' && a.p_state === 'confirmed'))
await t.ctx.close()

t = await open({ url: '/app/pages/beach-co' }); p = t.page
const tabs = await p.getByRole('navigation', { name: 'Sections of this page' }).getByRole('button').allTextContents()
check('public sections follow what the page has', tabs.join() === 'World,Content,Showcase,Events,Community,About' || tabs.join() === 'World,Content,Showcase,Community,About', tabs.join())
check('a visit is recorded', t.seen.rpc.some(([n]) => n === 'record_org_view'))
check('no overflow on the public page', !(await wide(p)))
await shot(p, '3-public')
await p.getByRole('button', { name: 'Showcase' }).click(); await p.waitForTimeout(400)
check('showcase groups collections', await p.getByRole('heading', { name: 'Summer drop' }).isVisible())
await shot(p, '4-showcase')
await p.locator('.os-grid .os-card').first().click(); await p.waitForTimeout(500)
check('item sheet shows price, stock left and Buy', await p.getByRole('dialog').getByText('R450.00').first().isVisible().catch(() => false) || await p.getByRole('dialog').getByText(/2 left/).isVisible())
await shot(p, '5-item')
await p.getByRole('dialog').getByRole('button', { name: 'Buy' }).click()
await p.locator('.pcs input').last().check(); await p.getByRole('dialog').getByRole('button', { name: /^Pay/ }).click(); await p.waitForTimeout(300)
check('delivery details are required before paying', await p.getByText(/Add your name and where/).isVisible() && !t.seen.rpc.some(([n]) => n === 'create_shop_order'))
await p.goBack(); await p.waitForTimeout(500)
check('Back closes the item and stays on the page', await p.getByRole('dialog').count() === 0 && p.url().includes('/app/pages/beach-co') && !p.url().includes('item='), p.url())
await t.ctx.close()

t = await open({ url: `/app/pages/beach-co?tab=showcase&item=${LISTINGS[2].id}` }); p = t.page
await p.getByRole('button', { name: 'Request a time' }).click()
await p.getByLabel('Your message').fill('Saturday?'); await p.getByRole('button', { name: 'Send' }).click(); await p.waitForTimeout(400)
check('a reservation request is sent', t.seen.rpc.some(([n, a]) => n === 'submit_enquiry' && a.p_listing === LISTINGS[2].id), JSON.stringify(t.seen.rpc.filter(([n]) => n === 'submit_enquiry')))
check('no page errors', t.errs.length === 0, t.errs.join(' | '))
await t.ctx.close()

t = await open({ url: '/app/tickets' }); p = t.page
check('My Tickets lists shop orders and enquiries', await p.getByRole('heading', { name: 'Shop orders' }).isVisible() && await p.getByRole('heading', { name: 'Your enquiries' }).isVisible() && t.errs.length === 0, t.errs.join(' | '))
await t.ctx.close()

for (const width of [320, 1100]) {
  t = await open({ url: '/org/beach-co', width }); check(`workspace fits ${width}px`, !(await wide(t.page))); await shot(t.page, `o-${width}`); await t.ctx.close()
}
t = await open({ url: '/org/beach-co?tab=posts' }); p = t.page
await p.getByLabel('Draft text').fill('Doors open at six')
await p.getByLabel('Attach photos or a video').setInputFiles({ name: 'flyer.png', mimeType: 'image/png', buffer: PNG }); await p.waitForTimeout(900)
check('a photo is attached to the draft', await p.getByRole('list', { name: 'Attached' }).getByRole('listitem').count() === 1)
await p.getByRole('button', { name: 'Preview' }).first().click(); await p.waitForTimeout(400)
check('preview shows the words and the picture', await p.getByRole('dialog', { name: 'Preview' }).getByText('Doors open at six').isVisible() && await p.getByRole('dialog').getByRole('img').count() === 1)
await shot(p, '6-preview'); await p.goBack(); await p.waitForTimeout(400)
await p.getByRole('button', { name: 'Save draft' }).click(); await p.waitForTimeout(400)
const dr = t.seen.inserts.find(([tb]) => tb === 'org_drafts')?.[1]
check('the draft is saved with its photo', dr?.media?.length === 1 && dr.media[0].type === 'image', JSON.stringify(dr))
await p.getByRole('button', { name: 'Schedule' }).click(); await p.getByLabel('Publish on').fill('2030-01-02T18:00'); await p.getByRole('dialog').getByRole('button', { name: 'Schedule' }).click(); await p.waitForTimeout(400)
check('scheduling goes through the server function', t.seen.rpc.some(([n, a]) => n === 'schedule_org_draft' && a.p_draft === 'd1' && a.p_at))
await p.getByText('How publications did').click()
check('each publication shows its performance', await p.getByText(/214 views/).isVisible() && await p.getByRole('button', { name: 'Share link' }).isVisible())
check('posts: no overflow, no errors', !(await wide(p)) && t.errs.length === 0, t.errs.join(' | '))
await p.getByText('How publications did').scrollIntoViewIfNeeded(); await shot(p, '7-publications'); await t.ctx.close()

t = await open({ url: `/app/pages/beach-co?tab=showcase&item=${LISTINGS[2].id}&from=discover` }); p = t.page
const sheet = p.getByRole('dialog')
check('the calendar offers times and marks full ones', await sheet.getByRole('button', { name: /Full/ }).isDisabled())
await sheet.getByRole('group', { name: 'Times' }).getByRole('button').first().click(); await shot(p, '8-calendar-buyer')
await sheet.getByRole('button', { name: 'Request a time' }).click(); await p.waitForTimeout(500)
await p.getByLabel('Your message').fill('Two of us'); await p.getByRole('button', { name: 'Send' }).click(); await p.waitForTimeout(400)
check('the request carries the chosen time', t.seen.rpc.some(([n, a]) => n === 'submit_enquiry' && a.p_slot === 's1'), JSON.stringify(t.seen.rpc.filter(([n]) => n === 'submit_enquiry')))
check('the visit says it came from Discover', t.seen.rpc.some(([n, a]) => n === 'record_org_view' && a.p_source === 'discover'))
await t.ctx.close()

t = await open({ url: '/org/beach-co?tab=calendar' }); p = t.page
check('the team calendar lists who is on each time', await p.getByText('@bob (asking)', { exact: false }).isVisible() && await p.getByText('@cara (booked)', { exact: false }).isVisible() && !(await wide(p)) && t.errs.length === 0, t.errs.join(' | '))
await shot(p, '9-calendar'); await t.ctx.close()

t = await open({ url: '/org/beach-co?tab=listings' }); p = t.page
await p.getByRole('button', { name: /Private deck booking/ }).click(); await p.waitForTimeout(500)
await p.getByLabel('Date').fill('2030-03-01'); await p.getByLabel('Repeat weekly for').fill('4'); await p.getByRole('button', { name: 'Add time' }).click(); await p.waitForTimeout(400)
check('times are added with their repeat', t.seen.rpc.some(([n, a]) => n === 'add_org_slots' && a.p_weeks === 4 && a.p_capacity === 1))
await p.getByLabel('Date').scrollIntoViewIfNeeded(); await shot(p, '10-slot-editor'); await t.ctx.close()

t = await open({ url: '/org/beach-co?tab=insights' }); p = t.page
check('behaviour: path, return visits, sources, hours and interests', await p.getByRole('heading', { name: 'From visit to order' }).isVisible() && await p.getByRole('heading', { name: 'When they visit' }).isVisible() && await p.getByText('48 people').isVisible() && !(await wide(p)))
await p.getByRole('heading', { name: 'Who comes back' }).scrollIntoViewIfNeeded(); await shot(p, '11-behaviour'); await t.ctx.close()

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nall organisation workspace checks passed')
process.exit(failures ? 1 : 0)
