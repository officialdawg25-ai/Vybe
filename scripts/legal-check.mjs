// Browser checks: password eye, legal pages, Agree and continue (terms page, app gate, music library and player).
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/legal-check.mjs (preview on :4174 with mock env)
import { launch, open } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const shot = (page, n) => page.screenshot({ path: `${SHOTS}/${n}.png` }).catch(() => {})
const b = await launch()
const V = '2026-12-10'
const TERMS = [{ doc: 'terms', version: V, title: 'Terms of Service' }, { doc: 'privacy', version: V, title: 'Privacy Policy' }]
const MUSIC = [{ doc: 'music', version: V, title: 'Music Library and Player Terms' }]

// 1. Password eye on the new-password screen
{
  const t = await open(b, '/reset', {})
  const pw = t.page.locator('#password')
  await pw.waitFor({ timeout: 8000 })
  await pw.fill('s3cret-pass')
  check('the password is hidden at first', await pw.getAttribute('type') === 'password')
  await t.page.getByRole('button', { name: 'Show password' }).click()
  check('the eye shows what was typed', await pw.getAttribute('type') === 'text' && await pw.inputValue() === 's3cret-pass')
  await shot(t.page, 'legal-password-eye')
  await t.page.getByRole('button', { name: 'Hide password' }).click()
  check('and hides it again', await pw.getAttribute('type') === 'password')
  check('no page errors (reset)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. The terms screen: full text, then Agree and continue records both documents and goes to the app
{
  let owed = [...TERMS]
  const t = await open(b, '/terms', { viewport: { width: 390, height: 844 }, rpc: { legal_pending: a => (a?.p_docs ? owed.filter(x => a.p_docs.includes(x.doc)) : owed), accept_legal: a => { owed = owed.filter(x => !a.p_docs.includes(x.doc)); return a.p_docs.length } } })
  await t.page.getByRole('heading', { name: 'Terms of Service', level: 1 }).waitFor({ timeout: 8000 })
  const txt = await t.page.locator('article.md').innerText()
  check('the terms are shown in full, marked as a draft', txt.includes('DRAFT for legal review') && txt.includes('Who can use VYBE') && txt.includes('Mashao Pervez McCoy Lebepe'))
  check('a table-free page has no horizontal scroll', await t.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  const btn = t.page.getByRole('button', { name: 'Agree and continue' })
  await btn.waitFor({ timeout: 5000 })
  check('Agree and continue waits for the box to be ticked', await btn.isDisabled())
  await shot(t.page, 'legal-terms-agree')
  await t.page.locator('.agree-bar input[type=checkbox]').check()
  await btn.click()
  await t.page.waitForURL(/\/app/, { timeout: 8000 }).catch(() => {})
  const call = t.seen.rpc.find(r => r.fn === 'accept_legal')
  check('the agreement is sent for the exact versions shown', JSON.stringify(call?.args?.p_docs) === '["terms","privacy"]' && call.args.p_versions.every(v => v === V) && call.args.p_source === 'terms_page', JSON.stringify(call))
  check('then the app opens', new URL(t.page.url()).pathname.startsWith('/app'))
  check('no page errors (terms)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. Inside the app, a member who has not agreed sees the gate before anything else
{
  let owed = [...TERMS]
  const t = await open(b, '/app/settings', { rpc: { legal_pending: a => (a?.p_docs ? owed.filter(x => a.p_docs.includes(x.doc)) : owed), accept_legal: a => { owed = []; return a.p_docs.length } } })
  await t.page.getByRole('heading', { name: 'Our terms' }).waitFor({ timeout: 8000 })
  check('the page behind the gate is not shown', await t.page.locator('#account-status').count() === 0)
  const docs = await t.page.locator('.consent-docs').innerText()
  check('it lists both documents with their versions', docs.includes('Terms of Service') && docs.includes('Privacy Policy') && docs.includes(V))
  await shot(t.page, 'legal-app-gate')
  await t.page.locator('.consent-check input').check()
  await t.page.getByRole('button', { name: 'Agree and continue' }).click()
  await t.page.getByRole('heading', { name: 'Our terms' }).waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
  check('after agreeing, the page opens', await t.page.getByRole('heading', { name: 'Our terms' }).count() === 0)
  check('no page errors (gate)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4. If the check cannot reach the server, nobody is locked out
{
  const t = await open(b, '/app/settings', { rpc: { legal_pending: () => ({ code: 'PGRST202', message: 'Could not find the function' }) } })
  await t.page.waitForTimeout(1500)
  check('a failed check does not block the app', await t.page.getByRole('heading', { name: 'Our terms' }).count() === 0)
  await t.ctx.close()
}

// 5. Music library and the VYBE music player ask for the music terms
for (const [path, source, name] of [['/app/music', 'music', 'music library'], ['/app/music/r/00000000-0000-4000-8000-0000000000aa', 'player', 'music player']]) {
  let owed = [...MUSIC]
  const t = await open(b, path, { rpc: { legal_pending: a => (a?.p_docs ? owed.filter(x => a.p_docs.includes(x.doc)) : []), accept_legal: a => { owed = []; return a.p_docs.length } } })
  await t.page.getByRole('heading', { name: 'VYBE music' }).waitFor({ timeout: 8000 })
  check(`the ${name} asks for the music terms first`, (await t.page.locator('.consent-docs').innerText()).includes('Music Library and Player Terms'))
  if (source === 'music') await shot(t.page, 'legal-music-gate')
  await t.page.locator('.consent-check input').check()
  await t.page.getByRole('button', { name: 'Agree and continue' }).click()
  await t.page.waitForTimeout(500)
  const call = t.seen.rpc.find(r => r.fn === 'accept_legal')
  check(`agreeing in the ${name} is recorded with where it happened`, call?.args?.p_docs?.[0] === 'music' && call.args.p_source === source, JSON.stringify(call))
  check(`then the ${name} opens`, await t.page.getByRole('heading', { name: 'VYBE music' }).count() === 0)
  await t.ctx.close()
}

// 6. The policies centre lists every document
{
  const t = await open(b, '/legal', {})
  await t.page.getByRole('heading', { name: 'Terms and policies' }).waitFor({ timeout: 8000 })
  const list = await t.page.locator('.consent-docs').innerText()
  check('all eight documents are listed', ['Terms of Service', 'Privacy Policy', 'Community Guidelines', 'Music Library', 'Copyright', 'Child Safety', 'Payments', 'Cookies'].every(x => list.includes(x)))
  await t.page.goto(new URL('/legal/privacy', t.page.url()).href)
  await t.page.locator('table.md-table').first().waitFor({ timeout: 8000 })
  check('the privacy policy shows its tables', await t.page.locator('table.md-table').count() >= 2)
  await t.ctx.close()
}

await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll legal checks passed')
process.exit(failed ? 1 : 0)
