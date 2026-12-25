// What each kind of account is offered (lib/experience), against a MOCKED backend: consumer, creator, professional,
// organisation and a mix, in the account menu and on the profile; the choice screen; Live from the V.
import { launch, open, me } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const creator = open_to => [{ user_id: me.id, headline: 'DJ', about: '', open_to, visibility: 'public' }]
const org = [{ organization_id: 'o1', role: 'owner', status: 'active' }]
const TOOLS = ['Creator HQ', 'Industry', 'Bookings', 'Earnings', 'Organization portal']

const browser = await launch()
for (const [who, intents, tables, want] of [
  ['consumer', ['meet_people'], {}, []],
  ['creator', ['mode:share'], { creator_profiles: creator([]) }, ['Creator HQ', 'Industry', 'Earnings']],
  ['professional', ['mode:pro'], { creator_profiles: creator(['bookings']) }, ['Creator HQ', 'Industry', 'Bookings', 'Earnings']],
  ['organisation', ['mode:org'], { organization_members: org }, ['Industry', 'Organization portal']],
  ['several at once', ['mode:social'], { creator_profiles: creator([]), organization_members: org, bookings: [{ id: 'b1' }] }, TOOLS],
]) {
  me.intents = intents
  if (!want.includes('Bookings')) want.push('Bookings')   // everyone books people, so Bookings is in every menu
  const t = await open(browser, '/app/settings', { tables })
  await t.page.getByRole('button', { name: 'Account menu' }).click(); await t.page.waitForTimeout(900)
  const got = (await t.page.getByRole('menuitem').allTextContents()).map(x => x.trim())
  check(`${who}: offered ${want.join(', ') || 'no creator, money or organisation tools'}`, TOOLS.every(x => got.includes(x) === want.includes(x)), got.join(' | '))
  check(`${who}: ${want.includes('Creator HQ') ? 'no' : 'a'} “Turn on creator tools” entry`, got.includes('Turn on creator tools') === !want.includes('Creator HQ'), got.join(' | '))
  if (who === 'consumer') {
    await t.page.getByRole('menuitem', { name: 'Turn on creator tools' }).click(); await t.page.waitForTimeout(700)
    check('it opens the choice screen', (await t.page.getByRole('radio').count()) === 4 && new URL(t.page.url()).search === '?s=experience', t.page.url())
  }
  check(`${who}: everyday entries stay, and Live is not repeated in the menu`, ['My tickets', 'Settings', 'Sign out'].every(x => got.includes(x)) && !got.includes('Live'))
  await t.ctx.close()
}

me.intents = []
let t = await open(browser, '/app/settings?s=experience', {})
await t.page.getByRole('radio').first().waitFor({ timeout: 8000 })
check('the choice screen offers four ways to use VYBE', (await t.page.getByRole('radio').count()) === 4)
const patch = t.page.waitForRequest(r => r.method() === 'PATCH' && r.url().includes('/rest/v1/profiles'), { timeout: 5000 }).then(r => r.postData() ?? '', () => '')
await t.page.getByRole('radio', { name: /Share and express/ }).click()
const saved = await patch
check('choosing one is saved', saved.includes('mode:share'), saved)
await t.ctx.close()

t = await open(browser, '/app', {})
await t.page.getByRole('button', { name: /More from VYBE/ }).click(); await t.page.waitForTimeout(500)
await t.page.locator('[data-dock="live"]').click(); await t.page.waitForTimeout(900)
await t.page.getByRole('button', { name: 'Watch live streams' }).click(); await t.page.waitForTimeout(900)
check('the V leads to watching live', new URL(t.page.url()).pathname === '/app/live', t.page.url())
await t.ctx.close()

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall passed')
process.exit(failed ? 1 : 0)
