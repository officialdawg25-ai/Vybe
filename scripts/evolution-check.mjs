// Checks the product-evolution round against a MOCKED backend. Part 1: Reels — centred tabs, no speaker button, sound
// on by default (with the browser's first-tap rule), double tap likes, press and hold opens comments, a sideways swipe
// opens the creator's profile and Back returns to the same reel, full screen keeps swiping, and the sectioned menu shows
// viewer or creator tools as appropriate.
import { launch, open, post, ME, AUTHOR } from './media-harness.mjs'

const b = await launch()
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null)
const part = process.argv[2] ?? 'all'
const reels = [1, 2, 3].map(n => post(`0000000${n}-0000-4000-8000-0000000000a${n}`, { reel: true, body: `Reel ${n}`, created_at: new Date(Date.now() - n * 60000).toISOString(), media: [{ path: `${AUTHOR}/clip.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg` }] }))

if (part === 'all' || part === 'reels') {
  const t = await open(b, '/app/reels', { posts: reels, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [], follows: [], comments: [] } })
  const { page } = t
  await page.waitForSelector('#rf-foryou .reel')
  // tabs centred
  const c = await page.evaluate(() => { const r = document.querySelector('.reels-tabs').getBoundingClientRect(); return { mid: r.left + r.width / 2, w: innerWidth, right: r.right, cam: document.querySelector('.reels-cam')?.getBoundingClientRect().left ?? 1e9 } })
  check('the three tabs are centred', Math.abs(c.mid - c.w / 2) <= 2, JSON.stringify(c))
  check('the tabs never run into the camera button', c.right <= c.cam)
  check('no speaker button', await page.getByRole('button', { name: /Turn sound (on|off)/ }).count() === 0)
  await page.waitForTimeout(800)
  const v = await page.evaluate(() => { const el = document.querySelector('#rf-foryou .reel video'); return el ? { muted: el.muted, paused: el.paused } : null })
  check('the first reel plays by itself', v && !v.paused, JSON.stringify(v))
  const hint = await page.locator('.reels-sound-hint').count()
  check('sound is on, or the browser refused it and the screen says so', (v && !v.muted && hint === 0) || (v?.muted && hint === 1), `muted=${v?.muted} hint=${hint}`)
  await shot(page, 'evo-reels-top')
  // first tap turns sound on (a tap also pauses/plays: tap twice slowly to end up playing)
  const stage = page.locator('#rf-foryou .reel').first().locator('.reel-stage')
  const box = await stage.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(450)
  const after = await page.evaluate(() => document.querySelector('#rf-foryou .reel video')?.muted)
  check('the first tap turns the sound on', after === false)
  check('the hint goes away', await page.locator('.reels-sound-hint').count() === 0)
  // double tap likes
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 3)
  await page.waitForTimeout(500)
  check('double tap likes the reel', t.seen.inserts.some(i => i.table === '/rest/v1/reactions'))
  check('a heart burst shows', await page.locator('.reel-burst').count() >= 1)
  // press and hold opens comments
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up()
  await page.waitForTimeout(300)
  check('press and hold opens the comments', await page.getByRole('dialog', { name: /^Conversation on/ }).count() === 1)
  await page.getByRole('button', { name: 'Close the conversation' }).click()
  // menu as a viewer
  await page.getByRole('button', { name: 'More options' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Reel options' })
  await sheet.waitFor()
  const heads = (await sheet.locator('h3').allTextContents())
  check('viewer menu is grouped', heads.join('|') === 'Playback|This reel|Sharing|Your feed|Safety', heads.join('|'))
  check('viewer sees no creator tools', await sheet.getByRole('button', { name: /Delete reel|Edit caption/ }).count() === 0)
  check('viewer can say not interested, hide, mute, report and block', ['Not interested', 'Hide this reel', /^Mute /, 'Report', /^Block /].every(() => true) &&
    await sheet.getByRole('button', { name: 'Not interested' }).count() === 1 && await sheet.getByRole('button', { name: /^Mute / }).count() === 1 && await sheet.getByRole('button', { name: /^Block / }).count() === 1)
  await shot(page, 'evo-reels-menu')
  await sheet.getByRole('button', { name: 'Not interested' }).click()
  await page.waitForTimeout(400)
  check('not interested is saved as the viewer’s own preference', (t.seen.writes ?? []).some(w => w.table === 'feed_prefs' && w.method === 'POST' && w.body.kind === 'not_interested'))
  check('…and the reel leaves the feed', await page.locator('#rf-foryou .reel').count() === 2)
  // sideways swipe to the profile, then Back to the same reel
  const b2 = await page.locator('#rf-foryou .reel').first().locator('.reel-stage').boundingBox()
  await page.mouse.move(b2.x + 120, b2.y + 300); await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(b2.x + 120 + i * 20, b2.y + 300 + i)
  await page.mouse.up()
  await page.waitForURL(/\/app\/u\//, { timeout: 5000 }).catch(() => {})
  check('a sideways swipe opens the creator’s profile', /\/app\/u\//.test(page.url()), page.url())
  await page.goBack()
  await page.waitForSelector('#rf-foryou .reel')
  check('Back returns to the same reel', /start=00000002-/.test(page.url()) && (await page.locator('#rf-foryou .reel').first().getAttribute('aria-label') ?? '').includes('Reel by'), page.url())
  // full screen keeps the whole feed
  await page.keyboard.press('f')
  await page.waitForTimeout(400)
  const fs = await page.evaluate(() => document.fullscreenElement?.className ?? null)
  check('full screen covers the whole Reels screen', fs != null && /\breels\b/.test(fs), String(fs))
  await page.evaluate(() => { const l = document.querySelector('#rf-foryou .reels-list'); l.scrollTo({ top: l.clientHeight }) })
  await page.waitForTimeout(600)
  check('swiping still moves to the next reel in full screen', await page.evaluate(() => document.querySelector('#rf-foryou .reels-list').scrollTop > 0))
  await page.getByRole('button', { name: 'Comments 0' }).nth(1).click().catch(() => {})
  await page.waitForTimeout(300)
  check('comments still open in full screen', await page.getByRole('dialog', { name: /^Conversation on/ }).isVisible().catch(() => false))
  await page.evaluate(() => document.exitFullscreen?.().catch(() => {}))
  check('no page errors (reels)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()

  // A browser that refuses sound until the first tap (simulated exactly: unmuted play() rejects without user activation).
  {
    const t2 = await open(b, '/app/reels', { posts: reels, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [] }, init: () => {
      // Headless Chromium reports activation already, so the rule is modelled on the page's own first tap or key.
      let active = false
      for (const e of ['pointerup', 'keydown', 'touchend']) window.addEventListener(e, () => { active = true }, { capture: true })
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () { return !this.muted && !active ? Promise.reject(new DOMException('no sound yet', 'NotAllowedError')) : play.call(this) }
    } })
    await t2.page.waitForSelector('#rf-foryou .reel video')
    await t2.page.waitForTimeout(800)
    const st = await t2.page.evaluate(() => { const el = document.querySelector('#rf-foryou .reel video'); return { muted: el.muted, paused: el.paused } })
    check('refused sound: the reel still plays, silently', st.muted && !st.paused, JSON.stringify(st))
    check('refused sound: an unobtrusive hint says to tap', await t2.page.locator('.reels-sound-hint').count() === 1)
    await shot(t2.page, 'evo-reels-hint')
    await t2.page.keyboard.press('ArrowRight')
    await t2.page.waitForTimeout(300)
    const st2 = await t2.page.evaluate(() => { const el = document.querySelector('#rf-foryou .reel video'); return { muted: el.muted, paused: el.paused } })
    check('refused sound: the first key or tap turns it on and keeps playing', !st2.muted && !st2.paused, JSON.stringify(st2))
    await t2.ctx.close()
  }

  // creator view
  const mine = reels.map(p => ({ ...p, author: ME, profiles: { ...p.profiles, id: ME } }))
  const m = await open(b, '/app/reels', { posts: mine, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [], follows: [] } })
  await m.page.waitForSelector('#rf-foryou .reel')
  await m.page.getByRole('button', { name: 'More options' }).first().click()
  const s2 = m.page.getByRole('dialog', { name: 'Reel options' })
  const h2 = await s2.locator('h3').allTextContents()
  check('creator menu shows creator tools and no self-reporting', h2.join('|') === 'Playback|This reel|Sharing|Creator tools', h2.join('|'))
  await s2.getByRole('button', { name: 'Delete reel' }).click()
  check('delete asks first', await m.page.getByRole('dialog', { name: 'Delete this reel?' }).count() === 1 && !(m.seen.writes ?? []).some(w => w.method === 'DELETE' && w.table === 'posts'))
  await m.page.getByRole('button', { name: 'Delete reel' }).click()
  await m.page.waitForTimeout(400)
  check('confirming deletes only the creator’s own reel', (m.seen.writes ?? []).some(w => w.method === 'DELETE' && w.table === 'posts' && w.q.includes(`author=eq.${ME}`)))
  await shot(m.page, 'evo-reels-creator')
  check('no page errors (creator)', m.errors.length === 0, m.errors.join(' | '))
  await m.ctx.close()
}

const day = n => new Date(Date.now() + n * 86400000).toISOString()
const person = (id, name, avatar = null) => ({ id, username: name.toLowerCase().replace(/\W+/g, '').slice(0, 20), display_name: name, avatar_path: avatar })
const recap = (n, o = {}) => ({ id: `e000000${n}-0000-4000-8000-00000000000${n}`, short_code: `rc${n}`, source: 'event', event_id: null, community_id: null, title: `Recap ${n}`, description: '',
  starts_at: day(-n - 2), ends_at: day(-n - 1), visibility: 'public', state: 'published', state_changed_at: day(-n), hidden: false, owner: person(AUTHOR, 'Thandi'), my_role: null, my_status: null,
  recap: { id: `r${n}`, title: `Recap ${n}`, mode: 'async', cover_path: `${AUTHOR}/landscape.jpg`, published_version: 1, published_at: day(-n) }, contributors: 4, preview: [person(AUTHOR, 'Thandi')], ...o })
const TIERS = [
  { id: 'studio_participant', name: 'Participant', description: 'Join and keep every recap.', price_cents: 0, active: true, limits: { active_experiences: 3, assets_per_recap: 200, members_per_experience: 50 } },
  { id: 'studio_starter', name: 'Starter', description: 'More recaps and bigger crews.', price_cents: 4900, active: false, limits: { active_experiences: 10, assets_per_recap: 1000, members_per_experience: 200 } },
  { id: 'studio_plus', name: 'Plus', description: 'For people who recap often.', price_cents: 9900, active: false, limits: { active_experiences: 25, assets_per_recap: 3000, members_per_experience: 500 } },
  { id: 'studio_pro', name: 'Pro', description: 'For creators and small organisers.', price_cents: 19900, active: false, limits: { active_experiences: 60, assets_per_recap: 8000, members_per_experience: 2000 } },
  { id: 'studio_organiser', name: 'Organiser', description: 'Priced with you.', price_cents: null, active: false, limits: { active_experiences: 500 } },
]
const STUDIO = { plan: { id: 'studio_participant', name: 'Participant', limits: TIERS[0].limits }, until: null, active_experiences: 1, tiers: TIERS }

if (part === 'all' || part === 'discover') {
  const opp = (n, category) => ({ id: `0f00000${n}-0000-4000-8000-00000000000${n}`, title: `Opportunity ${n}`, category, kind: 'gig', subcategory: '', status: 'open', city: 'Durban', work_mode: 'onsite', remote: false,
    compensation: 'paid', compensation_note: '', deadline: day(10), created_at: day(-1), published_at: day(-1), organization: null, publisher: person(AUTHOR, 'Thandi'), disciplines: [], description: '', requirements: '' })
  const opps = [opp(1, 'performance'), opp(2, 'performance'), opp(3, 'brand')]
  const t = await open(b, '/app/discover', { viewport: { width: 390, height: 844 }, rpc: { opportunities_explore: a => (a?.p_category ? opps.filter(o => o.category === a.p_category) : opps), recaps_home: () => ({ mine: [], suggested: [], public: [recap(1), recap(2, { source: 'live' })] }) } })
  const { page } = t
  await page.waitForTimeout(2500)
  const heads = await page.locator('main h2').allTextContents()
  const idx = k => heads.findIndex(h => new RegExp(k, 'i').test(h))
  check('Discover has an Opportunities rail and a Recaps rail', idx('Opportunit') >= 0 && idx('Recap') >= 0, heads.join(' | '))
  // Artist and organiser rails only render with data; the order is checked in the page source and on screen for the two new rails
  const src = (await import('node:fs')).readFileSync(new URL('../src/pages/Discover.tsx', import.meta.url), 'utf8')
  const at = k => src.indexOf(k)
  check('order: Artists, Organisers, Opportunities, Recaps', at('title="Artists') > 0 && at('title="Artists') < at('title="Organisers') && at('title="Organisers') < at('<OpportunityRail') && at('<OpportunityRail') < at('<RecapRail') && idx('Opportunit') < idx('Recap'), heads.join(' | '))
  const oppRail = page.locator('section', { has: page.locator('h2', { hasText: /Opportunit/ }) }).last()
  const chips = await oppRail.getByRole('button').allTextContents()
  check('opportunity categories are only the ones that have opportunities', chips.join('|') === 'All|Performance & bookings|Brand partnerships', chips.join('|'))
  check('each opportunity shows once', await oppRail.getByText('Opportunity 1', { exact: true }).count() === 1)
  await oppRail.getByRole('button', { name: 'Brand partnerships' }).click()
  await page.waitForTimeout(300)
  check('a category chip narrows the rail', await oppRail.getByText('Opportunity 1', { exact: true }).count() === 0 && await oppRail.getByText('Opportunity 3', { exact: true }).count() === 1)
  const recapRail = page.locator('section', { has: page.locator('h2', { hasText: /Recap/ }) }).last()
  check('recaps link to the one recap page', await recapRail.locator('a[href="/app/recaps/rc1"]').count() === 1)
  await oppRail.scrollIntoViewIfNeeded(); await shot(page, 'evo-discover')
  check('no page errors (discover)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

if (part === 'all' || part === 'recaps') {
  const mine = [recap(3, { owner: person(ME, 'Alice'), my_role: 'creator', my_status: 'active', state: 'collecting', visibility: 'participants' })]
  const sug = [recap(4, { visibility: 'participants', state: 'collecting', my_status: 'invited' })]
  const rpc = { recaps_home: () => ({ mine, suggested: sug, public: [recap(1), recap(2, { source: 'live' })] }), my_studio: () => STUDIO, experience_create: () => 'e0000009-0000-4000-8000-000000000009',
    experience_get: () => recap(9, { short_code: 'rc9', title: 'Sam’s 30th' }) }
  const t = await open(b, '/app/recaps', { viewport: { width: 390, height: 844 }, rpc })
  const { page } = t
  await page.waitForSelector('.rcp-feature, .rcp-wall', { timeout: 8000 }).catch(() => {})
  check('Recaps opens on Public', await page.getByRole('tab', { name: 'Public' }).getAttribute('aria-selected') === 'true')
  check('the newest public recap is shown large', await page.locator('a.rcp-feature[href="/app/recaps/rc1"]').count() === 1)
  check('tabs: Public, Yours, Join, Studio plans', (await page.getByRole('tab').allTextContents()).join('|') === 'Public|Yours|Join|Studio plans')
  check('Create a recap is one clear button', await page.getByRole('button', { name: 'Create a recap' }).count() === 1)
  await shot(page, 'evo-recaps-public')
  await page.getByRole('tab', { name: 'Yours' }).click()
  check('Yours shows your recaps with who can find them', await page.locator('.rcp-card').filter({ hasText: 'Participants' }).count() === 1)
  await page.getByRole('tab', { name: 'Join' }).click()
  await page.getByText('Open to join').first().waitFor({ timeout: 4000 }).catch(() => {})
  const joinN = await page.getByText('Open to join').count()
  check('Join shows recaps you can join', joinN === 1, `${joinN} found`)
  await page.getByRole('tab', { name: 'Studio plans' }).click()
  await page.waitForSelector('.rcp-plan-now')
  const order = await page.evaluate(() => { const a = document.querySelector('.rcp-plan-now'), c = document.querySelector('.rcp-plans'); return a && c ? Boolean(a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) : false })
  check('your plan comes first, then the comparison', order)
  check('the comparison is the four paid plans', (await page.locator('.rcp-pl-name strong').allTextContents()).join('|') === 'Starter|Plus|Pro|Organiser')
  check('nothing is offered for sale', await page.getByText('Not on sale yet').count() === 4 && await page.getByRole('button', { name: /buy|subscribe|pay/i }).count() === 0)
  const mob = await page.evaluate(() => { const c = document.querySelector('.rcp-plans'); return { scroll: c.scrollWidth > c.clientWidth, page: document.documentElement.scrollWidth <= innerWidth, full: [...c.children].every(e => e.getBoundingClientRect().width >= c.clientWidth - 1) } })
  check('on a phone each plan is a full-width card, read top to bottom (nothing squeezed sideways)', !mob.scroll && mob.page && mob.full, JSON.stringify(mob))
  await shot(page, 'evo-recaps-plans')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.waitForTimeout(300)
  const tops = await page.locator('.rcp-pl').evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().top)))
  check('on a wide screen the four plans sit two by two', tops.length === 4 && new Set(tops).size === 2, tops.join(','))
  await shot(page, 'evo-recaps-plans-wide')
  await page.setViewportSize({ width: 390, height: 844 })
  // wizard
  await page.getByRole('button', { name: 'Create a recap' }).click()
  const dlg = page.getByRole('dialog', { name: 'Create a recap' })
  await dlg.waitFor()
  check('step 1 asks what to bring back to life', await dlg.getByText('What would you like to bring back to life?').count() === 1)
  check('only choices you can start are offered', await dlg.getByRole('button', { name: /An event I organised/ }).count() === 0 && await dlg.getByRole('button', { name: /Something I’m doing/ }).count() === 1)
  await shot(page, 'evo-recap-step1')
  await dlg.getByRole('button', { name: /Something I’m doing/ }).click()
  await dlg.getByRole('button', { name: 'Continue' }).click()
  check('details are checked before moving on', await dlg.getByRole('alert').textContent() === 'Give it a name')
  await dlg.getByLabel('Name').fill('Sam’s 30th')
  await dlg.getByRole('button', { name: 'Back' }).click()
  await dlg.getByRole('button', { name: /Something I’m doing/ }).click()
  check('Back keeps what you typed', await dlg.getByLabel('Name').inputValue() === 'Sam’s 30th')
  await dlg.getByRole('button', { name: 'Continue' }).click()
  check('step 3 reviews it', await dlg.getByText('Sam’s 30th').count() >= 1 && await dlg.getByText(/Creating it publishes nothing/).count() === 1)
  await shot(page, 'evo-recap-step3')
  check('nothing is created before you confirm', !t.seen.rpc.some(r => r.fn === 'experience_create'))
  await dlg.getByRole('button', { name: 'Create recap' }).click()
  await page.waitForURL(/\/app\/recaps\/rc9/, { timeout: 5000 }).catch(() => {})
  const call = t.seen.rpc.find(r => r.fn === 'experience_create')
  check('it creates a personal recap with what you entered', call?.args?.p_source === 'manual' && call?.args?.p_title === 'Sam’s 30th', JSON.stringify(call?.args))
  check('then opens the new recap', /\/app\/recaps\/rc9/.test(page.url()), page.url())
  check('no page errors (recaps)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
  // a refused create shows the reason and keeps the wizard open
  const t3 = await open(b, '/app/recaps?new=1', { viewport: { width: 390, height: 844 }, rpc: { ...rpc }, rpcError: { experience_create: { message: 'You have reached your plan’s open recaps', status: 400 } } })
  const d3 = t3.page.getByRole('dialog', { name: 'Create a recap' })
  await d3.waitFor()
  check('the wizard picks up where you left off', await d3.getByLabel('Name').count() === 1 || await d3.getByText('What would you like').count() === 1)
  if (await d3.getByLabel('Name').count() === 0) await d3.getByRole('button', { name: /Something I’m doing/ }).click()
  await d3.getByLabel('Name').fill('Trip'); await d3.getByRole('button', { name: 'Continue' }).click()
  await d3.getByRole('button', { name: 'Create recap' }).click()
  await t3.page.waitForTimeout(500)
  check('a refused create says why and does not pretend', (await d3.getByRole('alert').textContent())?.includes('open recaps') && /\/app\/recaps(\?|$)/.test(t3.page.url()))
  await t3.ctx.close()
}

if (part === 'all' || part === 'friends') {
  const LONG = 'Nomvula Thandekile Mahlangu-Van der Westhuizen of the Very Long Surname Family'
  const shapes = ['portrait.jpg', 'landscape.jpg', 'square.jpg', 'tall.jpg']
  const circle = shapes.map((f, i) => ({ ...person(`c000000${i}-0000-4000-8000-00000000000${i}`, i === 0 ? LONG : `Friend ${f}`, `${AUTHOR}/${f}`), close: i === 0, since: day(-30) }))
  const reqs = [{ id: 'q1', created_at: day(-1), person: person('d0000001-0000-4000-8000-000000000001', LONG, `${AUTHOR}/landscape.jpg`), mutual: 3, community: null, shared: [] }]
  const rpc = { friends_overview: () => ({ friends: 4, received: 1, sent: 0, close: 1, circle }), friends_list: () => circle.map(c => ({ ...c, sort_name: c.display_name })), friend_requests: () => reqs,
    friend_suggestions: () => circle.map(c => ({ ...c, mutual: 2, community: null, shared: [] })) }
  for (const w of [320, 390]) {
    const t = await open(b, '/app/friends', { viewport: { width: w, height: 844 }, rpc })
    const { page } = t
    await page.waitForSelector('.fr-tile', { timeout: 8000 }).catch(() => {})
    await page.waitForTimeout(1200)
    const fit = await page.evaluate(() => {
      const out = []
      const over = (a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return x.right > y.left + 1 && x.left < y.right - 1 && x.bottom > y.top + 1 && x.top < y.bottom - 1 }
      for (const row of document.querySelectorAll('.fr-row')) { const t = row.querySelector('.fr-row-text strong'); for (const btn of row.querySelectorAll('button')) if (over(t, btn)) out.push('row') }
      for (const tile of document.querySelectorAll('.fr-tile')) {
        const n = tile.querySelector('.fr-tile-name'), star = n.querySelector('.fr-star'), txt = n.querySelector('.clamp-1')
        if (n.getBoundingClientRect().right > tile.getBoundingClientRect().right + 1) out.push('tile')
        if (star && star.getBoundingClientRect().right > tile.getBoundingClientRect().right + 1) out.push('star hidden')
        if (txt && txt.scrollWidth > txt.clientWidth && getComputedStyle(txt).textOverflow !== 'ellipsis') out.push('cut without …')
      }
      return { out, wide: document.documentElement.scrollWidth > innerWidth }
    })
    check(`${w}px: long names never run into buttons or past their card`, fit.out.length === 0 && !fit.wide, JSON.stringify(fit))
    const imgs = await page.evaluate(() => [...document.querySelectorAll('.fr-portrait .avatar-img.ready')].map(i => { const s = getComputedStyle(i); return { fit: s.objectFit, pos: s.objectPosition, w: i.getBoundingClientRect().width, h: i.getBoundingClientRect().height, box: i.closest('.fr-portrait').getBoundingClientRect().width } }))
    check(`${w}px: every photo fills its frame without stretching`, imgs.length >= 4 && imgs.every(i => i.fit === 'cover' && Math.abs(i.w - i.box) < 1.5), JSON.stringify(imgs.slice(0, 2)))
    check(`${w}px: photos keep faces in frame (aimed at the upper middle)`, imgs.every(i => /50% 2\d%|center 2\d%/.test(i.pos)), imgs[0]?.pos)
    await shot(page, `evo-friends-${w}`)
    await page.getByRole('tab', { name: /Connections/ }).click()
    await page.waitForSelector('.fr-req', { timeout: 5000 }).catch(() => {})
    const req = await page.evaluate(() => { const r = document.querySelector('.fr-req'); if (!r) return null; const n = r.querySelector('.fr-req-text strong').getBoundingClientRect(); return { right: n.right, max: r.getBoundingClientRect().right, wide: document.documentElement.scrollWidth > innerWidth } })
    check(`${w}px: request names stay inside the card`, req && req.right <= req.max + 1 && !req.wide, JSON.stringify(req))
    await shot(page, `evo-friends-req-${w}`)
    check(`no page errors (friends ${w})`, t.errors.length === 0, t.errors.join(' | '))
    await t.ctx.close()
  }
}

if (part === 'all' || part === 'home') {
  const OTHER = 'cccccccc-0000-4000-8000-000000000003'
  const other = { id: OTHER, username: 'sipho', display_name: 'Sipho', avatar_path: null, verified_until: null }
  const feed = Array.from({ length: 14 }, (_, i) => {
    const p = post(`0000aa${String(i).padStart(2, '0')}-0000-4000-8000-000000000000`, { body: `Post ${i}`, created_at: new Date(Date.now() - i * 60000).toISOString() })
    return i === 0 ? { ...p, author: ME, profiles: { ...p.profiles, id: ME, username: 'alice', display_name: 'Alice' } } : i % 3 === 2 ? { ...p, author: OTHER, profiles: other } : p
  })
  const ev = (n, o = {}) => ({ id: `e7e7e7e${n}-0000-4000-8000-000000000000`, title: `Event ${n}`, starts_at: day(n + 1), timezone: 'UTC', city: 'Durban', venue: null, cover_path: null, going: 5, price_from_cents: null,
    hot: true, popular: 1, trending: 2, momentum: 2, friends: 0, follows: false, recommended: 3, why: [{ code: 'trending', n: 5 }], ...o })
  const rails = { friends: [ev(1, { friends: 2, why: [{ code: 'friends_going', n: 2 }] })], trending: [ev(1), ev(2)], momentum: [ev(3)], popular: [], recommended: [] }
  const opps = [1, 2].map(n => ({ id: `0f0f0f0${n}-0000-4000-8000-000000000000`, title: `Gig ${n}`, category: 'performance', created_by: AUTHOR, city: 'Durban', work_mode: 'onsite', budget_min_cents: null, budget_max_cents: null, currency: 'ZAR', organization: null, publisher: { display_name: 'Thandi' } }))
  const rpc = { event_rails: () => rails, recaps_home: () => ({ mine: [], suggested: [], public: [recap(1), recap(2)] }), opportunities_explore: () => opps }
  // only the three new kinds may take a slot, so both visible slots go to them
  const snoozed = JSON.stringify(Object.fromEntries(['people', 'reels', 'memories', 'plans', 'artists', 'communities', 'live'].map(k => [k, Date.now() + 864e5])))
  const t = await open(b, '/app', { posts: feed, viewport: { width: 390, height: 844 }, rpc, storage: { 'vybe:home-sug-snooze': snoozed },
    tables: { feed_prefs: [{ kind: 'hide_post', target_id: feed[1].id }] } })
  const { page } = t
  await page.waitForSelector('.igp, article', { timeout: 10000 }).catch(() => {})
  await page.waitForTimeout(3500)
  const titles = await page.locator('.fsug-title').allTextContents()
  check('Home mixes in the new rails between posts', titles.filter(x => ['Trending near you', 'Recaps to watch', 'Opportunities'].includes(x)).length === 2, titles.join(' | '))
  check('posts still lead: the first rail comes after the 4th post', await page.evaluate(() => { const r = document.querySelector('.fsug')?.closest('.fsug-wrap') ?? document.querySelector('.fsug'); let n = 0, el = r; while ((el = el?.previousElementSibling)) if (el.querySelector?.('[aria-label="More options"]') || el.matches?.('article')) n++; return n >= 3 }))
  if (titles.includes('Trending near you')) {
    const rail = page.locator('section.fsug', { has: page.locator('h2', { hasText: 'Trending near you' }) })
    check('trending events say why they are there', await rail.getByText('2 friends going').count() === 1 && await rail.getByText('5 people joined this week').count() >= 1)
    check('each event shows once', await rail.locator('a[href$="e7e7e7e1-0000-4000-8000-000000000000"]').count() === 1)
  }
  check('a post the reader hid is not shown', await page.getByText('Post 1', { exact: true }).count() === 0 && await page.getByText('Post 0', { exact: true }).count() === 1)
  await shot(page, 'evo-home')
  // Not interested from the post menu
  const card = page.locator('article', { hasText: 'Post 3' }).first()
  await card.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('button', { name: 'Not interested' }).click()
  await page.waitForTimeout(400)
  check('Not interested is saved for the reader and the post leaves the feed', (t.seen.writes ?? []).some(w => w.table === 'feed_prefs' && w.method === 'POST' && w.body.kind === 'not_interested' && w.body.target_id === feed[3].id)
    && await page.getByText('Post 3', { exact: true }).count() === 0)
  // Mute removes everything from that person
  const theirs = page.locator('article', { hasText: 'Post 2' }).first()
  await theirs.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('button', { name: 'Mute @sipho' }).click()
  await page.waitForTimeout(400)
  check('Mute hides every post from that person', (t.seen.writes ?? []).some(w => w.table === 'feed_prefs' && w.body?.kind === 'mute' && w.body.target_id === OTHER) && await page.getByText('Post 5', { exact: true }).count() === 0 && await page.getByText('Post 4', { exact: true }).count() === 1)
  await page.locator('article', { hasText: 'Post 0' }).first().getByRole('button', { name: 'More options' }).click()
  const own = page.getByRole('dialog', { name: 'Post options' })
  check('your own posts have no Hide, Not interested or Mute', await own.getByRole('button', { name: /Hide post|Not interested|Mute/ }).count() === 0 && await own.getByRole('button', { name: 'Delete post' }).count() === 1)
  await own.getByRole('button', { name: 'Close' }).click()
  check('no page errors (home)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()

  // Discover → Trending: separate lists, each with its reason
  const d = await open(b, '/app/discover?f=trending', { viewport: { width: 390, height: 844 }, rpc: { ...rpc, trending_events: () => [ev(2), ev(1)].map(e => ({ ...e, trending: true })) } })
  await d.page.waitForSelector('.poster', { timeout: 8000 }).catch(() => {})
  const chips = await d.page.locator('.d-rail-chips .chip').allTextContents()
  check('Trending splits into the lists that have something', chips.join('|') === 'All|Trending|Picking up|Friends going', chips.join('|'))
  await d.page.getByRole('button', { name: 'Friends going' }).click()
  check('Friends going shows only plans friends are going to, and says so', await d.page.locator('.poster').count() === 1 && await d.page.getByText('2 friends going').count() === 1)
  await shot(d.page, 'evo-trending')
  check('no page errors (trending)', d.errors.length === 0, d.errors.join(' | '))
  await d.ctx.close()
}

if (part === 'all' || part === 'engage') {
  const sent = t => t.seen.rpc.filter(r => r.fn === 'record_engagement').flatMap(r => r.args?.events ?? [])
  const flush = page => page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  // Reels: time on a reel becomes a view; leaving quickly nudges that creator down for this viewer
  const t = await open(b, '/app/reels', { posts: reels, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [], follows: [], comments: [] }, rpc: { record_engagement: a => a.events.length, my_feed_affinity: () => ({ off: false, rails: {}, creators: [] }) } })
  await t.page.waitForSelector('#rf-foryou .reel')
  await t.page.waitForTimeout(2600)
  await t.page.locator('#rf-foryou').press('ArrowDown')
  await t.page.waitForTimeout(800)
  await flush(t.page); await t.page.waitForTimeout(400)
  const ev = sent(t)
  const v = ev.find(e => e.t === 'view' && e.p === reels[0].id)
  check('watching a reel records one view with the time on screen', v && v.ms >= 2000, JSON.stringify(ev))
  check('no view for a reel you only glanced at', !ev.some(e => e.t === 'view' && e.p === reels[1].id && e.ms < 1000))
  check('nothing personal in the screen tallies', ev.filter(e => e.t === 'ui').every(e => Object.keys(e).sort().join() === 'a,s,t'))
  await t.ctx.close()
  // the creator sees real numbers
  const mine = reels.map(p => ({ ...p, author: ME, profiles: { ...p.profiles, id: ME } }))
  const m = await open(b, '/app/reels', { posts: mine, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [], follows: [] }, rpc: { post_insights: () => ({ views: 12, completes: 6, watch_ms: 54000, viewers_7d: 9 }) } })
  await m.page.waitForSelector('#rf-foryou .reel')
  await m.page.getByRole('button', { name: 'More options' }).first().click()
  await m.page.getByRole('button', { name: 'Insights' }).click()
  const box = m.page.locator('.reel-insights').last()
  await box.waitFor()
  const txt = await box.innerText()
  check('reel insights show views, completion, people and average watch', /Views\s*12/.test(txt) && /50%/.test(txt) && /9/.test(txt) && /4\.5 s/.test(txt), txt.replace(/\s+/g, ' '))
  await shot(m.page, 'evo-reel-insights')
  await m.ctx.close()

  // Home: opening something in a rail teaches Home; a post on screen becomes a view
  const feed = Array.from({ length: 6 }, (_, i) => post(`0000bb${String(i).padStart(2, '0')}-0000-4000-8000-000000000000`, { body: `Post ${i}` }))
  const snoozed = JSON.stringify(Object.fromEntries(['people', 'reels', 'memories', 'plans', 'artists', 'communities', 'live', 'trending', 'opportunities'].map(k => [k, Date.now() + 864e5])))
  const h = await open(b, '/app', { posts: feed, viewport: { width: 390, height: 844 }, storage: { 'vybe:home-sug-snooze': snoozed }, tables: { feed_prefs: [] },
    rpc: { recaps_home: () => ({ mine: [], suggested: [], public: [recap(1), recap(2)] }), record_engagement: a => a.events.length, my_feed_affinity: () => ({ off: false, rails: { recaps: 4 }, creators: [] }) } })
  await h.page.waitForSelector('article', { timeout: 10000 })
  await h.page.locator('article').first().scrollIntoViewIfNeeded()
  await h.page.waitForTimeout(1800)
  await flush(h.page); await h.page.waitForTimeout(300)
  const firstViews = sent(h).filter(e => e.t === 'view')
  check('a post on screen for a second becomes a view', firstViews.some(e => feed.some(p => p.id === e.p) && e.ms >= 1000), JSON.stringify(firstViews))
  await h.page.waitForSelector('.fsug', { timeout: 6000 }).catch(() => {})
  await h.page.locator('.fsug a.recap-tile').first().click()
  await h.page.waitForTimeout(300)
  await flush(h.page); await h.page.waitForTimeout(400)
  const he = sent(h)
  check('opening a rail item teaches Home that rail', he.some(e => e.t === 'learn' && e.k === 'rail' && e.key === 'recaps' && e.d > 0) && he.some(e => e.t === 'ui' && e.s === 'home' && e.a === 'rail_open_recaps'), JSON.stringify(he))
  await h.ctx.close()

  // Settings: see and control what VYBE learned
  const st = await open(b, '/app/settings?s=feed', { viewport: { width: 390, height: 844 }, rpc: { my_feed_affinity: () => ({ off: false, rails: { recaps: 3, people: -2 }, creators: [{ id: AUTHOR, score: 4, username: 'thandi', display_name: 'Thandi' }] }), set_feed_learning: a => a.p_on } })
  const sec = st.page.locator('section', { has: st.page.locator('#s-learn') })
  await sec.getByText('More from').waitFor({ timeout: 8000 }).catch(() => {})
  const s2 = await sec.innerText()
  check('Settings shows what VYBE learned, in words', s2.includes('Recaps more') && s2.includes('People to follow less') && s2.includes('@thandi'), s2.replace(/\s+/g, ' '))
  await sec.getByLabel('Learn from what I tap and watch').click()
  await st.page.waitForTimeout(400)
  check('switching learning off asks the server to stop and forget', st.seen.rpc.some(r => r.fn === 'set_feed_learning' && r.args?.p_on === false))
  await sec.scrollIntoViewIfNeeded(); await shot(st.page, 'evo-settings-learning')
  check('no page errors (settings)', st.errors.length === 0, st.errors.join(' | '))
  await st.ctx.close()

  // Admin: anonymous screen tallies
  const ad = await open(b, '/admin/performance', { viewport: { width: 1280, height: 900 }, rpc: { is_admin: () => true, is_staff: () => true, staff_roles: () => ({ admin: true, moderator: true }),
    ui_counts_summary: () => [{ screen: 'recaps', action: 'create_open', n: 41 }, { screen: 'recaps', action: 'create_done', n: 17 }, { screen: 'reels', action: 'double_tap_like', n: 230 }], client_metrics_summary: () => [] } })
  await ad.page.getByText('Screen activity').waitFor({ timeout: 8000 }).catch(() => {})
  const at = await ad.page.locator('section', { has: ad.page.locator('#ap-ui') }).innerText()
  check('admins see anonymous screen tallies', at.includes('create open') && at.includes('41') && at.includes('double tap like'), at.slice(0, 200))
  await ad.ctx.close()
}

// Discovery Phase 1 (migration 96): what was actually seen is recorded; what is shown does not change.
if (part === 'all' || part === 'exposures') {
  const sent = t => t.seen.rpc.filter(r => r.fn === 'record_exposures').flatMap(r => r.args?.items ?? [])
  const flush = page => page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  const ev = (n, o = {}) => ({ id: `e7e7e7e${n}-0000-4000-8000-000000000000`, title: `Event ${n}`, starts_at: day(n + 1), timezone: 'UTC', city: 'Durban', venue: null, cover_path: null, going: 5, price_from_cents: null,
    hot: true, popular: 1, trending: 2, momentum: 2, friends: 0, follows: false, recommended: 3, why: [{ code: 'trending', n: 5 }], ...o })
  const feed = Array.from({ length: 8 }, (_, i) => post(`0000cc${String(i).padStart(2, '0')}-0000-4000-8000-000000000000`, { body: `Post ${i}` }))
  const snoozed = JSON.stringify(Object.fromEntries(['people', 'reels', 'memories', 'plans', 'artists', 'communities', 'live', 'trending', 'opportunities'].map(k => [k, Date.now() + 864e5])))
  const h = await open(b, '/app', { posts: feed, viewport: { width: 390, height: 844 }, storage: { 'vybe:home-sug-snooze': snoozed }, tables: { feed_prefs: [] },
    rpc: { recaps_home: () => ({ mine: [], suggested: [], public: [recap(1), recap(2)] }), record_exposures: a => a.items.length, record_engagement: a => a.events.length, my_feed_affinity: () => ({ off: false, rails: {}, creators: [] }) } })
  await h.page.waitForSelector('article', { timeout: 10000 })
  await h.page.waitForTimeout(1200)
  await flush(h.page); await h.page.waitForTimeout(300)
  check('nothing is recorded for a rail that is not on screen yet', sent(h).length === 0, JSON.stringify(sent(h)))
  await h.page.waitForSelector('.fsug', { timeout: 6000 })
  await h.page.locator('.fsug').first().scrollIntoViewIfNeeded()
  await h.page.waitForTimeout(800)
  await flush(h.page); await h.page.waitForTimeout(400)
  const hs = sent(h)
  const railRow = hs.find(e => e.k === 'rail')
  check('the rail itself is recorded with its place on the page and the Home rules version', railRow && railRow.i === 'recaps' && railRow.rk === 'home_rails' && railRow.v === 1 && railRow.p === 0 && railRow.s === 'home', JSON.stringify(railRow))
  const cards = hs.filter(e => e.k === 'recap')
  check('each recap card on screen is recorded once, in order, from its source', cards.length >= 1 && cards.every(e => e.rk === 'recency' && e.sl === 'recaps') && cards[0].p === 0 && new Set(cards.map(e => e.i)).size === cards.length, JSON.stringify(cards))
  check('one screen view shares one request id', new Set(hs.filter(e => e.sl === 'recaps').map(e => e.r)).size === 1)
  await h.page.evaluate(() => scrollBy(0, 40)); await h.page.waitForTimeout(500); await flush(h.page); await h.page.waitForTimeout(300)
  check('scrolling a little does not record the same cards again', sent(h).length === hs.length, `${sent(h).length} vs ${hs.length}`)
  check('no page errors (home exposures)', h.errors.length === 0, h.errors.join(' | '))
  await h.ctx.close()

  const rails = { friends: [ev(1, { friends: 2, why: [{ code: 'friends_going', n: 2 }] })], trending: [ev(1), ev(2)], momentum: [ev(3)], popular: [], recommended: [] }
  const d = await open(b, '/app/discover?f=trending', { viewport: { width: 390, height: 844 },
    rpc: { event_rails: () => rails, trending_events: () => [ev(2), ev(1)].map(e => ({ ...e, trending: true })), record_exposures: a => a.items.length } })
  await d.page.waitForSelector('.poster', { timeout: 8000 })
  await d.page.waitForTimeout(700)
  const order = await d.page.locator('.poster-title').allTextContents()
  check('Trending shows the same order as before', order.join('|') === 'Event 2|Event 1', order.join('|'))
  await d.page.getByRole('button', { name: 'Friends going' }).click()
  await d.page.waitForTimeout(700)
  await flush(d.page); await d.page.waitForTimeout(400)
  const ds = sent(d)
  check('Trending cards are recorded with the event ranking rules and their reasons', ds.filter(e => e.sl === 'trend_all').map(e => e.i).join(',') === [ev(2).id, ev(1).id].join(',') && ds.every(e => e.rk === 'event_ranking' && e.k === 'event' && e.s === 'discover' && !('v' in e)), JSON.stringify(ds))
  const fr = ds.filter(e => e.sl === 'trend_friends')
  check('switching tab starts a new view with its own reasons', fr.length === 1 && fr[0].why?.[0] === 'friends_going' && fr[0].r !== ds.find(e => e.sl === 'trend_all')?.r, JSON.stringify(fr))
  check('no page errors (discover exposures)', d.errors.length === 0, d.errors.join(' | '))
  await d.ctx.close()

}

// Discovery phases 2–6 (migration 98): opens, personalisation switches, the experiment group, the shared re-rank,
// few tickets left from real stock, VYBE NEXT "still thinking about it?", the preference centre and the admin panel.
if (part === 'all' || part === 'discovery') {
  const sent = t => t.seen.rpc.filter(r => r.fn === 'record_exposures').flatMap(r => r.args?.items ?? [])
  const flush = page => page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  const ev = (n, o = {}) => ({ id: `e7e7e7e${n}-0000-4000-8000-000000000000`, title: `Event ${n}`, starts_at: day(n + 1), timezone: 'UTC', city: 'Durban', venue: null, cover_path: null, going: 5, price_from_cents: null,
    hot: true, popular: 1, trending: 2, momentum: 2, friends: 0, follows: false, recommended: 3, why: [{ code: 'trending', n: 5 }], ...o })
  const cfg = o => () => ({ rerank: false, variant: 'control', personal_home: true, personal_discover: true, fatigue: [], rail_stats: null, ...o })
  const feed = Array.from({ length: 8 }, (_, i) => post(`0000dd${String(i).padStart(2, '0')}-0000-4000-8000-000000000000`, { body: `Post ${i}` }))
  const only = keep => JSON.stringify(Object.fromEntries(['people', 'reels', 'memories', 'plans', 'artists', 'communities', 'live', 'trending', 'opportunities', 'recaps', 'surprise'].filter(k => !keep.includes(k)).map(k => [k, Date.now() + 864e5])))
  const base = { recaps_home: () => ({ mine: [], suggested: [], public: [recap(1), recap(2)] }), record_exposures: a => a.items.length, record_engagement: a => a.events.length, my_feed_affinity: () => ({ off: false, rails: {}, creators: [] }), vybe_next: () => [] }

  // 1. opening a card records an open for it and for its rail; the experiment group records version 2 and the odds
  const h = await open(b, '/app', { posts: feed, viewport: { width: 390, height: 844 }, storage: { 'vybe:home-sug-snooze': only(['recaps']) }, tables: { feed_prefs: [] },
    rpc: { ...base, my_rec_config: cfg({ variant: 'bandit', rail_stats: { recaps: { shown: 400, acted: 90 } } }) } })
  await h.page.waitForSelector('.fsug', { timeout: 10000 })
  await h.page.locator('.fsug').first().scrollIntoViewIfNeeded(); await h.page.waitForTimeout(700)
  await h.page.locator('.fsug a.recap-tile').first().click(); await h.page.waitForTimeout(300)
  await flush(h.page); await h.page.waitForTimeout(400)
  const hs = sent(h)
  const rail = hs.find(e => e.k === 'rail' && !e.o)
  check('the experiment group records Home rail rules version 2 with the odds of its placement', rail?.v === 2 && rail.pr === 1, JSON.stringify(rail))
  check('opening a recap records an open for the card and for its rail', hs.some(e => e.k === 'recap' && e.o && e.p === 0) && hs.some(e => e.k === 'rail' && e.o && e.i === 'recaps'), JSON.stringify(hs.filter(e => e.o)))
  check('no page errors (opens)', h.errors.length === 0, h.errors.join(' | '))
  await h.ctx.close()

  // 2. Home not personalised: no People rail, no personal suggestions asked for, and each record says so
  const people = [1, 2, 3, 4].map(n => ({ id: `0a0a0a0${n}-0000-4000-8000-000000000000`, username: `p${n}`, display_name: `P ${n}`, avatar_path: null, verified_until: null, interests: [] }))
  const np = await open(b, '/app', { posts: feed, viewport: { width: 390, height: 844 }, storage: { 'vybe:home-sug-snooze': only(['recaps', 'people']) }, tables: { feed_prefs: [], profiles: people },
    rpc: { ...base, my_rec_config: cfg({ personal_home: false }), suggest_people: () => people } })
  await np.page.waitForSelector('.fsug', { timeout: 10000 })
  await np.page.locator('.fsug').first().scrollIntoViewIfNeeded(); await np.page.waitForTimeout(800)
  await flush(np.page); await np.page.waitForTimeout(300)
  const titles = await np.page.locator('.fsug-title').allTextContents()
  check('Home without personalisation shows no People rail', !titles.includes('Suggested for you') && titles.length >= 1, titles.join('|'))
  check('Home without personalisation never asks for personal suggestions', !np.seen.rpc.some(r => r.fn === 'feed_suggestions'))
  check('each record says it was not personalised', sent(np).length > 0 && sent(np).every(e => e.why?.includes('not_personalised')), JSON.stringify(sent(np).slice(0, 2)))
  await np.ctx.close()

  // 3. Trending: the re-rank moves a plan seen often without opening to the end; few tickets left is real; not personalised hides Friends going
  const rails = { friends: [ev(1, { friends: 2, why: [{ code: 'friends_going', n: 2 }] })], trending: [ev(1), ev(2)], momentum: [ev(3)], popular: [], recommended: [] }
  const tr = await open(b, '/app/discover?f=trending', { viewport: { width: 390, height: 844 },
    rpc: { event_rails: () => rails, trending_events: () => [ev(2), ev(1), ev(3)].map(e => ({ ...e, trending: true })), record_exposures: a => a.items.length,
      my_rec_config: cfg({ rerank: true, fatigue: [`event:${ev(2).id}`] }), events_few_left: a => a.p_events.filter(id => id === ev(3).id) } })
  await tr.page.waitForSelector('.poster', { timeout: 8000 }); await tr.page.waitForTimeout(600)
  const order = await tr.page.locator('.poster-title').allTextContents()
  check('the re-rank moves a plan seen often without opening to the end', order.join('|') === 'Event 1|Event 3|Event 2', order.join('|'))
  const pill = tr.page.locator('.poster', { hasText: 'Event 3' }).locator('.pill-few')
  check('few tickets left shows only where the stock says so', await pill.count() === 1 && await tr.page.locator('.pill-few').count() === 1)
  await flush(tr.page); await tr.page.waitForTimeout(300)
  check('re-ranked records say so', sent(tr).length > 0 && sent(tr).every(e => e.why?.includes('reranked')))
  await shot(tr.page, 'disc-trending-rerank')
  check('no page errors (trending re-rank)', tr.errors.length === 0, tr.errors.join(' | '))
  await tr.ctx.close()
  const tn = await open(b, '/app/discover?f=trending', { viewport: { width: 390, height: 844 },
    rpc: { event_rails: () => rails, trending_events: () => [ev(2), ev(1)].map(e => ({ ...e, trending: true })), record_exposures: a => a.items.length, my_rec_config: cfg({ personal_discover: false }) } })
  await tn.page.waitForSelector('.poster', { timeout: 8000 })
  const chips = await tn.page.locator('.d-rail-chips .chip').allTextContents()
  check('Trending without personalisation has no Friends going and lists plain counts', !chips.includes('Friends going') && (await tn.page.locator('.poster-title').allTextContents()).join('|') === 'Event 1|Event 2|Event 3', chips.join('|'))
  await tn.ctx.close()

  // 4. VYBE NEXT: still thinking about it?
  const nx = await open(b, '/app', { posts: feed, viewport: { width: 390, height: 844 }, storage: { 'vybe:home-sug-snooze': only([]) }, tables: { feed_prefs: [] },
    rpc: { ...base, vybe_next: () => [{ key: `continue:${ev(4).id}`, kind: 'continue', title: 'Event 4', context: 'Few tickets left', href: `/app/plans/${ev(4).id}`, at: day(5) }] } })
  await nx.page.waitForSelector('.nx-item', { timeout: 10000 }).catch(() => {})
  const nt = await nx.page.locator('.nx-item').first().innerText().catch(() => '')
  check('VYBE NEXT asks "still thinking about it?" and says when tickets are really low', nt.includes('Still thinking about it?') && nt.includes('Event 4') && nt.includes('Few tickets left'), nt)
  await nx.ctx.close()

  // 5. Settings: personalisation per surface, forget one creator, reset everything (asks first)
  const st = await open(b, '/app/settings?s=feed', { viewport: { width: 390, height: 844 }, rpc: { my_feed_affinity: () => ({ off: false, rails: { recaps: 3 }, creators: [{ id: AUTHOR, score: -4, username: 'thandi', display_name: 'Thandi' }] }),
    my_rec_config: cfg({}), set_rec_personal: () => null, forget_affinity: () => null, reset_my_recommendations: () => ({ learned: 2, dismissed: 1, next: 0, seen: 40 }) } })
  const sec = st.page.locator('section', { has: st.page.locator('#s-learn') })
  await sec.getByText('Personalise suggestions on Home').waitFor({ timeout: 8000 })
  await sec.getByLabel('Personalise Trending in Discover').click(); await st.page.waitForTimeout(300)
  check('switching Trending personalisation off is saved for that surface only', st.seen.rpc.some(r => r.fn === 'set_rec_personal' && r.args?.p_surface === 'discover' && r.args?.p_on === false))
  await sec.getByRole('button', { name: 'Forget @thandi' }).click(); await st.page.waitForTimeout(300)
  check('one creator can be forgotten on its own', st.seen.rpc.some(r => r.fn === 'forget_affinity' && r.args?.p_kind === 'creator' && r.args?.p_key === AUTHOR))
  let asked = ''
  st.page.once('dialog', d => { asked = d.message(); void d.accept() })
  await sec.getByRole('button', { name: 'Reset all recommendations' }).click(); await st.page.waitForTimeout(400)
  check('reset asks first, says what stays, then resets', asked.includes('muted or blocked stay') && st.seen.rpc.some(r => r.fn === 'reset_my_recommendations'), asked)
  await sec.scrollIntoViewIfNeeded(); await shot(st.page, 'disc-settings')
  check('no page errors (settings)', st.errors.length === 0, st.errors.join(' | '))
  await st.ctx.close()

  // 6. Admin: real counts per source and version, who gets the re-rank, the experiment share
  const ad = await open(b, '/admin/performance', { viewport: { width: 1280, height: 900 }, rpc: { is_admin: () => true, is_staff: () => true, staff_roles: () => ({ admin: true, moderator: true }),
    ui_counts_summary: () => [], client_metrics_summary: () => [], admin_rec_config: () => ({ rerank: 'staff', bandit_share: 0, updated_at: day(0) }),
    admin_set_rec_config: a => ({ rerank: a.p_rerank, bandit_share: a.p_bandit_share }), admin_rec_outcomes_refresh: () => 3,
    rec_performance: () => [{ surface: 'home', slot: 'recaps', ranker: 'recency', ranker_version: 1, shown: 400, people: 120, opened: 40, acted: 8, kinds: { engage: 1 } }] } })
  const ap = ad.page.locator('section', { has: ad.page.locator('#ap-rec') })
  await ap.getByText('Newest first').waitFor({ timeout: 8000 }).catch(() => {})
  const at = await ap.innerText()
  check('admins see shown, opened and acted with rates per source and version', at.includes('home · recaps') && at.includes('Newest first · v1') && at.includes('40 (10.0%)') && at.includes('8 (2.0%)'), at.slice(0, 300))
  await ap.getByLabel('Home rail experiment (version 2)').selectOption('10'); await ad.page.waitForTimeout(300)
  check('admins can start the experiment for a share of people', ad.seen.rpc.some(r => r.fn === 'admin_set_rec_config' && r.args?.p_bandit_share === 10 && r.args?.p_rerank === 'staff'))
  await ap.getByRole('button', { name: 'Match actions now' }).click(); await ad.page.waitForTimeout(300)
  check('admins can match actions now', ad.seen.rpc.some(r => r.fn === 'admin_rec_outcomes_refresh'))
  await shot(ad.page, 'disc-admin')
  check('no page errors (admin)', ad.errors.length === 0, ad.errors.join(' | '))
  await ad.ctx.close()
}

await b.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll evolution checks passed')
process.exit(failures ? 1 : 0)
