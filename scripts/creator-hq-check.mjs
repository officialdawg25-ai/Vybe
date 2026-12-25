// Browser checks for Creator HQ (migration 45) against a MOCKED backend: turning it on, Overview, Brand Studio, Portfolio,
// Career, the profile's Work tab and organisation credit confirmation, at phone and desktop widths. The database rules are
// tested in tests/db. Build with VITE_SUPABASE_URL=https://mock.supabase.test; SHOTS=<dir> saves screenshots.
import { chromium } from 'playwright'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', ORG = 'ffffffff-0000-4000-8000-000000000001', CR = 'eeeeeeee-0000-4000-8000-000000000045'
const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const SHOTS = process.env.SHOTS
const now = new Date().toISOString(), later = new Date(Date.now() + 9 * 86400_000).toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'alice@example.com', app_metadata: {}, user_metadata: {} } }

const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: null, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone' }

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }) }
const DISC = [{ slug: 'singer', label: 'Singer', category: 'music' }, { slug: 'photographer', label: 'Photographer', category: 'visual' }, { slug: 'dj', label: 'DJ', category: 'music' }]

async function open(url, w = {}, viewport = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport })
  const seen = { rpc: [], writes: [] }
  const state = { creator: w.creator ?? null, kit: w.kit ?? null, items: w.items ?? [], credits: w.credits ?? [], goals: [] }
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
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
      if (fn === 'my_profile') return json(me)
      if (fn === 'org_role') return json('owner')
      if (fn === 'industry_directory') return json(w.dir ?? [])
      if (fn === 'opportunity_apply') return json('app-1')
      // Discover → Opportunities (migration 58), where Industry's Opportunities and Applications now live
      if (fn === 'opportunities_explore') return json(w.hub ?? [])
      if (fn === 'opportunity_get') return json((w.hub ?? []).find(o => o.id === body()?.p_id) ?? null)
      if (fn === 'my_opportunities') return json([])
      if (fn === 'participation_facts') return json(w.facts ?? null)
      if (fn === 'profile_world') return json(w.world ?? null)
      if (fn === 'start_dm') return json('c0ffee00-0000-4000-8000-000000000001')
      return json(null)
    }
    if (p === '/rest/v1/creator_disciplines') return json(DISC)
    if (p === '/rest/v1/creator_profiles') {
      if (m === 'POST') { state.creator = { user_id: ME, headline: body().headline, about: '', open_to: [], visibility: 'public' }; return json(null, 201) }
      if (m === 'PATCH') { state.creator = { ...state.creator, ...body() }; return json(null, 204) }
      return json(obj ? state.creator : state.creator ? [state.creator] : [])
    }
    if (p === '/rest/v1/creator_profile_disciplines') return json([{ discipline: 'photographer', is_primary: true, since_year: null }, { discipline: 'singer', is_primary: false, since_year: 2015 }])
    if (p === '/rest/v1/creator_brand_kits') {
      if (m === 'POST' || m === 'PATCH') { state.kit = { user_id: ME, ...state.kit, ...body() }; return json(null, 201) }
      return json(state.kit)
    }
    if (p === '/rest/v1/portfolio_items') {
      if (m === 'POST') { state.items.push({ id: 'p' + state.items.length, user_id: ME, media_path: null, post_id: null, url: null, description: '', discipline: null, created_at: now, ...body() }); return json(null, 201) }
      return json(state.items)
    }
    if (p === '/rest/v1/career_credits') {
      if (m === 'POST') { state.credits.push({ id: 'c' + state.credits.length, confirmed_at: null, organizations: null, ...body() }); return json(null, 201) }
      return json(state.credits)
    }
    if (p === '/rest/v1/career_goals') {
      if (m === 'POST') { state.goals.push({ id: 'g' + state.goals.length, status: 'open', ...body() }); return json(null, 201) }
      return json(state.goals)
    }
    if (p === '/rest/v1/opportunities') {
      if (m === 'POST' || m === 'PATCH') return json(null, 201)
      return json(w.opps ?? [])
    }
    if (p === '/rest/v1/opportunity_applications') return json(w.apps ?? [])
    if (p === '/rest/v1/booking_services') return json(w.services ?? [])
    if (p === '/rest/v1/posts' && w.posts) return json(w.posts)
    if (p === '/rest/v1/posts') return json([{ id: '11111111-2222-4333-8444-555555555555', body: 'Golden hour shoot', media_path: null, created_at: now }])
    if (p === '/rest/v1/organizations' && u.searchParams.get('select') === 'industry_roles') return m === 'PATCH' ? json(null, 204) : json({ industry_roles: ['venue'] })
    if (p === '/rest/v1/organizations') return json(obj ? { id: ORG, name: 'Studio 45', slug: 'studio-45', kind: 'organizer', description: '', avatar_path: null, cover_path: null, verified_at: null, created_by: ME, created_at: now } : [{ id: ORG, name: 'Studio 45', slug: 'studio-45', kind: 'organizer', description: '', avatar_path: null, created_by: ME, created_at: now }])
    if (p === '/rest/v1/organization_members') return json(obj ? { role: 'owner', status: 'active' } : [{ organization_id: ORG, user_id: ME, role: 'owner', status: 'active' }])
    if (p === '/rest/v1/profiles') { const who = w.other ?? me; return json(obj ? who : [who]) }
    if (p.startsWith('/storage/v1/object/sign/')) return json({ signedURL: '/object/sign/x?token=t' })
    if (p.startsWith('/functions/v1/')) return json({ ok: true })
    return json(obj ? null : [])
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(BASE + url)
  return { ctx, page, seen, errors, state }
}
const noOverflow = async page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

// 1. Turning Creator HQ on.
{
  const t = await open('/app/hq')
  await t.page.waitForSelector('#hq-headline', { timeout: 15000 }); await shot(t.page, '01-hq-start')
  check('start screen explains it uses the existing account', /uses your existing account/.test(await t.page.locator('main').innerText()))
  check('turn on is disabled until a discipline is picked', await t.page.getByRole('button', { name: 'Turn on Creator HQ' }).isDisabled())
  await t.page.fill('#hq-headline', 'Singer and photographer')
  await t.page.getByRole('button', { name: /Choose what you do/ }).click()
  check('disciplines sit in a drop-down, not spread over the page', await t.page.getByRole('option').count() === 3)
  await t.page.getByRole('option', { name: 'Photographer' }).click(); await t.page.getByRole('option', { name: 'Singer' }).click()
  await t.page.getByRole('button', { name: 'Done' }).click()
  check('first pick is marked main', /Photographer · main/.test(await t.page.getByRole('list', { name: 'Your disciplines' }).innerText()))
  await t.page.getByRole('button', { name: 'Turn on Creator HQ' }).click()
  await t.page.waitForSelector('text=Creator identity', { timeout: 5000 })
  check('creator profile is created for me only', JSON.stringify(t.seen.writes.find(x => x.p === '/rest/v1/creator_profiles')?.body) === JSON.stringify({ user_id: ME, headline: 'Singer and photographer' }))
  const d = t.seen.rpc.find(x => x.fn === 'creator_set_disciplines')?.args
  check('disciplines go through creator_set_disciplines with the first as primary', JSON.stringify(d) === JSON.stringify({ p_items: [{ discipline: 'photographer', is_primary: true, since_year: null }, { discipline: 'singer', is_primary: false, since_year: null }] }), JSON.stringify(d))
  check('no horizontal scroll on a phone (overview)', await noOverflow(t.page)); await shot(t.page, '02-hq-overview-phone')
  check('no page errors (start)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

const creator = { user_id: ME, headline: 'Singer and photographer', about: 'Durban-based.', open_to: ['bookings'], visibility: 'public' }

// 2. Overview save, Brand Studio, Portfolio, Career at desktop width.
{
  const t = await open('/app/hq?tab=overview', { creator }, { width: 1280, height: 900 })
  await t.page.waitForSelector('#hq-a', { timeout: 15000 })
  await t.page.getByRole('button', { name: 'Collaborations' }).click(); await t.page.selectOption('#hq-vis', 'followers')
  await t.page.getByRole('button', { name: 'Save', exact: true }).click(); await t.page.waitForTimeout(400)
  const patch = t.seen.writes.find(x => x.p === '/rest/v1/creator_profiles' && x.m === 'PATCH')
  check('overview saves open-to and visibility', JSON.stringify(patch?.body?.open_to) === '["bookings","collaborations"]' && patch?.body?.visibility === 'followers' && /user_id=eq\./.test(patch?.q ?? ''))
  check('bookings are offered only as a real setting', /With Bookings on, people can book and pay you in the app/.test(await t.page.locator('main').innerText()))
  await shot(t.page, '03-hq-overview-desktop')

  await t.page.getByRole('tab', { name: 'Brand Studio' }).click(); await t.page.waitForSelector('#st-h')
  const art = () => t.page.locator('canvas[role=img]').evaluate(c => [c.width, c.height, c.toDataURL().length])
  const before = await art()
  await t.page.getByRole('radio', { name: /^Story/ }).click(); await t.page.fill('#st-h', 'Friday night'); await t.page.waitForTimeout(200)
  const after = await art()
  check('the studio draws the chosen format', before[0] === 1080 && before[1] === 1080 && after[1] === 1920 && after[2] !== before[2], JSON.stringify([before, after]))
  const dl = t.page.waitForEvent('download', { timeout: 8000 }).then(d => d.suggestedFilename(), () => '')
  await t.page.getByRole('button', { name: 'Save image' }).click()
  check('the design saves as a picture', /\.png$/.test(await dl))
  await shot(t.page, '04a-studio-create')
  await t.page.getByRole('button', { name: 'Brand kit', exact: true }).click(); await t.page.waitForSelector('#bk-t')
  await t.page.locator('input[type=color]').evaluate(el => { el.value = '#FF3366'; el.dispatchEvent(new Event('input', { bubbles: true })) })
  await t.page.getByRole('button', { name: 'Add colour' }).click()
  await t.page.selectOption('#bk-hf', 'display'); await t.page.fill('#bk-t', 'Light, sound, story')
  await t.page.getByLabel('Tone word').fill('Bold'); await t.page.getByRole('button', { name: 'Add', exact: true }).click()
  check('preview shows the tagline live', await t.page.getByText('Light, sound, story').count() >= 1)
  await t.page.getByRole('button', { name: 'Save brand kit' }).click(); await t.page.waitForTimeout(400)
  const kit = t.seen.writes.find(x => x.p === '/rest/v1/creator_brand_kits')?.body
  check('brand kit saves lower-case hex, font, tagline and tone', JSON.stringify(kit?.palette) === '["#ff3366"]' && kit?.heading_font === 'display' && kit?.tagline === 'Light, sound, story' && JSON.stringify(kit?.tone) === '["bold"]', JSON.stringify(kit))
  await shot(t.page, '04-brand-studio')

  await t.page.getByRole('tab', { name: 'Portfolio' }).click()
  check('empty portfolio says so (no sample content)', await t.page.getByText('Your portfolio is empty').waitFor({ timeout: 5000 }).then(() => true, () => false))
  await t.page.getByRole('button', { name: 'Add to portfolio' }).click()
  await t.page.getByRole('button', { name: /^Link / }).click(); await t.page.fill('#pf-url', 'javascript:alert(1)'); await t.page.fill('#pf-title', 'EP')
  await t.page.getByRole('button', { name: 'Add', exact: true }).click(); await t.page.waitForTimeout(200)
  check('non-https links are refused before sending', !t.seen.writes.some(x => x.p === '/rest/v1/portfolio_items'))
  await t.page.fill('#pf-url', 'https://music.example/maya'); await t.page.getByRole('button', { name: 'Add', exact: true }).click(); await t.page.waitForTimeout(400)
  const item = t.seen.writes.find(x => x.p === '/rest/v1/portfolio_items')?.body
  check('link item saved with title and https url', item?.kind === 'link' && item?.url === 'https://music.example/maya' && item?.title === 'EP')
  await t.page.getByRole('button', { name: 'Add to portfolio' }).click(); await t.page.getByRole('button', { name: /^One of my posts/ }).click()
  await t.page.selectOption('#pf-post', '11111111-2222-4333-8444-555555555555'); await t.page.getByRole('button', { name: 'Add', exact: true }).click(); await t.page.waitForTimeout(400)
  const post = t.seen.writes.filter(x => x.p === '/rest/v1/portfolio_items')[1]?.body
  check('own post added by id', post?.kind === 'post' && post?.post_id === '11111111-2222-4333-8444-555555555555' && post?.title === 'Golden hour shoot')
  await shot(t.page, '05-portfolio')

  await t.page.getByRole('tab', { name: 'Career' }).click()
  await t.page.getByRole('button', { name: 'Add a credit' }).click()
  await t.page.fill('#cr-t', 'Summer tour'); await t.page.fill('#cr-r', 'Lead vocals'); await t.page.fill('#cr-s', 'studio-45'); await t.page.fill('#cr-y', '2026')
  await t.page.getByRole('button', { name: 'Add credit' }).click(); await t.page.waitForTimeout(400)
  const cr = t.seen.writes.find(x => x.p === '/rest/v1/career_credits')?.body
  check('credit names the organisation by id and never sends a confirmation', cr?.organization_id === ORG && cr?.organisation_name === 'Studio 45' && cr?.year === 2026 && !('confirmed_at' in (cr ?? {})), JSON.stringify(cr))
  check('unconfirmed credit says it is awaiting confirmation', /awaiting confirmation/.test(await t.page.locator('main').innerText()))
  await t.page.getByLabel('New goal').fill('Release an EP'); await t.page.getByRole('button', { name: 'Add goal' }).click(); await t.page.waitForTimeout(300)
  check('goal saved', t.seen.writes.some(x => x.p === '/rest/v1/career_goals' && x.body?.title === 'Release an EP'))
  await t.page.getByRole('button', { name: /^Add award/ }).click(); await t.page.fill('#hl-t', 'Best newcomer'); await t.page.fill('#hl-f', '2025')
  await t.page.getByRole('button', { name: 'Add', exact: true }).click(); await t.page.waitForTimeout(300)
  const hl = t.seen.writes.find(x => x.p === '/rest/v1/creator_highlights')?.body
  check('career highlight saved', hl?.kind === 'award' && hl?.title === 'Best newcomer' && hl?.year_from === 2025 && hl?.user_id === ME, JSON.stringify(hl))
  await shot(t.page, '06-career')
  check('no horizontal scroll at desktop width', await noOverflow(t.page))
  check('no page errors (HQ tabs)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. The profile's Work tab (phone) and the organisation's Credits tab.
const POST = '11111111-2222-4333-8444-555555555555'
const workItems = [
  { id: 'p0', user_id: ME, kind: 'image', media_path: `${ME}/shoot.jpg`, post_id: null, url: null, title: 'Golden hour', description: 'Portrait series for Studio 45.', discipline: 'photographer', sort: 0, visibility: 'public', created_at: now },
  { id: 'p1', user_id: ME, kind: 'link', media_path: null, post_id: null, url: 'https://music.example/maya', title: 'EP', description: 'Five songs.', discipline: 'singer', sort: 1, visibility: 'public', created_at: now },
  { id: 'p2', user_id: ME, kind: 'post', media_path: null, post_id: POST, url: null, title: 'Backstage', description: '', discipline: 'singer', sort: 2, visibility: 'public', created_at: now },
]
const workCredits = [
  { id: CR, user_id: ME, title: 'Summer tour', role: 'Lead vocals', organisation_name: 'Studio 45', organization_id: ORG, year: 2026, url: null, confirmed_at: now, organizations: { name: 'Studio 45', slug: 'studio-45' } },
  { id: 'c2', user_id: ME, title: 'Wedding set', role: 'Singer', organisation_name: 'Private client', organization_id: null, year: 2025, url: null, confirmed_at: null, organizations: null },
]
const kit = { user_id: ME, palette: ['#ff3366', '#111111'], heading_font: 'display', body_font: 'serif', logo_path: null, tagline: 'Light, sound, story', tone: ['bold'] }
const services = [{ id: 'svc-1', creator: ME, title: 'Wedding ceremony set', description: 'Live vocals for the ceremony.', duration_minutes: 90, price_cents: 450000, active: true, sort: 0 }]
{
  const t = await open('/app/u/alice?tab=work', { creator, kit, items: workItems, credits: workCredits, services, facts: { plans_attended: 0, plans_hosted: 0, bookings_delivered: 3, bookings_made: 0, opportunities_won: 0, audience: 'public' },
    posts: [{ id: POST, media_path: `${ME}/backstage.jpg`, media_type: 'image' }] })
  await t.page.waitForSelector('#wk-pf', { timeout: 15000 }); await t.page.waitForTimeout(500)
  const text = await t.page.locator('main').innerText()
  check('work tab shows headline, tagline, disciplines (main first, since year) and open-to', /Singer and photographer/.test(text) && /Light, sound, story/.test(text) && /Photographer · Singer · since 2015/i.test(text) && await t.page.getByRole('list', { name: 'Open to' }).innerText() === 'Bookings')
  const headSize = await t.page.locator('.wk-headline').evaluate(e => parseFloat(getComputedStyle(e).fontSize))
  check('the headline is calm, not a giant banner', headSize <= 18, String(headSize))
  const proof = await t.page.getByRole('list', { name: 'Proof of work' }).innerText()
  check('proof shows real counts, with work, music and stage on three tabs', /3\s*bookings delivered/.test(proof) && /1\s*credit confirmed/.test(proof) && await t.page.locator('.wk-views [role=tab]').count() === 3, proof.replace(/\n/g, ' '))
  check('the owner gets Add work; with every trust step done, no checklist', await t.page.getByRole('link', { name: 'Add work' }).isVisible() && !/Make your work easier to trust/.test(text))
  check('services show a real price', /Wedding ceremony set/.test(text) && /R\s?4[\s ,]?500/.test(text))
  check('the first piece is featured large, with its real picture', await t.page.locator('.wk-tile.feature').count() === 1 && /Golden hour/.test(await t.page.locator('.wk-tile.feature').innerText()))
  check('a post piece shows the post’s own picture, a link piece its site', await t.page.locator('.wk-tile', { hasText: 'Backstage' }).count() === 1 && /music\.example/.test(await t.page.locator('.wk-tile', { hasText: 'EP' }).innerText()))
  check('worked with: confirmed credit says by whom, the other says it is not confirmed', /Confirmed by Studio 45/.test(text) && /not confirmed yet/.test(text) && await t.page.getByRole('link', { name: 'Studio 45' }).count() >= 1)
  check('credits are grouped by year, newest first', (await t.page.locator('.wk-year').allTextContents()).join(',') === '2026,2025')
  await t.page.getByRole('group', { name: 'Filter work by discipline' }).getByRole('button', { name: 'Singer' }).click(); await t.page.waitForTimeout(200)
  check('filtering by discipline shows only that work', !(await t.page.locator('.wk-tile', { hasText: 'Golden hour' }).count()) && await t.page.locator('.wk-tile', { hasText: 'EP' }).count() === 1)
  await t.page.getByRole('group', { name: 'Filter work by discipline' }).getByRole('button', { name: 'All' }).click(); await t.page.waitForTimeout(200)
  await t.page.getByRole('button', { name: 'Open: Golden hour' }).click(); await t.page.waitForTimeout(300)
  check('tapping a piece opens it large with its description', await t.page.getByRole('dialog').isVisible() && /Portrait series for Studio 45/.test(await t.page.getByRole('dialog').innerText()))
  await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(200)
  check('no horizontal scroll on a phone (work tab)', await noOverflow(t.page)); await shot(t.page, '07-profile-work')
  check('no page errors (work tab)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}
{
  const t = await open('/app/u/alice?tab=work', { creator: { ...creator, open_to: [] } })
  await t.page.waitForSelector('#wk-pf', { timeout: 15000 }); await t.page.waitForTimeout(400)
  const text = await t.page.locator('main').innerText()
  check('a new creator page shows the trust checklist with real progress and links to each step', /Make your work easier to trust/.test(text) && /0 of 5/.test(text) && await t.page.getByRole('link', { name: 'Say what you offer and for how much' }).getAttribute('href') === '/app/hq?tab=bookings')
  check('an empty portfolio invites the owner to add their first piece', await t.page.getByRole('link', { name: /Add your first piece/ }).count() === 1)
  await shot(t.page, '07b-profile-work-new')
  await t.ctx.close()
}
{
  // A visitor: book (with the lowest price), talk, share; each service has Book this.
  const other = { ...me, id: 'bbbbbbbb-0000-4000-8000-0000000000aa', username: 'maya', display_name: 'Maya' }
  const t = await open('/app/u/maya?tab=work', { creator: { ...creator, user_id: other.id, open_to: ['bookings', 'collaborations'] }, kit, items: workItems, credits: workCredits, services, other })
  await t.page.waitForSelector('#wk-pf', { timeout: 15000 }); await t.page.waitForTimeout(500)
  const book = t.page.getByRole('link', { name: /^Book · from R/ })
  check('a visitor gets Book with the lowest real price', await book.count() === 1 && await book.getAttribute('href') === '/app/book/maya')
  check('a service books that service directly', await t.page.getByRole('link', { name: 'Book this' }).getAttribute('href') === '/app/book/maya?service=svc-1')
  check('collaborations: a visitor gets a Collaborate button', await t.page.getByRole('button', { name: 'Collaborate', exact: true }).count() === 1)
  await t.page.getByRole('button', { name: 'Collaborate', exact: true }).click(); await t.page.getByRole('button', { name: 'Open chat with this message' }).click(); await t.page.waitForTimeout(400)
  check('talking starts a direct message with them', t.seen.rpc.some(x => x.fn === 'start_dm' && x.args?.other === other.id) && /\/app\/messages\//.test(t.page.url()))
  check('a visitor sees no owner checklist', !/Make your work easier to trust/.test(await t.page.locator('body').innerText()))
  await t.ctx.close()
}
{
  const t = await open('/app/u/alice', {})
  await t.page.waitForSelector('[role=tablist][aria-label="Profile sections"]', { timeout: 15000 }); await t.page.waitForTimeout(500)
  await t.page.getByRole('tab', { name: 'About' }).click(); await t.page.waitForTimeout(400)
  check('About offers no Work for someone without a creator page', (await t.page.locator('.pid-seg').count()) === 0)
  await t.ctx.close()
}

{
  const credits = [{ id: CR, user_id: ME, title: 'Summer tour', role: 'Lead vocals', organisation_name: 'Studio 45', organization_id: ORG, year: 2026, url: null, confirmed_at: null }]
  const t = await open('/org/studio-45?tab=credits', { credits }, { width: 1280, height: 900 })
  const ok = await t.page.getByRole('button', { name: 'Confirm' }).waitFor({ timeout: 15000 }).then(() => true, () => false)
  check('organisation owner sees the credit with the creator', ok && /Summer tour/.test(await t.page.locator('body').innerText()) && /Alice/.test(await t.page.locator('body').innerText()))
  if (ok) { await t.page.getByRole('button', { name: 'Confirm' }).click(); await t.page.waitForTimeout(300) }
  check('confirming goes through career_credit_confirm', JSON.stringify(t.seen.rpc.find(x => x.fn === 'career_credit_confirm')?.args) === JSON.stringify({ p_credit: CR, p_confirm: true }))
  await shot(t.page, '08-org-credits')
  check('no page errors (org credits)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4. Industry: directory filters, opportunity application, my applications (phone).
{
  const OPP = 'abababab-0000-4000-8000-000000000046'
  const dir = [{ id: 'bbbbbbbb-0000-4000-8000-000000000002', username: 'thabo', display_name: 'Thabo', avatar_path: null, verified_until: null, location: 'Durban', headline: 'Afro-house producer', open_to: ['collaborations'], disciplines: ['producer', 'dj'] }]
  const opps = [{ id: OPP, organization_id: ORG, kind: 'gig', title: 'Opening slot', description: 'Play our launch party.', disciplines: ['dj'], city: 'Durban', remote: false, compensation: 'paid', compensation_note: 'Fee agreed per set', deadline: later, status: 'open', created_at: now, organizations: { name: 'Studio 45', slug: 'studio-45', avatar_path: null } }]
  const items = [{ id: 'p1', user_id: ME, kind: 'link', media_path: null, post_id: null, url: 'https://music.example/maya', title: 'EP', description: '', discipline: null, sort: 0, visibility: 'followers', created_at: now },
    { id: 'p2', user_id: ME, kind: 'link', media_path: null, post_id: null, url: 'https://drafts.example', title: 'Draft', description: '', discipline: null, sort: 1, visibility: 'private', created_at: now }]
  const hub = [{ ...opps[0], category: 'performance', subcategory: '', requirements: '', country_code: 'ZA', work_mode: 'onsite', budget_min_cents: null, budget_max_cents: null, currency: 'ZAR', openings: 1, starts_at: null,
    visibility: 'public', published_at: now, updated_at: now, created_by: 'x', organization: { id: ORG, name: 'Studio 45', slug: 'studio-45', avatar_path: null, verified: false }, publisher: null, saved: false, my_application: null, can_manage: false, application_counts: null }]
  const t = await open('/app/industry', { creator, dir, opps, hub, items, apps: [{ id: 'a1', opportunity_id: OPP, applicant: ME, message: 'Hi there, I DJ.', portfolio_items: [], status: 'shortlisted', created_at: now, updated_at: now }] })
  await t.page.waitForSelector('#ind-q', { timeout: 15000 }); await t.page.waitForTimeout(400)
  check('directory lists creators with discipline and open-to', /Thabo/.test(await t.page.locator('main').innerText()) && /Open to collaborations/.test(await t.page.locator('main').innerText()))
  await t.page.selectOption('#ind-d', 'dj'); await t.page.fill('#ind-c', 'Durban'); await t.page.getByRole('button', { name: 'Search' }).click(); await t.page.waitForTimeout(400)
  const last = t.seen.rpc.filter(x => x.fn === 'industry_directory').at(-1)?.args
  check('directory filters go to the server', last?.p_discipline === 'dj' && last?.p_city === 'Durban' && last?.p_open_to === null, JSON.stringify(last))
  check('no horizontal scroll on a phone (directory)', await noOverflow(t.page)); await shot(t.page, '09-industry-directory')
  // Industry's Opportunities and Applications tabs now open Discover → Opportunities
  await t.page.getByRole('tab', { name: 'Explore' }).click()
  await t.page.locator('.opp-card', { hasText: 'Opening slot' }).first().click()
  await t.page.waitForSelector('.opp-hero', { timeout: 10000 })
  check('opportunity warns never to pay a fee to apply', (await t.page.locator('article').innerText()).includes('never pay a fee to apply'))
  await t.page.locator('.hq-fieldset').getByRole('button', { name: 'EP', exact: true }).waitFor({ timeout: 5000 }).catch(() => {})
  check('private portfolio items cannot be attached', (await t.page.locator('.hq-fieldset').getByRole('button', { name: 'Draft', exact: true }).count()) === 0 && (await t.page.locator('.hq-fieldset').getByRole('button', { name: 'EP', exact: true }).count()) === 1)
  await t.page.locator('.hq-fieldset').getByRole('button', { name: 'EP', exact: true }).click(); await t.page.fill('#ap-msg', 'I play Afro-house every weekend.'); await shot(t.page, '10-industry-apply')
  await t.page.getByRole('button', { name: 'Send application' }).click(); await t.page.waitForTimeout(400)
  check('application goes through opportunity_apply with the chosen item', JSON.stringify(t.seen.rpc.find(x => x.fn === 'opportunity_apply')?.args) === JSON.stringify({ p_opportunity: OPP, p_message: 'I play Afro-house every weekend.', p_items: ['p1'] }), JSON.stringify(t.seen.rpc.find(x => x.fn === 'opportunity_apply')?.args))
  await t.page.goto(BASE + '/app/discover/opportunities?tab=applications')
  check('my applications show status', await t.page.getByText('Shortlisted').first().waitFor({ timeout: 5000 }).then(() => true, () => false))
  check('no page errors (industry)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}
{
  const t = await open('/org/studio-45?tab=opportunities', {}, { width: 1280, height: 900 })
  const ok = await t.page.getByRole('button', { name: 'Post an opportunity' }).waitFor({ timeout: 15000 }).then(() => true, () => false)
  check('organisation sees industry roles and can post', ok && await t.page.getByRole('button', { name: 'Venue', pressed: true }).count() === 1)
  if (ok) {
    await t.page.getByRole('button', { name: 'Post an opportunity' }).click()
    await t.page.fill('#op-t', 'Opening slot'); await t.page.fill('#op-desc', 'Play our launch party on Friday.'); await t.page.getByRole('button', { name: 'DJ', exact: true }).click()
    await t.page.getByRole('button', { name: 'Post', exact: true }).click(); await t.page.waitForTimeout(400)
  }
  const post = t.seen.writes.find(x => x.p === '/rest/v1/opportunities' && x.m === 'POST')?.body
  check('opportunity posted for the organisation by me', post?.organization_id === ORG && post?.created_by === ME && post?.kind === 'gig' && JSON.stringify(post?.disciplines) === '["dj"]', JSON.stringify(post))
  await shot(t.page, '11-org-opportunities')
  check('no page errors (org opportunities)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
