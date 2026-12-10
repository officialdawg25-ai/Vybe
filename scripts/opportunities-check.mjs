// Checks Discover → Opportunities against a MOCKED backend (scripts/media-harness.mjs): the entry sits in Discover (not the
// main navigation), Explore lists and filters, verification marks are the existing ones, the 7-step publisher sends the
// right record, applying and saving call the database, old Industry links redirect, and nothing overflows a phone screen.
import { chromium } from 'playwright'
import { open } from './media-harness.mjs'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: false }) : null)
const later = new Date(Date.now() + 10 * 864e5).toISOString(), now = new Date().toISOString()
const opp = (n, o = {}) => ({ id: `0000000${n}-0000-4000-8000-00000000000${n}`, organization_id: null, created_by: 'p', kind: 'gig', category: 'performance', subcategory: '',
  title: `Opportunity ${n}`, description: 'Play two sets on Friday night at our venue.', requirements: 'Own controller', disciplines: [], city: 'Cape Town', country_code: 'ZA',
  work_mode: 'onsite', remote: false, compensation: 'paid', compensation_note: 'Plus transport', budget_min_cents: 150000, budget_max_cents: 300000, currency: 'ZAR', openings: 1,
  deadline: later, starts_at: null, visibility: 'public', status: 'open', created_at: now, published_at: now, updated_at: now,
  organization: null, publisher: { id: 'p', username: 'thandi', display_name: 'Thandi', avatar_path: null, verified_until: later },
  saved: false, my_application: null, can_manage: false, application_counts: null, ...o })
const LIST = [opp(1), opp(2, { title: 'Brand ambassador', category: 'brand', kind: 'partnership', work_mode: 'remote', city: '', publisher: null,
  organization: { id: 'g', name: 'Acme Drinks', slug: 'acme', avatar_path: null, verified: true }, budget_min_cents: null, budget_max_cents: null })]
const rpc = {
  opportunities_explore: a => (a?.p_saved ? [LIST[0]] : a?.p_category === 'brand' ? [LIST[1]] : LIST),
  opportunity_get: a => LIST.find(o => o.id === a.p_id) ?? null,
  my_opportunities: () => [], opportunity_apply: () => 'app-1',
}
const NEW_ID = '00000009-0000-4000-8000-000000000009'
const tables = { opportunities: [{ id: NEW_ID }], organization_members: [{ role: 'owner', organizations: { id: 'g', name: 'Acme Drinks' } }] }
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

// 1. Discover: the band is there, the main navigation is unchanged
{
  const { page, ctx, errors } = await open(browser, '/app/discover', { rpc, tables })
  await page.waitForSelector('.opp-rail', { timeout: 15000 })
  const band = page.locator('section', { has: page.locator('.opp-rail') })
  check('Discover shows the Opportunities rail', await band.locator('.opp-tile-cta').count() === 1)
  await page.waitForSelector('.opp-rail .opp-tile:not(.opp-tile-cta)')
  check('rail lists the newest opportunities', (await page.locator('.opp-rail .opp-tile:not(.opp-tile-cta)').count()) === 2)
  check('rail shows the budget in rand', /R\s?1.500/.test(await page.locator('.opp-rail .opp-tile').filter({ hasText: 'Opportunity 1' }).innerText()))
  const navLinks = await page.locator('#bottomnav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
  check('main navigation has no Opportunities entry', !navLinks.some(h => h.includes('opportunit')), navLinks.join(' '))
  check('Discover has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'opp-discover')
  await band.getByRole('link', { name: 'See all' }).click()
  await page.waitForURL(/\/app\/discover\/opportunities$/)
  await page.waitForSelector('.opp-card')
  check('See all opens the hub inside Discover', (await page.locator('.opp-card').count()) === 2)
  check('Discover stays the active navigation item', (await page.locator('#bottomnav a.active, #bottomnav a[aria-current="page"]').first().getAttribute('href'))?.endsWith('/app/discover'))
  check('person publisher shows the existing VYBE Verified tick', await page.locator('.opp-card').first().locator('[aria-label^="VYBE Verified"]').isVisible())
  check('organisation shows its existing Verified by VYBE mark', await page.locator('.opp-card').nth(1).locator('[aria-label="Verified by VYBE"]').isVisible())
  check('hub has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'opp-explore')
  await page.getByRole('button', { name: 'Brand partnerships' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.opp-card').length === 1)
  check('category filter asks the database for that category', (await page.locator('.opp-card .t-name').innerText()) === 'Brand ambassador')
  await page.locator('.opp-card').first().getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(400)
  check('no page errors on Discover/Explore', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 2. One opportunity: details, apply, save, share link
{
  const { page, ctx, seen, errors } = await open(browser, `/app/discover/opportunities/${LIST[0].id}`, { rpc, tables })
  await page.waitForSelector('.opp-hero')
  check('detail shows pay range and location', /R\s?1.500.*R\s?3.000/.test(await page.locator('.opp-hero').innerText()) && (await page.locator('.opp-hero').innerText()).includes('Cape Town'))
  check('detail warns never to pay a fee to apply', (await page.locator('article').innerText()).includes('never pay a fee to apply'))
  await page.getByRole('button', { name: 'Save' }).first().click()
  await page.waitForTimeout(300)
  check('saving writes one opportunity_saves row', (seen.writes ?? []).some(w => w.table === 'opportunity_saves' && w.method === 'POST' && w.body?.opportunity_id === LIST[0].id))
  await page.getByRole('button', { name: 'Send application' }).click()
  await page.waitForTimeout(300)
  check('a too-short message is not sent', !seen.rpc.some(r => r.fn === 'opportunity_apply'))
  await page.fill('#ap-msg', 'I play Afro-house every weekend and own my controller.')
  await page.getByRole('button', { name: 'Send application' }).click()
  await page.waitForTimeout(500)
  const ap = seen.rpc.find(r => r.fn === 'opportunity_apply')
  check('applying calls opportunity_apply with the message', ap?.args?.p_opportunity === LIST[0].id && ap?.args?.p_message.startsWith('I play'))
  check('detail has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'opp-detail')
  check('no page errors on the detail page', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 3. Publish in 7 steps (as an organisation you manage)
{
  const { page, ctx, seen, errors } = await open(browser, '/app/discover/opportunities?tab=publish', { rpc, tables })
  await page.waitForSelector('.opp-steps')
  check('publisher has 7 steps', (await page.locator('.opp-steps li').count()) === 7)
  await page.getByRole('button', { name: 'Brand partnerships' }).click()
  check('kinds follow the category', (await page.locator('#pb-kind option').allInnerTexts()).join(',') === 'Partnership,Commission')
  await page.selectOption('#pb-as', 'g')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  check('an empty title stops at step 2', (await page.locator('.opp-steps button.on').innerText()).includes('Basics'))
  await page.fill('#pb-t', 'Summer brand ambassador')
  await page.fill('#pb-d', 'Post three reels a month featuring our drinks.')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('radio', { name: 'Remote' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await page.fill('#pb-min', '2000'); await page.fill('#pb-max', '1000')
  await page.getByRole('button', { name: 'Next' }).click()
  check('max below min stops at Pay', (await page.locator('.opp-steps button.on').innerText()).includes('Pay'))
  await page.fill('#pb-max', '5,000')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.fill('#pb-op', '3')
  await page.getByRole('button', { name: 'Next' }).click()
  const review = await page.locator('.opp-review').innerText()
  check('review shows publisher, pay and openings', review.includes('Acme Drinks') && /R\s?2.000.*R\s?5.000/.test(review) && review.includes('3'), review.replace(/\n/g, ' | '))
  await shot(page, 'opp-publish-review')
  check('publisher has no sideways scroll', (await overflow(page)) <= 0)
  await page.getByRole('button', { name: 'Publish' }).click()
  await page.waitForURL(/\/app\/discover\/opportunities\/0+9-/, { timeout: 5000 }).catch(() => {})
  const ins = (seen.writes ?? []).find(w => w.table.startsWith('opportunities') && w.method === 'POST')?.body
  check('publishing inserts one record with the right fields', ins && ins.organization_id === 'g' && ins.status === 'open' && ins.category === 'brand' && ins.kind === 'partnership'
    && ins.work_mode === 'remote' && ins.budget_min_cents === 200000 && ins.budget_max_cents === 500000 && ins.currency === 'ZAR' && ins.openings === 3 && !('created_by' in ins), JSON.stringify(ins))
  check('after publishing it opens the new opportunity', page.url().includes(NEW_ID))
  check('no page errors in the publisher', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 4. Old links and saved list
{
  const { page, ctx } = await open(browser, '/app/industry?tab=applications', { rpc, tables })
  await page.waitForURL(/opportunities\?tab=applications/, { timeout: 8000 }).catch(() => {})
  check('old Industry links land on the right tab', page.url().endsWith('/app/discover/opportunities?tab=applications'))
  await page.goto(page.url().replace('applications', 'saved'))
  await page.waitForSelector('.opp-card')
  check('Saved lists what you saved', (await page.locator('.opp-card').count()) === 1)
  await ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
