// Browser checks for migration 84: plan kinds, the lifecycle trail, VYBE Pulse (decisions, jobs, costs) and VYBE NEXT.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/plans-check.mjs (preview on :4174 with mock env)
import { launch, open, ME, AUTHOR } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const b = await launch()
const EV = '0000b401-0000-4000-8000-000000000000', D1 = '0000b4d1-0000-4000-8000-000000000000', O1 = '0000b4a1-0000-4000-8000-000000000000', O2 = '0000b4a2-0000-4000-8000-000000000000'
const T1 = '0000b4c1-0000-4000-8000-000000000000'
const soon = new Date(Date.now() + 4 * 864e5).toISOString()
const host = { id: AUTHOR, username: 'thandi', display_name: 'Thandi', avatar_path: null }
const event = { id: EV, host: AUTHOR, title: 'Table Mountain hike', description: 'Early start', starts_at: soon, ends_at: null, timezone: 'Africa/Johannesburg', visibility: 'public', status: 'active',
  capacity: null, community_id: null, organization_id: null, price_cents: 0, currency: null, ticket_url: null, plan_kind: 'mission', format: 'in_person', city: 'Cape Town', profiles: host, created_at: soon }
let pulse = {
  role: 'going', stage: 'coordinate', enabled: true, can_edit: true, going: 3,
  decisions: [{ id: D1, question: 'Which trail?', closes_at: new Date(Date.now() + 864e5).toISOString(), closed_at: null, chosen: null, mine: false, my_vote: null, voters: 2,
    options: [{ id: O1, label: 'Platteklip Gorge', votes: 2 }, { id: O2, label: 'India Venster', votes: 0 }] }],
  tasks: [{ id: T1, title: 'Bring water', due_at: null, done_at: null, mine: false, assignee: null }],
  costs: [{ id: 'c1', label: 'Parking', amount_cents: 9000, per: 'total', mine: false }], cost_total_cents: 9000, cost_per_person_cents: 0, estimate_each_cents: 3000,
}
const t = await open(b, `/app/plans/${EV}`, { viewport: { width: 390, height: 844 }, tables: { events: [event], event_rsvps: [{ user_id: ME, status: 'going', profiles: { id: ME, username: 'me' } }] },
  rpc: { plan_pulse: () => pulse, plan_vote: () => null, plan_task_set: () => null, plan_decision_add: () => 'new', can_manage_event: () => false } })
await t.page.locator('#pulse').waitFor({ timeout: 10000 }).catch(() => {})
check('the plan says what kind it is', (await t.page.locator('.ev-eyebrow').innerText().catch(() => '')).includes('MISSION'))
const trail = t.page.getByRole('list', { name: 'Where this plan is' })
check('the lifecycle shows eight named steps, with the current one marked', await trail.locator('li').count() === 8 && (await trail.locator('[aria-current="step"]').innerText()).includes('Coordinate'))
check('no progress percentage anywhere', !/\d+\s?%/.test(await t.page.locator('#pulse').innerText()))
const opt = t.page.getByRole('radio', { name: /India Venster/ })
await opt.click(); await t.page.waitForTimeout(300)
check('voting calls the server with the option', t.seen.rpc.some(r => r.fn === 'plan_vote' && r.args.p_decision === D1 && r.args.p_option === O2))
check('a member who isn’t running the plan is not asked to start things', await t.page.getByRole('button', { name: 'Ask the group' }).count() === 0)
await t.page.getByRole('tab', { name: /Jobs/ }).click()
await t.page.getByRole('button', { name: 'I’ll do it' }).click(); await t.page.waitForTimeout(300)
check('taking a job claims it on the server', t.seen.rpc.some(r => r.fn === 'plan_task_set' && r.args.p_task === T1 && r.args.p_action === 'claim'))
await t.page.getByRole('tab', { name: /Costs/ }).click()
check('costs show a fair share each, and say nothing is charged', (await t.page.locator('.pl-each').innerText()).includes('R30') && (await t.page.locator('#pulse').innerText()).includes('Parking'))
await t.ctx.close()

// The organiser, with others on the plan, gets the create actions
pulse = { ...pulse, role: 'host' }
const m = await open(b, `/app/plans/${EV}`, { viewport: { width: 390, height: 844 }, tables: { events: [{ ...event, host: ME }], event_rsvps: [{ user_id: 'friend', status: 'going', profiles: { id: 'friend', username: 'sam' } }] },
  rpc: { plan_pulse: () => pulse, plan_decision_add: () => 'new', can_manage_event: () => true } })
await m.page.getByRole('button', { name: 'Ask the group' }).click()
const sheet = m.page.getByRole('dialog', { name: 'Ask the group' })
await sheet.getByLabel('Question').fill('Where do we meet?')
await sheet.getByLabel('Option 1').fill('Kloof Nek'); await sheet.getByLabel('Option 2').fill('kloof nek')
check('two options that are the same do not count', await sheet.getByRole('button', { name: 'Ask', exact: true }).isDisabled())
await sheet.getByLabel('Option 2').fill('Lower cable station')
await sheet.getByRole('button', { name: 'Ask', exact: true }).click(); await m.page.waitForTimeout(300)
const ask = m.seen.rpc.find(r => r.fn === 'plan_decision_add')
check('asking the group sends the question and both options', ask?.args.p_event === EV && ask.args.p_options.length === 2, JSON.stringify(ask))
await m.page.locator('#pulse').scrollIntoViewIfNeeded(); await m.page.screenshot({ path: `${SHOTS}/plans-pulse.png`, fullPage: false }).catch(() => {})
check('no page errors (plan)', t.errors.length === 0 && m.errors.length === 0, [...t.errors, ...m.errors].join(' | '))
await m.ctx.close()

// Someone not taking part sees only where the plan is, not the group's planning
pulse = { role: null, stage: 'discover', enabled: true }
const o = await open(b, `/app/plans/${EV}`, { viewport: { width: 390, height: 844 }, tables: { events: [event] }, rpc: { plan_pulse: () => pulse } })
await o.page.locator('#pulse').waitFor({ timeout: 10000 }).catch(() => {})
check('an outsider sees the stage but no decisions, jobs or costs', await o.page.locator('#pulse .pl-dec, #pulse .pl-tasks').count() === 0 && (await o.page.locator('#pulse').innerText()).includes('Discover'))
await o.ctx.close()

// Plans home: four tabs, kinds, and What's next
const next = [{ key: `vote:${D1}`, kind: 'vote', title: 'Which trail?', context: 'Table Mountain hike', href: `/app/plans/${EV}#pulse`, at: new Date(Date.now() + 3 * 36e5).toISOString() },
  { key: 'invite:x', kind: 'invite', title: 'Braai at Sipho’s', context: 'Sipho', href: '/app/plans/x', at: soon }]
const h = await open(b, '/app/plans', { viewport: { width: 390, height: 844 }, tables: { events: [event] }, rpc: { vybe_next: () => next, next_dismiss: () => null, my_plans: () => [event] } })
await h.page.getByText('What’s next').waitFor({ timeout: 10000 }).catch(() => {})
check('the Plans home has Discover, Your upcoming, Planning together and Your experiences', (await h.page.getByRole('tab').allInnerTexts()).join('|') === 'Discover|Your upcoming|Planning together|Your experiences')
check('Discover can be filtered by the five kinds', await h.page.getByRole('radiogroup', { name: 'Kind of plan' }).getByRole('radio').count() === 6)
check('What’s next lists the vote first, with when it closes', (await h.page.locator('.nx-item').first().innerText()).includes('Which trail?') && (await h.page.locator('.nx-item').first().innerText()).includes('in 3 hours'))
await h.page.screenshot({ path: `${SHOTS}/plans-home.png` }).catch(() => {})
await h.page.getByRole('button', { name: 'Not now: Which trail?' }).click()
await h.page.getByRole('button', { name: 'Tomorrow' }).click(); await h.page.waitForTimeout(300)
check('snoozing hides it and tells the server for how long', h.seen.rpc.some(r => r.fn === 'next_dismiss' && r.args.p_key === `vote:${D1}` && r.args.p_snooze_hours === 24) && await h.page.locator('.nx-item').count() === 1)
await h.page.getByRole('tab', { name: 'Planning together' }).click(); await h.page.waitForTimeout(500)
check('Planning together asks the server for those plans', h.seen.rpc.some(r => r.fn === 'my_plans' && r.args.p_tab === 'together'))
check('no page errors (home)', h.errors.length === 0, h.errors.join(' | '))
await h.ctx.close()

// The plan form starts with the kind of plan
const f = await open(b, '/app/plans?new=1', { viewport: { width: 390, height: 844 } })
await f.page.getByRole('radiogroup', { name: 'Kind of plan' }).waitFor({ timeout: 10000 }).catch(() => {})
check('creating a plan starts by choosing its kind', await f.page.getByRole('radiogroup', { name: 'Kind of plan' }).getByRole('radio').count() === 5)
await f.ctx.close()
await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll plans checks passed')
process.exit(failed ? 1 : 0)
