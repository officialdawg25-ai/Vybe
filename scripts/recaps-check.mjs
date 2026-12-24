// Checks VYBE RECAPS against a MOCKED backend (scripts/media-harness.mjs): Recaps takes the navigation slot Stage left
// (clapperboard; Watch gets a play icon), the hub, creating a recap, joining with consent, the lifecycle shown from the
// server's state, contributing, the Studio, the player, plans shown as data, admin tools, and no sideways scroll on a phone.
import { chromium } from 'playwright'
import { open, ME, AUTHOR } from './media-harness.mjs'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: false }) : null)
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const now = Date.now(), iso = t => new Date(t).toISOString()
const person = (id, name) => ({ id, username: name.toLowerCase(), display_name: name, avatar_path: null })
const P = [person(ME, 'Alice'), person(AUTHOR, 'Sam'), person('cccccccc-0000-4000-8000-000000000003', 'Jordan')]
const X = 'eeeeeeee-0000-4000-8000-00000000000e', R = 'dddddddd-0000-4000-8000-00000000000d'
const card = (o = {}) => ({ id: X, short_code: 'k3y5c0de12', source: 'event', event_id: 'ev', community_id: null, title: 'Rooftop session', description: '',
  starts_at: iso(now - 5 * 3600e3), ends_at: iso(now - 3600e3), visibility: 'participants', state: 'collecting', state_changed_at: iso(now), hidden: false,
  owner: P[0], my_role: 'creator', my_status: 'active', recap: { id: R, title: 'Rooftop session', mode: 'async', cover_path: null, published_version: null, published_at: null },
  contributors: 100, preview: P, ...o })
const exp = (o = {}) => ({ ...card(o), eligible_via: null, signals: { registered: false, ticket_holder: true, checked_in: true, community_member: false }, consented: true, can_manage: true,
  chapters: [{ id: 'c1', position: 0, title: 'Arrivals', prompt: 'Film the moment you walk in', opens_at: null, closes_at: null }], story_note: '',
  counts: { accepted: 2, submitted: 1, mine: 1 }, requests: 0, limits: { plan: 'Participant', limits: { assets_per_recap: 300, members_per_experience: 50 }, members: 100, assets: 3 }, ...o })
const asset = (id, path, kind, o = {}) => ({ id, media_path: path, kind, captured_at: iso(now - 2 * 3600e3), chapter_id: null, caption: '', status: 'accepted', position: null, mine: false, contributor: P[1], score: 0, my_vote: null, ...o })
const ASSETS = [asset('a1', `${AUTHOR}/portrait.jpg`, 'image', { chapter_id: 'c1' }), asset('a2', `${AUTHOR}/clip.webm`, 'video'), asset('a3', `${AUTHOR}/square.jpg`, 'image', { mine: true, contributor: P[0], status: 'submitted' })]
const VERSION = { recap_id: R, version: 1, created_at: iso(now), chapters: [{ id: 'c1', title: 'Arrivals', position: 0 }], cover_path: `${AUTHOR}/landscape.jpg`, versions: [1],
  items: [{ asset_id: 'a1', media_path: `${AUTHOR}/portrait.jpg`, kind: 'image', chapter_id: 'c1', caption: 'Golden hour', captured_at: iso(now), contributor: P[1] },
          { asset_id: 'a4', media_path: `${AUTHOR}/landscape.jpg`, kind: 'image', chapter_id: null, caption: '', captured_at: iso(now), contributor: P[2] }] }
const TIERS = [['studio_participant', 'Participant', 0, true], ['studio_starter', 'Starter', 4900, false], ['studio_plus', 'Plus', 9900, false], ['studio_pro', 'Pro', 19900, false], ['studio_organiser', 'Organiser', null, false]]
  .map(([id, name, price_cents, active]) => ({ id, name, description: '', price_cents, active, limits: { active_experiences: 2, assets_per_recap: 300, members_per_experience: 50 } }))
const base = (e = exp()) => ({
  recaps_home: () => ({ mine: [card()], suggested: [card({ id: 'x2', short_code: 'j0in000000', title: 'Jazz night', my_role: null, my_status: null, contributors: 4, preview: P })], public: [] }),
  experience_get: () => e, recap_timeline: a => (a?.p_status ? ASSETS.filter(x => x.status === a.p_status) : ASSETS),
  experience_contributors: a => (a?.p_status === 'requested' ? [] : P.map(p => ({ user: p, role: p.id === ME ? 'creator' : 'contributor', via: 'checkin', status: 'active', sort_name: p.display_name.toLowerCase(), assets: 1 }))),
  recap_version_get: () => VERSION, my_studio: () => ({ plan: { id: 'studio_participant', name: 'Participant', limits: { active_experiences: 2 } }, until: null, active_experiences: 1, tiers: TIERS }),
  experience_create: () => X, experience_join: () => 'active', experience_set_state: () => null, recap_publish: () => 1, recap_curate: () => null, recap_remove_my_asset: () => null,
  recap_suggestions_list: () => [], recap_auto_arrange: () => 2,
})

// 1. Navigation: Recaps in Stage's old slot, Watch kept, no Stage item
{
  const { page, ctx, errors } = await open(browser, '/app/recaps?tab=mine', { rpc: base() })
  await page.waitForSelector('.rcp-card')
  const nav = await page.locator('#bottomnav a').evaluateAll(as => as.map(a => [a.getAttribute('href'), a.getAttribute('aria-label') ?? a.textContent.trim()]))
  const hrefs = nav.map(n => n[0])
  await page.locator('.dock-v').click()
  const fanned = await page.locator('.dock-fan a').evaluateAll(as => as.map(a => a.getAttribute('href')))
  check('the V has Recaps right after Watch', fanned.indexOf('/app/recaps') === fanned.indexOf('/app/reels') + 1, fanned.join(' '))
  check('no separate Stage item', !hrefs.some(h => h.includes('/stage')))
  check('Recaps uses the clapperboard, Watch a different icon', await page.locator('.dock-fan a[href="/app/recaps"] svg.lucide-clapperboard').count() === 1 && await page.locator('.dock-fan a[href="/app/reels"] svg.lucide-clapperboard').count() === 0)
  await page.keyboard.press('Escape')
  check('hub card shows "Alice · Sam · Jordan · +97"', (await page.locator('.rcp-card .rcp-people').first().innerText()).includes('Alice · Sam · Jordan · +97'))
  check('hub card shows the real state', (await page.locator('.rcp-card .rcp-state').first().innerText()) === 'Collecting')
  check('hub has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'rcp-hub')
  await page.getByRole('tab', { name: 'Join' }).click()
  await page.waitForSelector('text=Jazz night')
  check('Join lists experiences you can join', true)
  await page.getByRole('tab', { name: 'Studio plans' }).click()
  await page.waitForSelector('.rcp-pl')
  const tiers = (await page.locator('.rcp-pl').allInnerTexts()).map(t => t.replace(/\s+/g, ' '))
  check('plans come from data: Starter R49, Plus R99, Pro R199, Organiser on request', tiers.some(t => t.includes('R49 / 30 days')) && tiers.some(t => t.includes('R99')) && tiers.some(t => t.includes('R199')) && tiers.some(t => t.includes('Priced with you')))
  check('paid tiers say they are not on sale (no fake checkout)', tiers.filter(t => t.includes('Not on sale yet')).length === 4 && await page.getByRole('button', { name: /buy|subscribe|pay/i }).count() === 0)
  check('free tier promises memories are never held hostage', (await page.locator('.rcp-plan-now').innerText()).includes('always free'))
  await shot(page, 'rcp-plans')
  check('no page errors on the hub', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 2. Create a recap
{
  const { page, ctx, seen, errors } = await open(browser, '/app/recaps', { rpc: base() })
  await page.getByRole('button', { name: 'Create a recap' }).click()
  await page.getByRole('button', { name: /Something I’m doing/ }).click()
  await page.fill('#rcw-n', 'Road trip')
  await page.selectOption('#rcw-m', 'contention')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Create recap' }).click()
  await page.waitForURL(/\/app\/recaps\/k3y5c0de12/)
  const c = seen.rpc.find(r => r.fn === 'experience_create')
  check('creating calls experience_create with the choices', c?.args?.p_source === 'manual' && c?.args?.p_title === 'Road trip' && c?.args?.p_mode === 'contention' && c?.args?.p_visibility === 'participants')
  check('then opens the recap by its short code', page.url().endsWith('/app/recaps/k3y5c0de12'))
  check('no page errors creating', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 3. Joining: an attendee sees why they can join and must consent first
{
  const e = exp({ my_role: null, my_status: null, can_manage: false, consented: null, eligible_via: 'checkin', limits: null })
  const { page, ctx, seen, errors } = await open(browser, '/app/recaps/k3y5c0de12', { rpc: base(e) })
  await page.waitForSelector('.rcp-join')
  check('join panel says you checked in (derived from the event)', (await page.locator('.rcp-join').innerText()).includes('You checked in at this event'))
  const btn = page.locator('.rcp-join').getByRole('button', { name: 'Join' })
  check('Join waits for consent', await btn.isDisabled())
  await page.locator('.rcp-consent input').check()
  await btn.click()
  await page.waitForTimeout(400)
  const j = seen.rpc.find(r => r.fn === 'experience_join')
  check('joining sends consent', j?.args?.p_consent === true && j?.args?.p_experience === X)
  check('lifecycle stepper marks Collecting as now', (await page.locator('.rcp-life li[aria-current="step"]').innerText()) === 'Collecting')
  check('no Studio tab for a non-manager', await page.getByRole('tab', { name: 'Studio' }).count() === 0)
  check('page has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'rcp-join')
  check('no page errors joining', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 4. Member: Add (Story Director prompt), Timeline (remove mine), people directory
{
  const { page, ctx, seen, errors } = await open(browser, '/app/recaps/k3y5c0de12?tab=add', { rpc: base(exp({ my_role: 'contributor', can_manage: false, limits: null })) })
  await page.waitForSelector('.rcp-drop')
  await page.getByRole('button', { name: 'Arrivals' }).click()
  check('Story Director shows the chapter prompt', (await page.locator('.rcp-prompt').innerText()).includes('Film the moment you walk in'))
  await page.getByRole('tab', { name: 'Timeline' }).click()
  await page.waitForSelector('.rcp-tile')
  check('timeline shows every perspective', (await page.locator('.rcp-tile').count()) === 3)
  check('own waiting contribution is labelled', (await page.locator('.rcp-tile-status').first().innerText()) === 'Waiting')
  await page.locator('.rcp-tile').nth(2).click()
  await page.waitForSelector('.sheet')
  page.once('dialog', d => d.accept())
  await page.getByRole('button', { name: 'Remove mine' }).click()
  await page.waitForTimeout(400)
  check('Remove mine calls recap_remove_my_asset', seen.rpc.some(r => r.fn === 'recap_remove_my_asset' && r.args?.p_asset === 'a3'))
  check('removed tile leaves the timeline', (await page.locator('.rcp-tile').count()) === 2)
  await page.locator('.rcp-people-btn').click()
  await page.waitForSelector('.rcp-people-list li')
  check('people directory pages from the database', seen.rpc.some(r => r.fn === 'experience_contributors' && r.args?.p_limit === 50) && (await page.locator('.rcp-people-list li').count()) === 3)
  check('directory shows how each joined', (await page.locator('.rcp-people-list').innerText()).includes('Checked in'))
  await shot(page, 'rcp-timeline')
  check('no page errors as a member', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 5. Studio: production steps follow the server state
{
  const { page, ctx, seen, errors } = await open(browser, '/app/recaps/k3y5c0de12?tab=studio', { rpc: base() })
  await page.waitForSelector('.rcp-studio')
  check('Studio shows plan limits as data', (await page.locator('.rcp-studio').innerText()).includes('3 of 300'))
  check('AI assist is honest about not being set up', (await page.locator('.rcp-studio').innerText()).includes('not set up on VYBE yet'))
  await page.getByRole('button', { name: 'Start production' }).click()
  await page.waitForTimeout(400)
  check('Start production asks the server to move the state', seen.rpc.some(r => r.fn === 'experience_set_state' && r.args?.p_state === 'production'))
  check('no Publish button before production', await page.getByRole('button', { name: 'Publish recap' }).count() === 0)
  check('studio has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'rcp-studio')
  await ctx.close()
  const p2 = await open(browser, '/app/recaps/k3y5c0de12?tab=studio', { rpc: base(exp({ state: 'production' })) })
  await p2.page.waitForSelector('.rcp-studio')
  await p2.page.getByRole('button', { name: 'Arrange by time' }).click()
  await p2.page.waitForTimeout(300)
  await p2.page.getByRole('button', { name: 'Publish recap' }).click()
  await p2.page.waitForTimeout(400)
  check('in production: arrange and publish call the database', p2.seen.rpc.some(r => r.fn === 'recap_auto_arrange') && p2.seen.rpc.some(r => r.fn === 'recap_publish' && r.args?.p_recap === R))
  check('no page errors in the Studio', errors.length === 0 && p2.errors.length === 0, [...errors, ...p2.errors].join(' | '))
  await p2.ctx.close()
}

// 6. Published: Story and the player
{
  const e = exp({ state: 'published', recap: { id: R, title: 'Rooftop session', mode: 'async', cover_path: `${AUTHOR}/landscape.jpg`, published_version: 1, published_at: iso(now) } })
  const { page, ctx, errors } = await open(browser, '/app/recaps/k3y5c0de12', { rpc: base(e) })
  await page.waitForSelector('.rcp-story-cover')
  check('Story shows moments and perspectives', (await page.locator('.rcp-story-meta').innerText()).includes('2 moments · 2 perspectives'))
  await page.locator('.rcp-story-cover').click()
  await page.waitForSelector('.rcp-player .rcp-frame img')
  check('player shows one bar per item', (await page.locator('.rcp-bars span').count()) === 2)
  check('player opens the first chapter with its title', (await page.locator('.rcp-chapter-card').innerText()) === 'Arrivals')
  check('player credits the contributor', (await page.locator('.rcp-caption').innerText()).includes('Sam'))
  check('navigation bar is hidden while playing', !(await page.locator('#bottomnav').isVisible()))
  await shot(page, 'rcp-player')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.waitForTimeout(300)
  check('Next moves to the next perspective', (await page.locator('.rcp-caption').innerText()).includes('Jordan'))
  await page.getByRole('button', { name: 'Close' }).click()
  await page.waitForURL(/\/app\/recaps\/k3y5c0de12$/)
  check('no page errors in the player', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 7. Admin tools and the event-page link
{
  const overview = { experiences_by_state: { collecting: 2, published: 1 }, experiences_by_source: { event: 2, manual: 1 }, hidden: 0, members_active: 104, assets_by_status: { accepted: 12 },
    versions: 1, jobs_by_status: { 'publish:done': 1 }, job_cost_cents_reported: null, entitlements_current: {}, failed_jobs: [],
    recent: [{ id: X, short_code: 'k3y5c0de12', title: 'Rooftop session', state: 'collecting', source: 'event', visibility: 'participants', hidden: false, created_at: iso(now), owner: P[0], members: 100, assets: 3, reports: 1 }] }
  const { page, ctx, seen, errors } = await open(browser, '/admin/recaps', { rpc: { ...base(), is_admin: () => true, is_staff: () => true, recaps_admin_overview: () => overview, experience_moderate: () => null } })
  await page.waitForSelector('.rcp-admin-stats')
  check('admin sees real totals and no invented costs', (await page.locator('body').innerText()).includes('none (no paid processing is connected)'))
  await page.getByRole('button', { name: 'Hide' }).click()
  await page.waitForTimeout(400)
  check('admin can hide an experience', seen.rpc.some(r => r.fn === 'experience_moderate' && r.args?.p_hide === true))
  check('tiers are editable data', (await page.locator('input[id^="tl-"]').count()) === 5)
  await shot(page, 'rcp-admin')
  check('no page errors in admin', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 7. Live / Stage as a source, and your own clip to Reels (migration 60)
{
  const STREAM = '5e5e5e5e-0000-4000-8000-000000000001'
  const { page, ctx, seen, errors } = await open(browser, `/app/recaps?new=1&stream=${STREAM}`, { rpc: { ...base(), my_streams_for_recap: () => [{ id: STREAM, title: 'Late night set', status: 'ended', access: 'paid', started_at: iso(now - 3 * 3600e3), ended_at: iso(now - 3600e3) }], experience_create_from_live: () => X } })
  await page.waitForSelector('#rcw-st')
  check('the stream option is chosen and lists your Stage', (await page.locator('#rcw-st option').nth(1).innerText()).includes('Late night set · Stage') && await page.locator('#rcw-st').inputValue() === STREAM)
  check('it says nothing is recorded', (await page.locator('.sheet').innerText()).includes('Nothing from the stream is recorded'))
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Create recap' }).click()
  await page.waitForTimeout(500)
  check('create from live calls the database with the stream', seen.rpc.some(r => r.fn === 'experience_create_from_live' && r.args?.p_stream === STREAM))
  await shot(page, 'rcp-from-live')
  check('no page errors creating from a live', errors.length === 0, errors.join(' | '))
  await ctx.close()

  const clip = asset('a9', `${ME}/stream-0123456789abcdef0123456789abcdef`, 'video', { mine: true, contributor: P[0] })
  let shared = {}
  const r2 = await open(browser, '/app/recaps/k3y5c0de12?tab=timeline', { rpc: { ...base(exp({ my_role: 'contributor', can_manage: false, limits: null, source: 'live', stream_id: STREAM })),
    recap_timeline: () => [...ASSETS, clip], recap_my_reels: () => shared, recap_asset_to_reel: () => { shared = { a9: 'p0st0000-0000-4000-8000-000000000009' }; return shared.a9 } } })
  await r2.page.waitForSelector('.rcp-tile')
  check('the header links back to the live', (await r2.page.locator('.rcp-x-head').innerText()).includes('From a live'))
  await r2.page.locator('.rcp-tile').nth(3).click()
  await r2.page.waitForSelector('.sheet')
  await r2.page.getByRole('button', { name: 'Share to Reels' }).click()
  await r2.page.getByRole('button', { name: 'Post reel' }).click()
  await r2.page.waitForTimeout(500)
  check('share to Reels calls the database for your clip', r2.seen.rpc.some(r => r.fn === 'recap_asset_to_reel' && r.args?.p_asset === 'a9' && r.args?.p_visibility === 'public'))
  check('then it links to the reel', (await r2.page.getByRole('link', { name: 'On your Reels' }).count()) === 1)
  await shot(r2.page, 'rcp-reel')
  await r2.page.keyboard.press('Escape')
  await r2.page.locator('.rcp-tile').nth(1).click()
  await r2.page.waitForSelector('.sheet')
  check("someone else's clip has no Share to Reels", (await r2.page.getByRole('button', { name: 'Share to Reels' }).count()) === 0)
  check('no page errors sharing to Reels', r2.errors.length === 0, r2.errors.join(' | '))
  await r2.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll recaps checks passed')
process.exit(failures ? 1 : 0)
