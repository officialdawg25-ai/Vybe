// Checks VYBE Intelligence "Writing help" (Phase 2) against a MOCKED backend: the button appears once there is text, the
// sheet shows the real allowance (with saved credit), a suggestion replaces the draft only on "Use this", "Keep mine"
// leaves it alone, the resting and switched-off states are honest, the Worker gets the member's token, and the admin
// page shows measured use and switches. No sideways scroll on a phone; axe finds nothing.
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { open } from './media-harness.mjs'

const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')
const scan = async page => { await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))), new Promise(r => setTimeout(r, 3000))])); await page.evaluate(axe); return (await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] }))).violations.map(x => `${x.id} ${x.nodes[0].html.slice(0, 80)}`) }
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null)
const AI = 'https://vybe-intelligence.officialdawg25.workers.dev/**'
const status = (o = {}) => ({ enabled: true, features: { expression: { enabled: true, cost: 19 } }, daily: 100, used_today: 24, saved: 120, saved_cap: 300, available: 196, resting: false, resets_at: new Date().toISOString(), ...o })

// 1. Composer: suggestion, use it, keep mine
{
  const { ctx, page, errors } = await open(browser, '/app/create', { rpc: { ai_status: () => status() } })
  const calls = []
  await ctx.route(AI, async route => {
    const r = route.request()
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
    calls.push({ auth: r.headers().authorization, body: JSON.parse(r.postData()) })
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ text: 'Braai at mine on Saturday. Come through!', neurons: 7, estimated: false }) })
  })
  const box = page.getByRole('textbox', { name: "What's on your mind?" })
  await box.waitFor()
  check('no writing help on an empty draft', await page.getByRole('button', { name: 'Writing help' }).count() === 0)
  await box.fill('we doing a braai saturday at mine come thru')
  await page.getByRole('button', { name: 'Writing help' }).click()
  await page.getByText(/About 10 left today \(including 120 saved from earlier days\)/).waitFor()
  check('the sheet shows the real allowance with saved help', true)
  await shot(page, 'ai-sheet')
  const a11y = await scan(page)
  check('sheet: axe finds nothing', a11y.length === 0, a11y.join('; '))
  await page.getByRole('button', { name: 'Make it clearer' }).click()
  await page.getByText('Braai at mine on Saturday. Come through!').waitFor()
  check('the Worker got the member token, the draft and the action', calls.length === 1 && /^Bearer /.test(calls[0].auth) && calls[0].body.text === 'we doing a braai saturday at mine come thru' && calls[0].body.action === 'clearer' && calls[0].body.context === 'post' && calls[0].body.idem.length >= 8)
  check('the draft is unchanged until "Use this"', (await box.inputValue()) === 'we doing a braai saturday at mine come thru')
  await shot(page, 'ai-suggestion')
  await page.getByRole('button', { name: 'Keep mine' }).click()
  check('"Keep mine" keeps the draft', (await box.inputValue()) === 'we doing a braai saturday at mine come thru')
  await page.getByRole('button', { name: 'Fix spelling & grammar' }).click()
  await page.getByRole('button', { name: 'Use this' }).click()
  check('"Use this" replaces the draft', (await box.inputValue()) === 'Braai at mine on Saturday. Come through!')
  check('no sideways scroll', await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0)
  check('no page errors', errors.length === 0, errors.join('; '))
  await ctx.close()
}

// 2. Resting, refused and switched-off states
{
  const { ctx, page } = await open(browser, '/app/create', { rpc: { ai_status: () => status({ resting: true }) } })
  await page.getByRole('textbox', { name: "What's on your mind?" }).fill('hello')
  await page.getByRole('button', { name: 'Writing help' }).click()
  await page.getByText(/resting until midnight UTC/).waitFor()
  check('resting: says so and the actions are disabled', await page.getByRole('button', { name: 'Rewrite' }).isDisabled())
  await shot(page, 'ai-resting')
  await ctx.close()
}
{
  const { ctx, page } = await open(browser, '/app/create', { rpc: { ai_status: () => status({ available: 4 }) } })
  await ctx.route(AI, route => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
    : route.fulfill({ status: 429, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ error: 'allowance', message: 'You’ve used today’s writing help. Unused help is saved for later days.' }) }))
  await page.getByRole('textbox', { name: "What's on your mind?" }).fill('hello')
  await page.getByRole('button', { name: 'Writing help' }).click()
  await page.getByRole('button', { name: 'Rewrite' }).click()
  await page.getByRole('alert').filter({ hasText: 'used today’s writing help' }).waitFor()
  check('a refused request shows the Worker’s message and no suggestion', await page.getByRole('button', { name: 'Use this' }).count() === 0)
  await ctx.close()
}
{
  const { ctx, page } = await open(browser, '/app/create', { rpc: { ai_status: () => status({ enabled: false }) } })
  await page.getByRole('textbox', { name: "What's on your mind?" }).fill('hello')
  await page.getByRole('button', { name: 'Writing help' }).click()
  await page.getByText('Writing help is switched off right now.').waitFor()
  check('switched off: says so and offers no actions', await page.getByRole('button', { name: 'Rewrite' }).count() === 0)
  await ctx.close()
}

// 3. Admin page
{
  const overview = { settings: { enabled: true, daily_cap: 7000, reserve: 3000, free_daily: 100, rollover_max_days: 3, per_minute: 6, updated_at: new Date().toISOString() },
    today: { day: '2026-12-09', used: 1234, held: 19, requests: 150, refused: 2 }, days: [{ day: '2026-12-09', used: 1234, held: 19, requests: 150, refused: 2 }],
    features: [{ key: 'expression', label: 'Writing help', model: 'glm-4.7-flash', enabled: true, pool: 'member', ceiling: 19, today_requests: 150, today_neurons: 1234, avg_neurons: 8.2 }],
    models: [{ id: 'glm-4.7-flash', cf_name: '@cf/zai-org/glm-4.7-flash', kind: 'text', neurons_in_per_m: 5500, neurons_out_per_m: 36400, zero_retention: true, enabled: true, note: null }],
    members_today: 40, blocked: 0, failures: [] }
  const { page, seen } = await open(browser, '/admin/intelligence', { viewport: { width: 1280, height: 900 }, rpc: { is_admin: () => true, is_staff: () => true, ai_admin_overview: () => overview, ai_admin_switch: () => null, ai_admin_set: () => null, ai_admin_bank: () => ({ balance: 17500, held: 0, max: 100000, neurons_per_credit: 10, closed_through: '2026-12-08', days: [{ day: '2026-12-08', deposited: 7500, spent: 8, spent_plans: 8 }], by_feature: { expression: 8 } }), staff_roles: () => ({ admin: true, moderator: true }) } })
  await page.getByText(/1,234 Neurons used/).waitFor({ timeout: 8000 }).catch(() => {})
  const ok = await page.getByText(/1,234 Neurons used/).count() > 0
  check('admin: today’s measured use', ok)
  if (ok) {
    await shot(page, 'ai-admin')
    await page.getByRole('button', { name: 'Switch off' }).first().click()
    await page.waitForTimeout(300)
    check('admin: a switch calls ai_admin_switch', seen.rpc.some(r => r.fn === 'ai_admin_switch' && r.args.p_id === 'expression' && r.args.p_enabled === false))
    check('admin: the credit bank shows its balance and the no-carry-over rule', await page.getByText(/1,750 credits banked/).count() === 1 && await page.getByText(/Cloudflare doesn’t carry unused Neurons over/).count() === 1)
    await page.getByLabel("Members' daily cap (Neurons)").fill('8000')
    check('admin: cap + reserve over 10,000 cannot be saved', await page.getByRole('button', { name: 'Save budget' }).isDisabled())
  }
}

// 4. Phases 3–7: drafts are shown first and used only on tap; triage labels; Discover matching batches
const aiRoute = async (ctx, reply) => {
  const calls = []
  await ctx.route(AI, async route => {
    const r = route.request()
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
    const body = JSON.parse(r.postData())
    calls.push({ path: new URL(r.url()).pathname, auth: r.headers().authorization, body })
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(reply(new URL(r.url()).pathname, body)) })
  })
  return calls
}
const allFeatures = { expression: { enabled: true, cost: 19 }, opportunity_assist: { enabled: true, cost: 25 }, report_triage: { enabled: true, cost: 5 } }
{
  const { ctx, page, errors } = await open(browser, '/app/discover/opportunities?tab=publish', { rpc: { ai_status: () => status({ features: allFeatures }) } })
  const calls = await aiRoute(ctx, () => ({ value: 'Wedding photographer wanted in Durban.\n\nWhat you’ll do\nShoot the ceremony.', neurons: 9 }))
  const next = page.getByRole('button', { name: 'Next', exact: true })
  await next.waitFor({ timeout: 8000 }).catch(() => {})
  if (await next.count()) await next.click()
  const btn = page.getByRole('button', { name: 'Structure from notes' })
  await btn.waitFor({ timeout: 8000 }).catch(() => {})
  check('opportunity: the brief helper is offered', await btn.count() === 1)
  if (await btn.count()) {
    await btn.click()
    const draftBtn = page.getByRole('button', { name: 'Draft it' })
    check('opportunity: needs notes first', await draftBtn.isDisabled())
    await page.getByLabel('Your notes').fill('need wedding photog durban 14 feb paid')
    await draftBtn.click()
    await page.getByRole('button', { name: 'Use this' }).waitFor({ timeout: 5000 }).catch(() => {})
    check('opportunity: the Worker got the task and notes only', calls.length === 1 && calls[0].path === '/v1/assist' && calls[0].body.task === 'opportunity_brief' && calls[0].body.notes === 'need wedding photog durban 14 feb paid' && /^Bearer /.test(calls[0].auth))
    const desc = page.locator('#pb-d')
    check('opportunity: description unchanged until "Use this"', (await desc.inputValue()) === '')
    const a11y = await scan(page)
    check('draft sheet: axe finds nothing', a11y.length === 0, a11y.join('; '))
    await shot(page, 'ai-assist-brief')
    await page.getByRole('button', { name: 'Use this' }).click()
    check('opportunity: "Use this" fills the description', (await desc.inputValue()).startsWith('Wedding photographer wanted in Durban.'))
  }
  check('opportunity: no page errors', errors.length === 0, errors.join('; '))
  await ctx.close()
}
{
  const rid = '11111111-2222-4333-8444-555555555555'
  const { ctx, page } = await open(browser, '/admin', { viewport: { width: 1280, height: 900 }, rpc: { is_admin: () => true, is_staff: () => true, staff_roles: () => ({ admin: true, moderator: true }) },
    tables: { reports: [{ id: rid, entity_type: 'post', entity_id: rid, reason: 'Selling followers', status: 'submitted', created_at: new Date().toISOString() }], report_triage: [] } })
  const calls = await aiRoute(ctx, () => ({ value: { label: 'spam', priority: 'low' }, neurons: 3 }))
  await page.getByRole('tab', { name: 'Reports', exact: true }).click({ timeout: 8000 })
  const btn = page.getByRole('button', { name: 'Label with AI' })
  await btn.waitFor({ timeout: 8000 }).catch(() => {})
  check('moderation: "Label with AI" is offered', await btn.count() === 1)
  if (await btn.count()) {
    await btn.click()
    await page.getByText(/AI: spam · low/).waitFor({ timeout: 5000 }).catch(() => {})
    check('moderation: the label shows as a suggestion', await page.getByText(/AI: spam · low/).count() === 1 && calls[0]?.body.task === 'report_triage' && calls[0]?.body.id === rid)
    check('moderation: nothing was decided for the moderator', await page.getByRole('button', { name: 'Dismiss' }).count() === 1)
  }
  await ctx.close()
}
{
  const overview = { settings: { enabled: true, daily_cap: 7000, reserve: 3000, free_daily: 100, rollover_max_days: 3, per_minute: 6, updated_at: new Date().toISOString() },
    today: { day: '2026-12-09', used: 0, held: 0, requests: 0, refused: 0 }, days: [], features: [], models: [], members_today: 0, blocked: 0, failures: [] }
  const { ctx, page } = await open(browser, '/admin/intelligence', { viewport: { width: 1280, height: 900 }, rpc: { is_admin: () => true, is_staff: () => true, ai_admin_overview: () => overview, ai_admin_bank: () => null, staff_roles: () => ({ admin: true, moderator: true }) } })
  const calls = await aiRoute(ctx, () => ({ stored: 16, left: 4, done: 16 }))
  const btn = page.getByRole('button', { name: 'Update Discover matching' })
  await btn.waitFor({ timeout: 8000 }).catch(() => {})
  check('admin: Discover matching button', await btn.count() === 1)
  if (await btn.count()) {
    await btn.click()
    await page.getByText(/16 matched · 4 waiting/).waitFor({ timeout: 5000 }).catch(() => {})
    check('admin: one batch shows real counts', await page.getByText(/16 matched · 4 waiting/).count() === 1 && calls[0]?.path === '/v1/embed')
  }
  await ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll intelligence checks passed')
process.exit(failures ? 1 : 0)
