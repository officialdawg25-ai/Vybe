// Browser checks for migration 82: opportunity and challenge on a post, Why am I seeing this, More like this.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/actions-check.mjs (preview on :4174 with mock env)
import { launch, open, post } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const b = await launch()
const P1 = '0000ac01-0000-4000-8000-000000000000', P2 = '0000ac02-0000-4000-8000-000000000000'
const OPP = '0000ac0f-0000-4000-8000-000000000000', CLUB = '0000ac0c-0000-4000-8000-000000000000'
const ex = {
  [P1]: { opportunity: { id: OPP, title: 'Opening slot at Night Market', kind: 'gig', org: 'Soweto Sounds', open: true, applied: false } },
  [P2]: { challenge: { id: 'ch1', title: 'Blue hour', community_id: CLUB, ends_at: new Date(Date.now() + 864e5).toISOString(), open: true, winner: false, entries: 12 } },
}
const t = await open(b, '/app', { viewport: { width: 390, height: 844 }, posts: [post(P1, { body: 'We are booking an opener' }), post(P2, { body: 'My blue hour shot' })], tables: { feed_prefs: [] },
  rpc: { post_extras: () => ex, post_why: a => (a.p_post === P1 ? [{ kind: 'friend' }, { kind: 'you_react', count: 4 }] : [{ kind: 'discovery' }]) } })
await t.page.getByText('Opening slot at Night Market').waitFor({ timeout: 10000 }).catch(() => {})
const opp = t.page.locator('.postx-opp').first()
check('a post that shares an opportunity shows it with Apply', (await opp.innerText().catch(() => '')).includes('Apply') && (await opp.getAttribute('href'))?.endsWith(`/opportunities/${OPP}`))
const chip = t.page.locator('.postx-challenge').first()
const chipTxt = (await chip.innerText().catch(() => '')).replace(/\s+/g, ' ')
check('a challenge entry says so, with the entry count and a way to join', chipTxt.includes('Blue hour') && chipTxt.includes('12 entries') && chipTxt.includes('Join in') && (await chip.getAttribute('href'))?.includes(`/communities/${CLUB}?tab=together&part=challenges`), chipTxt)
await opp.scrollIntoViewIfNeeded(); await t.page.screenshot({ path: `${SHOTS}/actions-opportunity.png` }).catch(() => {})
// Why am I seeing this
await t.page.locator('article', { hasText: 'We are booking an opener' }).getByRole('button', { name: 'More options' }).click()
await t.page.getByRole('button', { name: 'Why am I seeing this?' }).click()
const sheet = t.page.getByRole('dialog', { name: /Why you’re seeing this/ })
await sheet.getByText('friends').waitFor({ timeout: 5000 }).catch(() => {})
const why = await sheet.innerText().catch(() => '')
check('why explains it from real connections', why.includes('You and the author are friends.') && why.includes('reacted to 4'), why.slice(0, 200))
await t.page.screenshot({ path: `${SHOTS}/actions-why.png` }).catch(() => {})
await sheet.getByRole('button', { name: 'Close' }).click()
check('the server is asked about this post', t.seen.rpc.some(r => r.fn === 'post_why' && r.args?.p_post === P1))
// More like this
await t.page.locator('article', { hasText: 'My blue hour shot' }).getByRole('button', { name: 'More options' }).click()
await t.page.getByRole('button', { name: 'More like this' }).click()
await t.page.getByText('You’ll see more like this').waitFor({ timeout: 4000 }).catch(() => {})
check('More like this confirms', await t.page.getByText('You’ll see more like this').count() > 0)
check('no page errors', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()
await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll action checks passed')
process.exit(failed ? 1 : 0)
