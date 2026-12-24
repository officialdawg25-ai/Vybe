// Casual lives on Home, STAGE shows in STAGE (migration 112), against a MOCKED backend: what each screen asks for and what
// going live saves.
import { launch, open } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const browser = await launch()
const asked = async url => {
  const seen = []
  const t = await open(browser, '/app/settings', {})
  t.page.on('request', r => { if (r.url().includes('/rest/v1/live_streams')) seen.push({ q: decodeURIComponent(r.url()), m: r.method(), body: r.postData() ?? '' }) })
  await t.page.goto(new URL(url, t.page.url()).href); await t.page.waitForTimeout(2500)
  return { t, seen }
}
const lives = seen => seen.filter(s => s.m === 'GET' && s.q.includes('status=eq.live'))

let { t, seen } = await asked('/app')
check('Home asks for casual lives only', lives(seen).some(s => s.q.includes('surface=eq.home') && s.q.includes('access=neq.paid')), JSON.stringify(seen.map(s => s.q.slice(-160))))
for (const [button, choice, want] of [['Go live', null, 'home'], ['Go live', /STAGE show/, 'stage']]) {
  await t.page.getByRole('button', { name: button }).first().click()
  const where = t.page.getByRole('radiogroup', { name: 'Where it shows' })
  await where.waitFor({ timeout: 6000 })
  check(`from Home, “Casual live” is preselected`, (await where.getByRole('radio', { name: /Casual live/ }).getAttribute('aria-checked')) === 'true')
  if (choice) await where.getByRole('radio', { name: choice }).click()
  const post = t.page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/rest/v1/live_streams'), { timeout: 5000 }).then(r => r.postData() ?? '', () => '')
  await t.page.getByRole('button', { name: 'Go live now' }).click()
  const body = await post
  check(`going live saves surface “${want}”`, body.includes(`"surface":"${want}"`), body)
  await t.page.goto(new URL('/app', t.page.url()).href); await t.page.waitForTimeout(1500)
}
await t.ctx.close()

;({ t, seen } = await asked('/app/reels?feed=stage'))
check('STAGE asks for STAGE shows and paid ones', lives(seen).some(s => s.q.includes('or=(surface.eq.stage,access.eq.paid)')), JSON.stringify(seen.map(s => s.q.slice(-160))))
const start = t.page.getByRole('button', { name: 'Go live' })
if (await start.count()) {
  await start.first().click()
  const where = t.page.getByRole('radiogroup', { name: 'Where it shows' })
  await where.waitFor({ timeout: 6000 })
  check('from STAGE, “STAGE show” is preselected', (await where.getByRole('radio', { name: /STAGE show/ }).getAttribute('aria-checked')) === 'true')
}
await t.ctx.close()

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall passed')
process.exit(failed ? 1 : 0)
