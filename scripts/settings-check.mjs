// Settings hub: grouped rows with live summaries, search, sub-screens with Back, the old deep link to Account status,
// a restriction flagged on the hub, notifications grouped and saved, and nothing wider than a small phone.
// Run against a mock build (see project notes):  BASE_URL=... CHROMIUM_PATH=... node scripts/settings-check.mjs
import { launch, open } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const SHOTS = process.env.SHOTS
const shot = async (page, n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true }) }
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
const GOOD = { restriction: null, pending: 0, restrictions: [], items: [] }
const browser = await launch()

// 1. the hub
{
  const t = await open(browser, '/app/settings', { viewport: { width: 360, height: 780 }, rpc: { my_safety: () => GOOD } })
  await t.page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor({ timeout: 8000 })
  const groups = await t.page.locator('.set-group-h').allInnerTexts()
  check('the hub groups settings like a social app', ['Your account', 'How you use VYBE', 'Display & media', 'For creators & organisers', 'Help & legal'].every(g => groups.some(x => x.toLowerCase() === g.toLowerCase())), groups.join(' | '))
  const txt = await t.page.locator('main').innerText()
  check('rows show the current value, not a made-up one', /Messages from (friends only|anyone on VYBE)/.test(txt) && /\d+ of \d+ kinds on/.test(txt) && txt.includes('In good standing'), txt.replace(/\s+/g, ' ').slice(0, 600))
  check('Sign out stays on the hub', await t.page.getByRole('button', { name: 'Sign out' }).isVisible())
  check('no Admin portal row for members', await t.page.getByText('Admin portal').count() === 0)
  check('nothing is wider than a 360 px phone', !(await overflow(t.page)))
  await shot(t.page, 'settings-hub')
  await t.page.getByLabel('Search settings').fill('dark')
  const rows = await t.page.locator('.ps-row b').allInnerTexts()
  check('search finds a setting by what it does', rows.length === 1 && rows[0] === 'Appearance & sound', rows.join(' | '))
  await t.page.getByLabel('Search settings').fill('zzzz')
  check('a search with no match says so', await t.page.getByText('No settings match').isVisible())
  await t.page.getByLabel('Search settings').fill('')
  await t.page.getByRole('button', { name: /Data & video/ }).click()
  await t.page.getByRole('heading', { name: 'Data & video', level: 1 }).waitFor().catch(() => {}); await t.page.getByRole('radio', { name: /Data saver/ }).waitFor().catch(() => {})
  check('a row opens its own screen', /[?&]s=data/.test(t.page.url()) && await t.page.getByRole('heading', { name: 'Data & video', level: 1 }).isVisible())
  check('the section keeps working there', await t.page.getByRole('radio', { name: /Data saver/ }).isVisible())
  await t.page.goBack(); await t.page.waitForTimeout(300)
  check('the phone’s Back returns to the list', await t.page.getByRole('heading', { name: 'Settings', level: 1 }).isVisible() && !t.page.url().includes('s='))
  await t.page.getByRole('button', { name: /Privacy/ }).first().click()
  await t.page.getByRole('button', { name: 'Back to Settings' }).click(); await t.page.waitForTimeout(300)
  check('the Back arrow returns to the list', await t.page.getByRole('heading', { name: 'Settings', level: 1 }).isVisible())
  check('no page errors (hub)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. staff see the Admin portal row
{
  const t = await open(browser, '/app/settings', { rpc: { is_staff: () => true, my_safety: () => GOOD } })
  await t.page.getByText('Admin portal').waitFor({ timeout: 8000 }).catch(() => {})
  check('staff see the Admin portal row', await t.page.getByText('Admin portal').isVisible())
  await t.ctx.close()
}

// 3. a restriction is flagged on the hub; the old link opens Account status directly
{
  const my = { restriction: null, pending: 0, items: [], restrictions: [{ id: 'r1', kind: 'suspend', reason: 'spam', note: null, ends_at: null, lifted: false, at: new Date().toISOString() }] }
  const t = await open(browser, '/app/settings', { rpc: { my_safety: () => my } })
  await t.page.getByText('Your account has a restriction').waitFor({ timeout: 8000 }).catch(() => {})
  check('a restriction is flagged at the top of the hub', await t.page.getByText('Your account has a restriction').isVisible())
  check('and on the Account status row', await t.page.getByText('Action needed: your account is restricted').isVisible())
  await t.page.goto(t.page.url().replace(/\/app\/settings.*/, '/app/settings#account-status'))
  await t.page.locator('#account-status').waitFor({ timeout: 8000 }).catch(() => {})
  check('/app/settings#account-status opens Account status', await t.page.getByRole('heading', { name: 'Account status', level: 1 }).isVisible() && (await t.page.locator('#account-status').innerText()).includes('suspended'))
  await t.ctx.close()
}

// 4. notifications: grouped, All off, saved to the profile
{
  let saved = null
  const t = await open(browser, '/app/settings?s=notifications', { rpc: { my_safety: () => GOOD }, routes: ctx => ctx.route('https://mock.supabase.test/rest/v1/profiles**', (route, req) => {
    if (req.method() === 'PATCH') { saved = JSON.parse(req.postData() ?? 'null'); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }) }
    return route.fallback()
  }) })
  await t.page.getByText('Posts & comments').waitFor({ timeout: 8000 }).catch(() => {})
  check('notification kinds are grouped', await t.page.getByText('Posts & comments').isVisible() && await t.page.getByText('Plans & events').isVisible())
  await t.page.getByRole('button', { name: 'All off' }).click()
  check('All off clears every kind', await t.page.locator('fieldset input[type=checkbox]:checked').count() === 0)
  await t.page.getByRole('checkbox', { name: 'Comments on my posts' }).check()
  await t.page.getByRole('button', { name: 'Save changes' }).click(); await t.page.waitForTimeout(600)
  check('Save sends the choices to the profile', saved?.notif_prefs?.comment === true && saved?.notif_prefs?.reaction === false, JSON.stringify(saved))
  await shot(t.page, 'settings-notifications')
  check('no page errors (notifications)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall passed')
process.exit(failed ? 1 : 0)
