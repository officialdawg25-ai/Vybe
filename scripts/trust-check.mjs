// Browser checks for migration 85: Personal World on profiles, section audiences, the Verification Centre, Trust Passport and staff review.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/trust-check.mjs (preview on :4174 with mock env)
import { launch, open, AUTHOR } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const b = await launch()
const vp = { width: 390, height: 844 }
const future = new Date(Date.now() + 300 * 864e5).toISOString(), past = new Date(Date.now() - 40 * 864e5).toISOString()
const thandi = { id: '00000000-0000-4000-8000-0000000000aa', username: 'thandi', display_name: 'Thandi', bio: '', avatar_path: null, interests: ['hiking', 'amapiano'], created_at: past, verified_until: future }

// ---- Personal World on someone else's profile
const world = {
  enabled: true, mine: false, audiences: null,
  credentials: [{ id: 'c1', scope: 'professional', label: 'Verified professional', issued_at: past, expires_at: future, shared: false }],
  interests: ['hiking', 'amapiano'],
  experiences: [{ id: 'e1', title: 'Lion’s Head sunrise', starts_at: past, city: 'Cape Town', plan_kind: 'mission', cover_path: null, recap: 'abcdefghij' }],
  contributions: { plans_hosted: 3, communities: [{ id: 'k1', name: 'Cape Hikers', role: 'moderator' }], memories_made: 1 },
  opportunities: [], shared: { friends: false, mutual_friends: 2, communities: 1, plans: 1 }, can: { book: true, plans: 1, opportunities: false },
}
let t = await open(b, '/app/u/thandi?tab=world', { viewport: vp, profile: thandi, rpc: { common_ground: () => ({ friends: false, mutual: [], plans: [] }), profile_world: () => world, profile_stats: () => ({ friends: 0, followers: 0, following: 0 }) } })
await t.page.locator('.pw').waitFor({ timeout: 10000 }).catch(() => {})
// World is switched: read each of its parts in turn.
const read = async () => { const shut = t.page.locator('.rail-h button[aria-expanded="false"]'); while (await shut.count()) await shut.first().click(); return t.page.locator('.pw').innerText() }
const pw = await read()
await t.page.locator('.wt-tabs').getByRole('tab', { name: 'Took part' }).click(); await t.page.waitForTimeout(400)
const full = pw + await read()
check('the World tab shows what VYBE checked, experiences and contributions', ['Verified professional', 'Lion’s Head sunrise', 'Cape Hikers'].every(x => full.includes(x)), full.slice(0, 300))
check('the header carries no interest chips, and World does not list them again', (await t.page.locator('.pid-into').count()) === 0 && !pw.includes('\nInto\n'))
check('what you share is stated as facts, with no score', /mutual friends?/i.test(pw) && /plans? together/i.test(pw) && !/score|rank|\d+\s?%/i.test(pw))
check('no second Book button inside Common ground', (await t.page.locator('.cg-do').getByRole('link', { name: 'Book' }).count()) === 0)
check('a past plan with a published memory opens the memory', (await t.page.getByRole('link', { name: /Lion’s Head sunrise/ }).getAttribute('href')) === '/app/recaps/abcdefghij')
check('a paid tick says it is paid and does not check identity', (await t.page.locator('.pf-paid').innerText()).includes('paid, identity not checked') && (await t.page.locator('.pf-name .vbadge').getAttribute('aria-label')) === 'VYBE Verified: paid, identity not checked')
await t.page.screenshot({ path: `${SHOTS}/trust-world.png` }).catch(() => {})
check('no page errors (world)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- Sections hidden by the server simply do not appear
t = await open(b, '/app/u/thandi?tab=world&w=part', { viewport: vp, profile: thandi, rpc: { profile_world: () => ({ enabled: true, mine: false, credentials: [], shared: { friends: false, mutual_friends: 0, communities: 0, plans: 0 }, can: { book: false, plans: 0, opportunities: false } }) } })
await t.page.locator('.pw').waitFor({ timeout: 10000 }).catch(() => {})
check('when nothing is shared with you it says so, without empty sections', (await t.page.locator('.pw').innerText()).includes('to show you here yet') && await t.page.locator('.pw-sec').count() === 0)
await t.ctx.close()

// ---- Who sees what
t = await open(b, '/app/profile/settings/world', { viewport: vp, rpc: { profile_world: () => ({ enabled: true, mine: true, audiences: { interests: 'everyone', experiences: 'friends', contributions: 'everyone', opportunities: 'everyone', credentials: 'everyone' } }), set_section_audience: () => null } })
await t.page.getByRole('radiogroup', { name: 'Who sees your experiences' }).waitFor({ timeout: 10000 }).catch(() => {})
check('experiences start as friends only', await t.page.getByRole('radiogroup', { name: 'Who sees your experiences' }).getByRole('radio', { name: 'Friends' }).getAttribute('aria-checked') === 'true')
await t.page.getByRole('radiogroup', { name: 'Who sees your credentials' }).getByRole('radio', { name: 'Only me' }).click(); await t.page.waitForTimeout(300)
check('choosing an audience saves it on the server', t.seen.rpc.some(r => r.fn === 'set_section_audience' && r.args.p_section === 'credentials' && r.args.p_audience === 'only_me'))
await t.page.screenshot({ path: `${SHOTS}/trust-privacy.png` }).catch(() => {})
await t.ctx.close()

// ---- Verification Centre
const mine = {
  enabled: true, passport: true,
  credentials: [{ id: 'c1', scope: 'professional', label: 'Verified professional', issued_at: past, expires_at: future, revoked: false, valid: true }],
  shares: [],
  requests: [{ id: 'r2', scope: 'organiser', claim: 'Ran 12 braai socials in Soweto', state: 'more_info', note: 'Please add a link to one of the events', submitted_at: past, decided_at: null, purge_after: null,
    evidence: [{ kind: 'reference', value: 'Sipho, venue owner' }], history: [{ step: 'submitted', at: past }, { step: 'more_info_requested', at: past }] }],
}
t = await open(b, '/app/profile/settings/trust', { viewport: vp, rpc: { my_verification: () => mine, verification_request: () => 'r3', passport_share: () => ({ id: 's1', token: 'a'.repeat(32) }), verification_add_evidence: () => null } })
await t.page.getByText('Your credentials').waitFor({ timeout: 10000 }).catch(() => {})
const tc = await t.page.locator('.tc').innerText()
check('the centre says the paid tick is separate and does not check identity', tc.includes('bought separately and does not check identity'))
check('a request shows its state, what VYBE asked and each step', tc.includes('More information needed') && tc.includes('Please add a link to one of the events') && tc.includes('More information asked for'))
check('the centre says no ID documents or biometrics are collected', tc.includes('does not collect ID documents'))
await t.page.screenshot({ path: `${SHOTS}/trust-centre.png` }).catch(() => {})
await t.page.getByRole('button', { name: 'Ask for a check' }).click()
const ask = t.page.getByRole('dialog', { name: 'Ask for a check' })
await ask.getByRole('radio', { name: /Personal ID/ }).click()
check('Personal ID is not offered: it needs a provider, and nothing is collected', (await ask.innerText()).includes('Needs an identity provider') && await ask.getByRole('button', { name: /Send for review/ }).count() === 0)
await ask.getByRole('radio', { name: /Professional/ }).click()
await ask.getByLabel('What should we confirm?').fill('Sound engineer at Kwaito FM')
await ask.getByLabel('Kind of evidence').selectOption('file')
check('evidence can be a file (PDF or picture), kept in private storage, and nothing sends until it has uploaded', await ask.getByText('Choose a file').count() === 1 && (await ask.innerText()).includes('private storage') && await ask.getByRole('button', { name: /Send for review/ }).isDisabled())
await ask.getByLabel('Kind of evidence').selectOption('link')
await ask.getByLabel('Evidence', { exact: true }).fill('http://not-secure.example')
check('a link must be https before it can be sent', await ask.getByRole('button', { name: /Send for review/ }).isDisabled())
await ask.getByLabel('Evidence', { exact: true }).fill('https://kwaito.example/team')
await ask.getByRole('button', { name: /Send for review/ }).click(); await t.page.waitForTimeout(300)
const rq = t.seen.rpc.find(r => r.fn === 'verification_request')
check('the request goes to the server with its scope and evidence', rq?.args.p_scope === 'professional' && rq.args.p_evidence[0].value === 'https://kwaito.example/team', JSON.stringify(rq?.args))
await t.page.getByRole('button', { name: 'Share' }).click()
const sh = t.page.getByRole('dialog', { name: /Share/ })
await sh.getByRole('radio', { name: 'A private link' }).click()
await sh.getByRole('button', { name: 'Share' }).click(); await t.page.waitForTimeout(300)
check('sharing by link gives a private Passport link that can be stopped later', (await sh.getByRole('textbox', { name: 'Share link' }).inputValue()).endsWith('/app/passport/' + 'a'.repeat(32)) && t.seen.rpc.some(r => r.fn === 'passport_share' && r.args.p_audience === 'link'))
check('no page errors (centre)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- Passport link
t = await open(b, '/app/passport/' + 'a'.repeat(32), { viewport: vp, rpc: { passport_view: () => ({ valid: true, reason: null, label: 'Verified professional', scope: 'professional', issued_at: past, expires_at: future, shared_until: future, holder: { id: AUTHOR, username: 'thandi', display_name: 'Thandi', avatar_path: null } }) } })
await t.page.locator('.pp-card').waitFor({ timeout: 10000 }).catch(() => {})
const pp = await t.page.locator('.pp-card').innerText()
check('a Passport link shows the credential, who holds it and that it is valid now', pp.includes('Verified professional') && pp.includes('Thandi') && pp.includes('Valid right now'))
await t.page.screenshot({ path: `${SHOTS}/trust-passport.png` }).catch(() => {})
await t.ctx.close()
t = await open(b, '/app/passport/' + 'b'.repeat(32), { viewport: vp, rpc: { passport_view: () => ({ valid: false, reason: 'This link was stopped or has expired.' }) } })
await t.page.locator('.pp-card').waitFor({ timeout: 10000 }).catch(() => {})
check('a stopped link says it is not valid', (await t.page.locator('.pp-card').innerText()).includes('Not valid'))
await t.ctx.close()

// ---- Staff review
const queue = [{ id: 'r9', scope: 'organisation', claim: 'Soweto Sounds is a registered company', state: 'submitted', submitted_at: past, evidence: [{ kind: 'link', value: 'https://soweto.example' }],
  user: { id: AUTHOR, username: 'thandi', display_name: 'Thandi', avatar_path: null, joined: past }, organization: { id: 'o1', name: 'Soweto Sounds', slug: 'soweto-sounds' } }]
t = await open(b, '/admin/verification', { viewport: { width: 1200, height: 900 }, rpc: { is_admin: () => true, is_staff: () => true, admin_verification_queue: () => queue, admin_verification_decide: () => 'cred' }, tables: { feature_switches: [{ key: 'plans_pulse', enabled: true, note: 'Decisions' }] } })
await t.page.getByText('Verification requests').waitFor({ timeout: 10000 }).catch(() => {})
await t.page.getByRole('button', { name: 'Approve' }).click(); await t.page.waitForTimeout(300)
check('staff approve through the server, with how long it lasts', t.seen.rpc.some(r => r.fn === 'admin_verification_decide' && r.args.p_request === 'r9' && r.args.p_decision === 'approve' && r.args.p_valid_days === 365))
check('staff see the switches', await t.page.getByText('Switches').count() > 0)
await t.ctx.close()
await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll trust checks passed')
process.exit(failed ? 1 : 0)
