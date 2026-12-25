// Profile keepsakes (recaps and time capsules), the Studio plans layout, the Go live and Schedule sheets (free, paid
// passes through stage_create) and the capsule-opened notification, against a MOCKED backend. Fits every width.
import { launch, open, me } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : null)
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)

const day = 86400e3, iso = ms => new Date(Date.now() + ms).toISOString()
const OTHER = 'cccccccc-0000-4000-8000-000000000003'
const prof = { id: OTHER, username: 'sipho', display_name: 'Sipho', bio: '', avatar_path: null, location: null, interests: [], dm_policy: 'everyone', cover_path: null, verified_until: null, follow_policy: 'everyone' }
const xp = (n, owner, title, state = 'published') => ({ id: `eeeeeeee-0000-4000-8000-00000000000${n}`, short_code: `abcdefghi${n}`, title, state, starts_at: iso(-n * 30 * day), visibility: 'public', owner, hidden_at: null, recaps: { cover_path: null, published_version: state === 'published' ? 1 : null } })
const capsules = [
  { id: 'aaaaaaaa-0000-4000-8000-0000000000c1', author: me.id, body: 'Ten years from now I run my own studio.', created_at: iso(-200 * day), release_at: iso(9 * 365 * day), visibility: 'public', profiles: me },
  { id: 'aaaaaaaa-0000-4000-8000-0000000000c2', author: me.id, body: 'Did we make it to Cape Town?', created_at: iso(-400 * day), release_at: iso(-2 * day), visibility: 'public', profiles: me },
]
const studio = {
  plan: { id: 'studio_participant', name: 'Participant', limits: { active_experiences: 2, assets_per_recap: 100, members_per_experience: 25, ai_credits: 0 } },
  until: null, active_experiences: 2,
  tiers: [
    { id: 'studio_participant', name: 'Participant', description: 'Join, contribute to, watch and keep every recap you are part of, free.', price_cents: 0, active: true, limits: { active_experiences: 2, assets_per_recap: 100, members_per_experience: 25, ai_credits: 0 } },
    { id: 'studio_starter', name: 'Starter', description: 'More recaps and bigger crews.', price_cents: 4900, active: true, limits: { active_experiences: 5, assets_per_recap: 1000, members_per_experience: 150, ai_credits: 50 } },
    { id: 'studio_plus', name: 'Plus', description: 'For people who recap often.', price_cents: 9900, active: true, limits: { active_experiences: 15, assets_per_recap: 3000, members_per_experience: 500, ai_credits: 200 } },
    { id: 'studio_pro', name: 'Pro', description: 'For creators and small organisers.', price_cents: 19900, active: false, limits: { active_experiences: 50, assets_per_recap: 10000, members_per_experience: 1000, ai_credits: 1000 } },
  ],
}

const browser = await launch()
/** Rails start folded: open each one, as a person would. */
const openRails = async page => { await page.locator('.rail-h button').first().waitFor({ timeout: 8000 }).catch(() => {}); await page.waitForTimeout(700); const shut = page.locator('.rail-h button[aria-expanded="false"]'); while (await shut.count()) await shut.first().click() }

// ---- your own profile: recaps you made and joined, sealed and opened capsules
{
  const t = await open(browser, `/app/u/${me.username}?w=recaps`, {
    posts: capsules,
    tables: { experiences: [xp(1, me.id, 'Rocking the Daisies'), xp(2, me.id, 'Kasi braai', 'collecting')], experience_members: [{ role: 'contributor', experiences: xp(3, OTHER, 'Sipho’s birthday') }, { role: 'creator', experiences: xp(1, me.id, 'Rocking the Daisies') }] },
  })
  await openRails(t.page)
  await t.page.locator('.ks-rail').waitFor({ timeout: 8000 }).catch(() => {})
  check('your profile shows the recaps you made and joined, once each', await t.page.locator('.ks-rail .ks-recap:not(.ks-new)').count() === 3)
  check('…made ones say Made, joined ones say In it', (await t.page.locator('.ks-recap-badge').allTextContents()).filter(x => x === 'Made').length === 2 && (await t.page.locator('.ks-recap-badge').allTextContents()).includes('In it'))
  check('…with a way to start another', await t.page.locator('.ks-new').getAttribute('href') === '/app/recaps?new=1')
  check('sealed capsule shows when it opens and how far along it is', (await t.page.locator('.ks-cap.sealed').textContent()).includes('Opens in 8 years') || (await t.page.locator('.ks-cap.sealed').textContent()).includes('Opens in 9 years'))
  check('…and the opened one shows what it said', (await t.page.locator('.ks-cap.open').textContent()).includes('Cape Town'))
  check('“Seal one” opens the composer with a capsule ready', await t.page.getByRole('link', { name: 'Seal one' }).getAttribute('href') === '/app/create?capsule=1')
  check('no horizontal overflow on your profile', !(await overflow(t.page)))
  await shot(t.page, 'keepsakes-own')
  check('no page errors', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// ---- someone else's profile: only opened capsules, only recaps the viewer may open
{
  const t = await open(browser, '/app/u/sipho?w=recaps', {
    profile: prof, rpc: { profile_world: () => ({ enabled: true, interests: [], shared: {}, can: {}, experiences: [
      { id: 'dddddddd-0000-4000-8000-000000000001', title: 'Road To Pens Down', starts_at: '2026-11-14T18:00:00Z', city: 'Pretoria', plan_kind: 'party', cover_path: null, recap: 'rc0000001' },
      { id: 'dddddddd-0000-4000-8000-000000000002', title: 'Braai', starts_at: '2026-10-25T12:00:00Z', city: 'Pretoria', plan_kind: 'experience', cover_path: null, recap: null },
      { id: 'dddddddd-0000-4000-8000-000000000003', title: 'Annual Graduation Party', starts_at: '2026-10-18T18:00:00Z', city: 'Johannesburg', plan_kind: 'party', cover_path: null, recap: null },
      { id: 'dddddddd-0000-4000-8000-000000000004', title: '247 Runner', starts_at: '2026-10-11T06:00:00Z', city: 'Pretoria', plan_kind: 'experience', cover_path: null, recap: null },
      { id: 'dddddddd-0000-4000-8000-000000000005', title: 'Sunset beach braai', starts_at: '2026-10-04T16:00:00Z', city: 'Durban', plan_kind: 'experience', cover_path: null, recap: null },
    ] }) },
    posts: capsules.map(c => ({ ...c, author: OTHER, profiles: prof })),
    tables: { experiences: [xp(4, OTHER, 'Sipho’s birthday')] },
  })
  await t.page.locator('.pw').waitFor({ timeout: 8000 }).catch(() => {})
  await openRails(t.page)
  check('a visitor sees the public recap', await t.page.locator('.ks-rail .ks-recap').count() === 1 && await t.page.locator('.ks-new').count() === 0)
  check('a visitor never sees a sealed capsule, only opened ones', await t.page.locator('.ks-cap.sealed').count() === 0 && await t.page.locator('.ks-cap.open').count() === 1)
  await t.page.locator('.wt-tabs').getByRole('tab', { name: 'Took part' }).click(); await t.page.waitForTimeout(500)
  await openRails(t.page)
  const facts = `${await t.page.locator('.rail', { hasText: 'Experiences' }).locator('.rail-h small').textContent()} · ${await t.page.locator('.wx-facts').textContent()}`
  check('experiences open with real facts: plans, towns, recaps and the span', /5 plans/.test(facts) && /3 towns/.test(facts) && /1 with a recap/.test(facts), facts)
  check('experiences are one sideways rail, latest first', await t.page.locator('.wx-rail .wx-card').count() === 5 && /Road To Pens Down/.test(await t.page.locator('.wx-card').first().textContent()))
  check('one with a recap opens the recap; the others open the plan', await t.page.locator('.wx-card').first().getAttribute('href') === '/app/recaps/rc0000001' && await t.page.locator('.wx-card', { hasText: 'Braai' }).first().getAttribute('href') === '/app/plans/dddddddd-0000-4000-8000-000000000002')
  await t.page.getByRole('group', { name: /experiences by town/ }).getByRole('button', { name: /Durban/ }).click(); await t.page.waitForTimeout(150)
  check('picking a town shows only what happened there', await t.page.locator('.wx-card').count() === 1 && /Sunset beach braai/.test(await t.page.locator('.wx-card').textContent()))
  await t.page.getByRole('group', { name: /experiences by town/ }).getByRole('button', { name: 'Everywhere' }).click()
  check('no horizontal overflow with experiences', !(await overflow(t.page)))
  await shot(t.page, 'experiences-visitor')
  check('…and cannot seal one for them', await t.page.getByRole('link', { name: 'Seal one' }).count() === 0)
  await t.ctx.close()
}

// ---- the composer opens with a capsule a year out
{
  const t = await open(browser, '/app/create?capsule=1')
  await t.page.locator('#cp-opens').waitFor({ timeout: 8000 }).catch(() => {})
  const v = await t.page.locator('#cp-opens').inputValue().catch(() => '')
  check('composer from “Seal one” starts a capsule about a year out', Boolean(v) && Math.abs(new Date(v).getTime() - Date.now() - 365 * day) < 2 * day, v)
  await t.ctx.close()
}

// ---- Studio plans: full-width cards that never squeeze
for (const [w, h] of [[320, 640], [360, 780], [390, 844], [768, 1024], [1280, 800]]) {
  const t = await open(browser, '/app/recaps?tab=plan', { viewport: { width: w, height: h }, rpc: { my_studio: () => studio, recaps_home: () => ({ mine: [], suggested: [], public: [] }) } })
  await t.page.locator('.rcp-pl').first().waitFor({ timeout: 8000 }).catch(() => {})
  const cards = await t.page.evaluate(() => [...document.querySelectorAll('.rcp-pl')].map(e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width } }))
  check(`${w}px: every plan card is fully on screen (no sideways scroller)`, cards.length === 3 && cards.every(c => c.l >= 0 && c.r <= w + 0.5), JSON.stringify(cards))
  check(`${w}px: cards are roomy (at least 260px wide)`, cards.every(c => c.w >= Math.min(260, w - 40)))
  check(`${w}px: no text spills out of a plan card`, await t.page.evaluate(() => [...document.querySelectorAll('.rcp-pl *')].every(e => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).overflowX !== 'visible' || e.clientWidth === 0)))
  check(`${w}px: no horizontal overflow`, !(await overflow(t.page)))
  if (w === 390) {
    check('the next plan up is suggested by rule, never as “most popular”', (await t.page.locator('.rcp-pl.next').textContent()).includes('Starter') && !(await t.page.locator('.rcp-plans').textContent()).toLowerCase().includes('popular'))
    check('each paid card shows what it adds over yours', (await t.page.locator('.rcp-pl.next em').allTextContents()).includes('10× yours'))
    check('your open recaps are full: it says how to free one', (await t.page.locator('.rcp-plan-now').textContent()).includes('Preserve a finished one'))
    check('a plan not on sale says so and has no buy button', (await t.page.locator('.rcp-pl', { hasText: 'Pro' }).textContent()).includes('Not on sale yet') && await t.page.locator('.rcp-pl', { hasText: 'Pro' }).locator('a.btn').count() === 0)
    check('Get Starter goes to the existing checkout', await t.page.getByRole('link', { name: 'Get Starter' }).getAttribute('href') === '/app/checkout/plan/studio/studio_starter')
    await shot(t.page, 'plans-390')
  }
  await t.ctx.close()
}

// ---- Go live: ideas, audience, more ways (schedule, sell passes) and a paid stage made with stage_create
{
  let made = null
  const t = await open(browser, '/app/live', {
    tables: { creator_profiles: [{ user_id: me.id, headline: 'DJ', about: '', open_to: [], visibility: 'public' }], events: [] },
    rpc: { my_commercial_terms: () => ({ plan: 'creator_free', rates: { stage_ticket: 1500 } }), stage_create: b => { made = b; return 'bbbbbbbb-0000-4000-8000-0000000000aa' } },
  })
  await t.page.getByRole('button', { name: /Go live now/ }).first().click()
  await t.page.locator('.gl').waitFor({ timeout: 6000 })
  check('Go live: title ideas, audience choice and the reach line are there', await t.page.locator('select.gl-ideas option').count() >= 7 && await t.page.getByRole('radio', { name: /Everyone/ }).count() === 1 && (await t.page.locator('.gl-reach').textContent()).includes('Every friend and follower'))
  await t.page.getByRole('radio', { name: /Friends only/ }).click()
  check('…friends only changes who is told', (await t.page.locator('.gl-reach').textContent()).startsWith(' Every friend gets'))
  check('…offers scheduling and selling passes', await t.page.getByRole('button', { name: /Schedule for later/ }).count() === 1 && await t.page.getByRole('button', { name: /Sell passes/ }).count() === 1)
  check('no horizontal overflow with the sheet open', !(await overflow(t.page)))
  await shot(t.page, 'golive-390')
  await t.page.getByRole('button', { name: /Sell passes/ }).click()
  await t.page.locator('.gl-paid').waitFor({ timeout: 5000 })
  check('Sell passes opens scheduling with Paid passes chosen', await t.page.getByRole('radio', { name: /Paid passes/ }).getAttribute('aria-checked') === 'true')
  await t.page.locator('.gl-paid p.t-meta').waitFor({ timeout: 5000 })
  check('…shows the real commission from the server', (await t.page.locator('.gl-paid').textContent()).includes('You keep 85%') && (await t.page.locator('.gl-paid').textContent()).includes('refunded'))
  await t.page.locator('#l-title').fill('Album launch, live')
  await t.page.getByRole('button', { name: 'Tomorrow 19:00' }).click()
  await t.page.getByRole('button', { name: 'R100' }).click()
  await shot(t.page, 'schedule-paid-390')
  await t.page.getByRole('button', { name: /Create paid stage/ }).click()
  await t.page.locator('.gl-done').waitFor({ timeout: 6000 }).catch(() => {})
  check('paid stage is made through stage_create with the chosen price and time', made?.p_price_cents === 10000 && made?.p_title === 'Album launch, live' && new Date(made?.p_when).getHours() === 19, JSON.stringify(made))
  check('…then share, calendar and sales are one tap away', await t.page.getByRole('button', { name: /Share the link/ }).count() === 1 && await t.page.getByRole('button', { name: /Add to calendar/ }).count() === 1 && await t.page.getByRole('link', { name: 'Open stage and sales' }).getAttribute('href') === '/app/stage/bbbbbbbb-0000-4000-8000-0000000000aa')
  await shot(t.page, 'schedule-done-390')
  const dl = t.page.waitForEvent('download', { timeout: 4000 }).catch(() => null)
  await t.page.getByRole('button', { name: /Add to calendar/ }).click()
  const f = await dl
  check('Add to calendar downloads an .ics file', Boolean(f) && f.suggestedFilename().endsWith('.ics'))
  check('no page errors', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// ---- Schedule (free) inserts the stream; paid without Creator HQ points there instead of failing
{
  const t = await open(browser, '/app/live', { tables: { live_streams: [{ id: 'bbbbbbbb-0000-4000-8000-0000000000bb' }], events: [] } })
  await t.page.getByRole('button', { name: 'Schedule', exact: true }).click()
  await t.page.locator('.gl-kinds').waitFor({ timeout: 6000 })
  check('plan ticket holders is only offered to people who run a plan', await t.page.getByRole('radio', { name: /Plan ticket holders/ }).count() === 0)
  await t.page.getByRole('radio', { name: /Paid passes/ }).click()
  await t.page.getByRole('link', { name: 'Set up Creator HQ' }).waitFor({ timeout: 5000 }).catch(() => {})
  check('paid without a Creator HQ page: a link to set it up and no dead button', await t.page.getByRole('link', { name: 'Set up Creator HQ' }).count() === 1 && await t.page.getByRole('button', { name: /Create paid stage/ }).isDisabled())
  await t.page.getByRole('radio', { name: /^Free/ }).click()
  await t.page.locator('.gl-foot .btn.primary').click()
  check('a stream needs a title', (await t.page.locator('.gl .error').textContent()).includes('title'))
  await t.page.locator('#l-title').fill('Sunday Q&A')
  await t.page.getByRole('button', { name: 'Saturday 18:00' }).click()
  await t.page.locator('.gl-foot .btn.primary').click()
  await t.page.locator('.gl-done').waitFor({ timeout: 6000 }).catch(() => {})
  const ins = (t.seen.writes ?? []).find(x => x.table === 'live_streams' && x.method === 'POST')
  check('free schedule inserts a live_streams row with the time', ins?.body?.title === 'Sunday Q&A' && Boolean(ins?.body?.scheduled_for) && !ins?.body?.access, JSON.stringify(ins))
  check('…and the done screen opens the stream', await t.page.getByRole('link', { name: 'Open the stream' }).getAttribute('href') === '/app/live/bbbbbbbb-0000-4000-8000-0000000000bb/host')
  await t.ctx.close()
}

// ---- Notifications: opened capsules are announced (the sweep runs) and read well
{
  const t = await open(browser, '/app/notifications', { tables: { notifications: [{ id: 'n1', type: 'capsule_opened', entity_type: 'post', entity_id: capsules[1].id, read_at: null, created_at: iso(-60e3), actor: null }, { id: 'n2', type: 'live_trending', entity_type: 'live', entity_id: 'bbbbbbbb-0000-4000-8000-0000000000cc', read_at: null, created_at: iso(-120e3), actor: { id: OTHER, username: 'sipho', display_name: 'Sipho', avatar_path: null } }] } })
  await t.page.locator('.item').first().waitFor({ timeout: 8000 }).catch(() => {})
  check('notifications run the capsule sweep', t.seen.rpc.some(x => x.fn === 'my_capsule_sweep'))
  const text = await t.page.locator('main').textContent()
  check('“your capsule opened” reads clearly and opens the post', /one you sealed has opened/i.test(text) && await t.page.locator(`a[href="/app/posts/${capsules[1].id}"]`).count() >= 1)
  check('“taking off” names the host and opens the live', text.includes('Sipho') && text.includes('taking off') && await t.page.locator('a[href="/app/live/bbbbbbbb-0000-4000-8000-0000000000cc"]').count() >= 1)
  await t.ctx.close()
}

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll live, recap and keepsake checks passed')
process.exit(failed ? 1 : 0)
