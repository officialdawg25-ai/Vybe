// Browser checks for Trust & Safety (migration 76) against the mocked Supabase in media-harness.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/safety-check.mjs (preview on :4174 with mock env)
import { launch, open, post, ME, me } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const shot = (page, n) => page.screenshot({ path: `${SHOTS}/${n}.png` }).catch(() => {})
const b = await launch()
const ADMIN = { is_admin: () => true, is_staff: () => true, staff_roles: () => ({ admin: true, moderator: true }) }

// 1. Your own post while it waits for its check: only you see it, with a note
{
  const mine = { ...post('0000cc01-0000-4000-8000-000000000000', { body: 'Just posted this' }), author: ME, profiles: { ...me, verified_until: null }, moderation_state: 'pending' }
  const other = post('0000cc02-0000-4000-8000-000000000000', { body: 'Someone else' })
  const t = await open(b, '/app', { posts: [mine, other], tables: { feed_prefs: [] } })
  await t.page.waitForSelector('article', { timeout: 10000 })
  const note = t.page.locator('article', { hasText: 'Just posted this' }).locator('.mod-note')
  check('your waiting post says it is being checked', (await note.innerText().catch(() => '')).includes('Checking'))
  check('other people’s posts have no note', await t.page.locator('article', { hasText: 'Someone else' }).locator('.mod-note').count() === 0)
  await shot(t.page, 'safety-pending-note')
  check('no page errors (home)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. Settings › Account status: see a decision, appeal it once
{
  const my = { restriction: null, pending: 1, restrictions: [{ id: 'r1', kind: 'warning', reason: 'spam', note: 'Please slow down', ends_at: null, lifted: false, at: new Date().toISOString() }],
    items: [{ decision: 'd1', entity_type: 'post', entity_id: '0000cc03-0000-4000-8000-000000000000', action: 'remove', reason: 'harassment', note: 'Targets a named person', auto: false, at: new Date().toISOString(), excerpt: 'you are all …', state: 'removed', can_appeal: true, appeal: null }] }
  const t = await open(b, '/app/settings#account-status', { rpc: { my_safety: () => my, mod_appeal: () => 'a1', my_feed_affinity: () => ({ off: false, rails: {}, creators: [] }) } })
  const sec = t.page.locator('#account-status')
  await sec.getByText('Removed').first().waitFor({ timeout: 8000 }).catch(() => {})
  const txt = await sec.innerText().catch(() => '')
  check('account status shows the decision, reason and note in words', txt.includes('Removed') && txt.includes('Bullying or harassment') && txt.includes('Targets a named person'), txt.replace(/\s+/g, ' ').slice(0, 300))
  check('a warning does not read as a restriction', txt.includes('good standing'))
  check('waiting posts are explained', txt.includes('being checked'))
  await sec.getByRole('button', { name: 'Appeal' }).click()
  const box = sec.getByLabel('Why should we look again?')
  await box.fill('short')
  check('an appeal needs a few words', await sec.getByRole('button', { name: 'Send appeal' }).isDisabled())
  await box.fill('It was a quote from a song, not aimed at anyone.')
  await sec.getByRole('button', { name: 'Send appeal' }).click()
  await t.page.waitForTimeout(400)
  const call = t.seen.rpc.find(r => r.fn === 'mod_appeal')
  check('the appeal is sent for that decision', call?.args?.p_decision === 'd1' && call.args.p_body.includes('song'), JSON.stringify(call))
  await sec.scrollIntoViewIfNeeded(); await shot(t.page, 'safety-account-status')
  check('no page errors (settings)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. Moderation centre: a case with its evidence, then a decision that needs a note
{
  const cs = [{ id: 'c1', entity_type: 'post', entity_id: '0000cc04-0000-4000-8000-000000000000', status: 'open', priority: 'high', reason: 'report', reports: 3, legal_hold: false, created_at: new Date().toISOString(),
    user: { id: 'u1', username: 'loud', display_name: 'Loud', restriction: null, past: 1 }, content: { text: 'offending words here', state: 'limited', media: [] },
    signals: [{ source: 'text', model: 'llama-guard-3-8b', verdict: 'review', categories: ['S10'], at: new Date().toISOString() }], report_reasons: ['Hate: slur in caption'], history: [{ action: 'limit', reason: 'many_reports', note: '', auto: true, at: new Date().toISOString() }] }]
  const t = await open(b, '/admin', { viewport: { width: 1280, height: 900 }, rpc: { ...ADMIN, mod_queue: a => (a.p_tab === 'appeals' ? [] : cs), mod_decide: () => ({ decision: 'd9', restriction: null }) } })
  await t.page.getByText('offending words here').waitFor({ timeout: 8000 }).catch(() => {})
  const card = t.page.locator('.mod-case').first()
  const txt = await card.innerText().catch(() => '')
  check('a case shows why, the content, the check result, reports and history', /high/i.test(txt) && txt.includes('3 reports') && txt.includes('S10') && txt.includes('slur in caption') && txt.includes('Limited'), txt.replace(/\s+/g, ' ').slice(0, 300))
  await card.getByRole('button', { name: 'Decide' }).click()
  await card.getByLabel('Decision').selectOption('remove')
  await card.getByLabel('Reason').selectOption('hate')
  check('removing needs a note the member will see', await card.getByRole('button', { name: 'Record decision' }).isDisabled())
  await card.getByLabel(/Note the member will see/).fill('Slur in the caption')
  await card.getByLabel('Account').selectOption('warn')
  await card.getByRole('button', { name: 'Record decision' }).click()
  await t.page.waitForTimeout(400)
  const calls = t.seen.rpc.filter(r => r.fn === 'mod_decide')
  const last = calls.at(-1)?.args
  check('the decision goes to the server with reason, note and account action', last?.p_case === 'c1' && last.p_action === 'remove' && last.p_reason === 'hate' && last.p_note === 'Slur in the caption' && last.p_account === 'warn', JSON.stringify(calls))
  await shot(t.page, 'safety-case')
  check('no page errors (admin)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4. Appeals tab
{
  const ap = [{ appeal: 'a1', body: 'It was a quote from a song', created_at: new Date().toISOString(), decision: 'd1', action: 'remove', reason: 'harassment', note: 'Targets a named person', decided_at: new Date().toISOString(), decided_by_me: false,
    entity_type: 'post', entity_id: '0000cc03-0000-4000-8000-000000000000', user: { id: ME, username: 'alice', display_name: 'Alice' }, content: { text: 'you are all …', state: 'removed', media: [] } }]
  const t = await open(b, '/admin', { viewport: { width: 1280, height: 900 }, rpc: { ...ADMIN, mod_queue: a => (a.p_tab === 'appeals' ? ap : []), mod_appeal_decide: () => null } })
  await t.page.getByRole('tab', { name: 'Appeals' }).click().catch(() => t.page.getByRole('button', { name: 'Appeals' }).click())
  await t.page.getByText('quote from a song').waitFor({ timeout: 8000 }).catch(() => {})
  check('overturning needs a reply', await t.page.getByRole('button', { name: 'Overturn' }).isDisabled())
  await t.page.getByLabel('Reply the member will see').fill('You are right, restored.')
  await t.page.getByRole('button', { name: 'Overturn' }).click()
  await t.page.waitForTimeout(300)
  const c = t.seen.rpc.find(r => r.fn === 'mod_appeal_decide')?.args
  check('the appeal decision is recorded', c?.p_appeal === 'a1' && c.p_overturn === true && c.p_response.includes('restored'), JSON.stringify(c))
  await t.ctx.close()
}

// 5. Reporting with a category; child safety shows emergency numbers
{
  const t = await open(b, '/app', { posts: [post('0000cc05-0000-4000-8000-000000000000', { body: 'report me' })], tables: { feed_prefs: [] } })
  await t.page.waitForSelector('article', { timeout: 10000 })
  await t.page.getByRole('button', { name: 'More options' }).first().click()
  await t.page.getByRole('button', { name: /^Report/ }).first().click()
  await t.page.getByRole('button', { name: 'A child may be at risk' }).click()
  check('child safety shows who to call now', (await t.page.locator('.sheet, [role=dialog]').last().innerText()).includes('116'))
  await t.page.getByRole('button', { name: 'Spam or scam' }).click()
  await t.page.getByRole('button', { name: 'Submit report' }).click()
  await t.page.waitForTimeout(400)
  const w = (t.seen.writes ?? []).find(x => x.table === 'reports')
  check('a category alone is enough to report', w?.body?.reason === 'Spam or scam', JSON.stringify(w))
  await t.ctx.close()
}

// 6. Guidelines page and notifications
{
  const t = await open(b, '/guidelines')
  await t.page.getByRole('heading', { name: 'Community Guidelines' }).waitFor({ timeout: 8000 })
  const txt = await t.page.locator('main').innerText()
  check('guidelines are marked as a draft pending legal review', txt.includes('not yet been reviewed by a lawyer'))
  check('guidelines explain appeals', txt.includes('Appeal within 30 days') || txt.includes('tap Appeal within 30 days'))
  await t.ctx.close()
  const n = await open(b, '/app/notifications', { tables: { notifications: [{ id: 'n1', user_id: ME, type: 'moderation', actor_id: null, entity_type: 'post', entity_id: '0000cc03-0000-4000-8000-000000000000', created_at: new Date().toISOString(), read_at: null, actor: null }] } })
  await n.page.getByText('VYBE Safety').waitFor({ timeout: 8000 }).catch(() => {})
  const link = n.page.locator('a', { hasText: 'VYBE Safety' })
  check('a moderation notification explains itself and opens Account status', (await link.getAttribute('href').catch(() => ''))?.includes('account-status'))
  await n.ctx.close()
}

// 7. Settings: screening past the free daily Neurons starts off, asks before switching on, and says it may be billed
{
  const row = { id: 1, screen_new: true, legal_contact: 'safety@example.com', report_limit: 3, max_attempts: 5, media_block: 0.8, media_review: 0.5, updated_at: new Date().toISOString(), bank_overflow: false, bank_overflow_max: 20000 }
  const t = await open(b, '/admin', { viewport: { width: 1280, height: 900 }, tables: { safety_settings: [row] },
    rpc: { ...ADMIN, mod_queue: () => [], safety_settings_set: () => null, safety_bank: () => ({ balance: 120000, today: 0, last_30_days: 4200, free_daily: 10000 }) } })
  await t.page.getByRole('tab', { name: 'Settings' }).click().catch(() => t.page.getByRole('button', { name: 'Settings' }).click())
  const box = t.page.getByLabel(/keep checking with banked credits/)
  await box.waitFor({ timeout: 8000 }).catch(() => {})
  check('the banked-credits switch starts off', (await box.count()) === 1 && !(await box.isChecked()))
  const txt = await t.page.locator('main').innerText().catch(() => '')
  check('the bank shows what screening used', txt.includes('120,000') && txt.includes('4,200'), txt.replace(/\s+/g, ' ').slice(0, 400))
  let msg = ''
  t.page.once('dialog', d => { msg = d.message(); void d.dismiss() })
  await box.click()
  await t.page.waitForTimeout(300)
  check('switching on warns that Cloudflare may bill it', msg.includes('Workers Paid') && msg.includes('10,000'), msg)
  check('cancelling the warning changes nothing', !t.seen.rpc.some(r => r.fn === 'safety_settings_set'))
  t.page.once('dialog', d => void d.accept())
  await box.click()
  await t.page.waitForTimeout(300)
  const call = t.seen.rpc.find(r => r.fn === 'safety_settings_set')
  check('accepting sends the switch to the server', call?.args?.p?.bank_overflow === true, JSON.stringify(call))
  await shot(t.page, 'safety-bank-switch')
  check('no page errors (settings tab)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await b.close()
console.log(failed ? `${failed} safety checks failed` : 'all safety checks passed')
process.exit(failed ? 1 : 0)
