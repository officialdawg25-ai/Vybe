// Browser checks for VYBE MUSIC (migration 48), creator Plans & fees and admin Creator plans (migration 47) against a
// MOCKED backend, at phone and desktop widths. Database rules are tested in tests/db; the r2-media function in
// tests/unit. Build with VITE_SUPABASE_URL=https://mock.supabase.test; SHOTS=<dir> saves screenshots.
import { chromium } from 'playwright'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', BOB = 'bbbbbbbb-0000-4000-8000-000000000002'
const REL = 'cccccccc-0000-4000-8000-000000000048', T1 = 'dddddddd-0000-4000-8000-000000000001', T2 = 'dddddddd-0000-4000-8000-000000000002'
const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const SHOTS = process.env.SHOTS
const now = new Date().toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const session = uid => ({ access_token: `${b64({ alg: 'none' })}.${b64({ sub: uid, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: uid, aud: 'authenticated', email: 'x@example.com', app_metadata: {}, user_metadata: {} } })
const prof = (id, username, display_name) => ({ id, username, display_name, bio: '', avatar_path: null, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone' })
const PEOPLE = [prof(ME, 'alice', 'Alice'), prof(BOB, 'bob', 'Bob Beats')]
const creator = { user_id: ME, headline: 'Singer', about: '', open_to: [], visibility: 'public' }
const release = (o = {}) => ({ id: REL, owner: ME, kind: 'ep', title: 'Summer EP', description: 'Four songs.', genre: 'Amapiano', release_date: null, artwork_path: null, upc: null, visibility: 'public', status: 'draft', published_at: null, ...o })
const tracks = [{ id: T1, release_id: REL, position: 1, title: 'Intro', isrc: 'ZAABC2600001', explicit: false, duration_ms: 201500, has_audio: true }, { id: T2, release_id: REL, position: 2, title: 'Groove', isrc: null, explicit: true, duration_ms: null, has_audio: false }]
const PLANS = [
  { id: 'creator_free', name: 'Free', description: 'Everything in Creator HQ.', price_cents: 0, currency: 'ZAR', billing_interval: 'month', active: true, rates: { music_sale: 1000, booking: 1000, stage_ticket: 1000, tip: 500 } },
  { id: 'creator_pro', name: 'Pro', description: 'Lower commission.', price_cents: 9900, currency: 'ZAR', billing_interval: 'month', active: true, rates: { music_sale: 750, booking: 750, stage_ticket: 750, tip: 500 } },
]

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
      if (fn === 'commercial_terms') return json(w.plans ?? PLANS)
      if (fn === 'admin_finance_summary') return json({})
      if (fn === 'my_commercial_terms') return json({ plan: 'creator_free', rates: PLANS[0].rates })
      return json(null)
    }
    if (p === '/rest/v1/creator_disciplines') return json([{ slug: 'singer', label: 'Singer', category: 'music' }])
    if (p === '/rest/v1/creator_profiles') return json(obj ? creator : [creator])
    if (p === '/rest/v1/creator_profile_disciplines') return json([])
    if (p === '/rest/v1/creator_brand_kits') return json(null)
    if (p === '/rest/v1/music_releases') {
      if (m === 'POST') return json({ id: REL }, 201)
      if (m === 'PATCH' || m === 'DELETE') return json(null, 204)
      const rel = w.release ?? release()
      return json(obj ? rel : w.releases ?? [rel])
    }
    if (p === '/rest/v1/music_release_tracks') return m === 'GET' ? json(w.tracks ?? tracks) : json(null, 201)
    if (p === '/rest/v1/music_track_splits') {
      if (u.searchParams.get('party')) return json(w.invites ?? [])
      return json(w.splits ?? [])
    }
    if (p === '/rest/v1/commission_rates') return json([{ id: 'r1', plan_id: 'creator_free', product: 'music_sale', commission_bps: 1000, effective_from: now, retired_at: null, note: 'Launch rates', created_at: now }])
    if (p === '/rest/v1/profiles') {
      const want = u.searchParams.get('username') ?? ''
      if (want) { const hit = PEOPLE.filter(x => want.toLowerCase() === `ilike.${x.username}`); return json(obj ? hit[0] ?? null : hit) }
      return json(obj ? PEOPLE.find(x => x.id === uid) : PEOPLE)
    }
    if (p.startsWith('/storage/v1/object/sign/')) return json({ signedURL: '/object/sign/x?token=t' })
    if (p.startsWith('/functions/v1/')) { seen.fn.push({ name: p.split('/').pop(), body: body() }); return json({ url: 'https://acct.r2.cloudflarestorage.com/vybe-media/x.mp3?sig', headers: { 'content-type': 'audio/mpeg' } }) }
    return json(obj ? null : [])
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(BASE + url)
  return { ctx, page, seen, errors }
}

// 1. Creator HQ → Music: invites and a new draft (phone).
{
  const invites = [{ track_id: T1, role: 'producer', share_bps: 4000, status: 'pending', music_release_tracks: { title: 'Intro', release_id: REL, music_releases: { title: 'Summer EP', owner: BOB } } }]
  const t = await open('/app/hq?tab=music', { invites, releases: [] })
  await t.page.waitForSelector('#mu-t', { timeout: 15000 }); await t.page.waitForTimeout(300)
  const text = await t.page.locator('main').innerText()
  check('split invites show the track, release, role and share', /Intro/.test(text) && /Summer EP · Producer · 40%/.test(text))
  check('empty release list says so', /No releases yet/.test(text))
  await t.page.getByRole('button', { name: 'Accept' }).click(); await t.page.waitForTimeout(300)
  check('accepting goes through music_respond_split', JSON.stringify(t.seen.rpc.find(x => x.fn === 'music_respond_split')?.args) === JSON.stringify({ p_track: T1, p_accept: true }))
  await shot(t.page, 'm01-hq-music-phone')
  check('no horizontal scroll on a phone (music tab)', await noOverflow(t.page))
  await t.page.fill('#mu-t', 'Summer EP'); await t.page.selectOption('#mu-k', 'ep'); await t.page.getByRole('button', { name: 'Create draft without files' }).click()
  await t.page.waitForURL(`**/app/music/r/${REL}`, { timeout: 5000 }).catch(() => {})
  const ins = t.seen.writes.find(x => x.p === '/rest/v1/music_releases' && x.m === 'POST')?.body
  check('draft created with kind and title only (owner set by the database)', ins?.kind === 'ep' && ins?.title === 'Summer EP' && !('owner' in (ins ?? {})) && !('status' in (ins ?? {})), JSON.stringify(ins))
  check('creating opens the release page', t.page.url().endsWith(`/app/music/r/${REL}`))
  check('no page errors (music tab)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 1b. Upload music: pick files, and the release, tracks, owner split and audio are all made in one go (phone).
{
  const t = await open('/app/hq?tab=music', { releases: [] })
  await t.page.route('https://acct.r2.cloudflarestorage.com/**', r => r.fulfill({ status: r.request().method() === 'OPTIONS' ? 204 : 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } }))
  await t.page.route('https://mock.supabase.test/rest/v1/music_release_tracks**', r => r.request().method() === 'POST'
    ? (t.seen.writes.push({ m: 'POST', p: '/rest/v1/music_release_tracks', body: JSON.parse(r.request().postData()) }), r.fulfill({ status: 201, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ id: T1 }) }))
    : r.fallback())
  await t.page.waitForSelector('#mu-t', { timeout: 15000 })
  await t.page.locator('#mu-files').setInputFiles([{ name: 'Night Drive.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(2048) }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }])
  check('only audio is accepted, titled from the file name', await t.page.getByLabel('Title of track 1').inputValue() === 'Night Drive' && await t.page.getByLabel('Title of track 2').count() === 0)
  await shot(t.page, 'm01b-upload')
  await t.page.getByRole('button', { name: 'Upload 1 track' }).click()
  await t.page.waitForURL(`**/app/music/r/${REL}`, { timeout: 15000 }).catch(() => {})
  const track = t.seen.writes.find(x => x.p === '/rest/v1/music_release_tracks')?.body
  check('track added to the new release', track?.title === 'Night Drive' && track?.position === 1, JSON.stringify(track))
  const split = t.seen.rpc.find(x => x.fn === 'music_set_splits')?.args
  check('the owner gets the full split without extra steps', JSON.stringify(split?.p_splits) === JSON.stringify([{ party: ME, role: 'primary_artist', share_bps: 10000 }]), JSON.stringify(split))
  check('audio goes up and is confirmed through r2-media', ['upload-url', 'confirm'].every(a => t.seen.fn.some(x => x.name === 'r2-media' && x.body?.action === a)), JSON.stringify(t.seen.fn))
  check('no page errors (upload)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. Release page as the owner of a draft (desktop): checklist, splits editor, reorder, upload control.
{
  const splits = [{ track_id: T1, party: ME, role: 'primary_artist', share_bps: 6000, status: 'accepted' }, { track_id: T1, party: BOB, role: 'producer', share_bps: 4000, status: 'pending' }]
  const t = await open(`/app/music/r/${REL}`, { splits }, { width: 1280, height: 900 })
  await t.page.waitForSelector('#rel-pub', { timeout: 15000 }); await t.page.waitForTimeout(300)
  const text = await t.page.locator('main').innerText()
  check('publish checklist names every missing step', /Upload audio for “Groove”/.test(text) && /Set splits for “Groove”/.test(text) && /Everyone on “Intro” must accept/.test(text))
  check('publish is disabled until ready', await t.page.getByRole('button', { name: 'Publish release' }).isDisabled())
  await t.page.getByRole('button', { name: 'Move Groove up' }).click(); await t.page.waitForTimeout(300)
  check('reorder swaps in one call', JSON.stringify(t.seen.rpc.find(x => x.fn === 'music_swap_tracks')?.args) === JSON.stringify({ p_a: T2, p_b: T1 }))
  await t.page.getByRole('button', { name: 'Edit' }).nth(1).click()
  check('upload audio control is offered for the owner', await t.page.getByRole('button', { name: 'Upload audio' }).count() === 1)
  check('a new split starts with the owner at 100%', /Total 100%/.test(await t.page.locator('main').innerText()))
  await t.page.getByLabel('Add a collaborator by username').fill('@bob'); await t.page.getByRole('button', { name: 'Add', exact: true }).click(); await t.page.waitForTimeout(300)
  check('a collaborator added at 0% blocks saving', await t.page.getByRole('button', { name: 'Save splits' }).isDisabled())
  const shares = t.page.getByLabel('Share %')
  await shares.nth(0).fill('70'); await shares.nth(1).fill('20')
  check('total shows 90% and refuses to save', /Total 90% \(must be 100%\)/.test(await t.page.locator('main').innerText()) && await t.page.getByRole('button', { name: 'Save splits' }).isDisabled())
  await shares.nth(1).fill('30'); await t.page.getByRole('button', { name: 'Save splits' }).click(); await t.page.waitForTimeout(300)
  const s = t.seen.rpc.find(x => x.fn === 'music_set_splits')?.args
  check('splits saved in basis points through music_set_splits', JSON.stringify(s) === JSON.stringify({ p_track: T2, p_splits: [{ party: ME, role: 'primary_artist', share_bps: 7000 }, { party: BOB, role: 'featured', share_bps: 3000 }] }), JSON.stringify(s))
  await shot(t.page, 'm02-release-owner-desktop')
  check('no horizontal scroll at desktop width (release)', await noOverflow(t.page))
  check('no page errors (release owner)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. Release page as a collaborator (phone): accept your share; play asks the server for a signed URL.
{
  const splits = [{ track_id: T1, party: BOB, role: 'primary_artist', share_bps: 6000, status: 'accepted' }, { track_id: T1, party: ME, role: 'producer', share_bps: 4000, status: 'pending' }]
  const t = await open(`/app/music/r/${REL}`, { splits, release: release({ owner: BOB }) })
  await t.page.waitForSelector('#rel-t', { timeout: 15000 }); await t.page.waitForTimeout(300)
  const text = await t.page.locator('main').innerText()
  check('collaborator sees their offered share', /Your share: 40% as producer \(waiting\)/.test(text))
  check('collaborator cannot edit or publish', await t.page.locator('#rel-pub').count() === 0 && await t.page.locator('#rel-d').count() === 0)
  await t.page.getByRole('button', { name: 'Play Intro' }).click(); await t.page.waitForTimeout(400)
  check('play asks r2-media for a signed URL for that track', JSON.stringify(t.seen.fn[0]) === JSON.stringify({ name: 'r2-media', body: { action: 'play-url', track_id: T1 } }))
  check('an audio player appears', await t.page.locator('audio').count() === 1)
  await t.page.getByRole('button', { name: 'Accept' }).click(); await t.page.waitForTimeout(300)
  check('accept goes through music_respond_split', JSON.stringify(t.seen.rpc.find(x => x.fn === 'music_respond_split')?.args) === JSON.stringify({ p_track: T1, p_accept: true }))
  await shot(t.page, 'm03-release-collaborator-phone')
  check('no horizontal scroll on a phone (release)', await noOverflow(t.page))
  check('no page errors (collaborator)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4. Creator HQ → Plans & fees (phone): server numbers, no checkout button.
{
  const t = await open('/app/hq?tab=fees')
  await t.page.waitForSelector('#fees-now', { timeout: 15000 }); await t.page.waitForTimeout(300)
  const text = await t.page.locator('main').innerText()
  check('shows my plan and what VYBE keeps per product', /Your plan: Free/.test(text) && /Music sales\s+You keep 90%\s+10%/.test(text) && /Tips\s+You keep 95%\s+5%/.test(text))
  check('lists the Pro plan with its price', /R99 \/ month/.test(text) && /Music sales: 7.5%/.test(text))
  check('no fake subscribe button', await t.page.getByRole('button', { name: /subscribe|upgrade|buy/i }).count() === 0)
  await shot(t.page, 'm04-plans-fees-phone')
  check('no horizontal scroll on a phone (fees)', await noOverflow(t.page))
  check('no page errors (fees)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 5. Admin → Finance → Creator plans (desktop).
{
  const plans = [...PLANS.slice(0, 1), { id: 'creator_pro', name: 'Pro', description: 'Lower commission.', price_cents: null, currency: 'ZAR', billing_interval: 'month', active: false, rates: { music_sale: 750, booking: 750, stage_ticket: 750, tip: 500 } }]
  const t = await open('/admin/finance', { admin: true, plans }, { width: 1280, height: 900 })
  await t.page.getByRole('tab', { name: 'Creator plans' }).click({ timeout: 15000 })
  await t.page.waitForSelector('text=Rate history', { timeout: 5000 })
  await t.page.getByRole('button', { name: 'Switch on' }).click(); await t.page.waitForTimeout(200)
  check('a plan cannot be switched on without a price', !t.seen.rpc.some(x => x.fn === 'admin_set_plan'))
  await t.page.getByLabel('Price (rand)').fill('99'); await t.page.getByRole('button', { name: 'Save plan' }).nth(1).click(); await t.page.waitForTimeout(300)
  const sp = t.seen.rpc.find(x => x.fn === 'admin_set_plan')?.args
  check('price saved in cents through admin_set_plan', sp?.p?.id === 'creator_pro' && sp?.p?.price_cents === 9900, JSON.stringify(sp))
  await t.page.getByRole('button', { name: 'Change' }).first().click()
  await t.page.getByLabel('New rate (%)').fill('12'); await t.page.getByLabel('Why (kept in the history)').fill('Test'); await t.page.getByRole('button', { name: 'Set rate' }).click(); await t.page.waitForTimeout(200)
  check('rates above 10% are refused before sending', !t.seen.rpc.some(x => x.fn === 'admin_set_commission'))
  await t.page.getByLabel('New rate (%)').fill('8'); await t.page.getByRole('button', { name: 'Set rate' }).click(); await t.page.waitForTimeout(300)
  check('rate change sends basis points and the reason', JSON.stringify(t.seen.rpc.find(x => x.fn === 'admin_set_commission')?.args) === JSON.stringify({ p_plan: 'creator_free', p_product: 'music_sale', p_bps: 800, p_note: 'Test', p_from: null }))
  await shot(t.page, 'm05-admin-creator-plans')
  check('no horizontal scroll (admin plans)', await noOverflow(t.page))
  check('no page errors (admin plans)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
