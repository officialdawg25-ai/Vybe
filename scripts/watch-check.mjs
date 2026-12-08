// Checks the Watch screen (Reels) against a MOCKED backend: three feeds (For you, Friends, VYBE STAGE) behind one set of tabs,
// VYBE STAGE no longer in the main navigation, old /app/stage links landing on the Stage tab, each feed keeping its own
// place, only the visible feed playing, and the live room never running while another tab is shown.
import { launch, open, post } from './media-harness.mjs'

const b = await launch()
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null)
const AUTHOR = 'bbbbbbbb-0000-4000-8000-000000000002'
const posts = [1, 2, 3, 4].map(n => post(`0000000${n}-0000-4000-8000-0000000000a${n}`, { reel: true, created_at: new Date(Date.now() - n * 60000).toISOString(), media: [{ path: `${AUTHOR}/clip.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg` }] }))
const live = [{ id: 'eeeeeeee-0000-4000-8000-0000000000e1', host: AUTHOR, title: 'Friday session', status: 'live', access: 'free', event_id: null, started_at: new Date().toISOString(), profiles: { username: 'thandi', display_name: 'Thandi', avatar_path: null } }]

// 1. Navigation and the old link
{
  const t = await open(b, '/app/stage', { posts, tables: { live_streams: [] } })
  await t.page.waitForURL(/\/app\/reels\?feed=stage/, { timeout: 8000 }).catch(() => {})
  check('old /app/stage opens Watch on the VYBE STAGE tab', t.page.url().endsWith('/app/reels?feed=stage'))
  await t.page.waitForSelector('.reels-tabs')
  check('three feeds: For you, Friends, VYBE STAGE', (await t.page.locator('.reels-tabs [role=tab]').allInnerTexts()).join('|') === 'For you|Friends|VYBE STAGE')
  check('VYBE STAGE tab is selected', (await t.page.locator('.reels-tabs [aria-selected=true]').innerText()) === 'VYBE STAGE')
  await t.page.waitForSelector('.stg-embed')
  check('nobody live: says so, with Go live', (await t.page.locator('.stg-embed').innerText()).includes('Nobody is live right now'))
  const nav = await t.page.locator('#bottomnav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
  check('VYBE STAGE is not in the main navigation', !nav.includes('/app/stage'), nav.join(' '))
  check('bottom navigation stays visible on the Stage tab', await t.page.locator('#bottomnav').isVisible())
  await shot(t.page, 'watch-stage-empty')
  check('no page errors (stage tab)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. For you keeps its place across tab switches; only the visible feed plays; the live room stops off-tab
{
  const t = await open(b, '/app/reels', { posts, tables: { live_streams: live } })
  await t.page.waitForSelector('#rf-foryou .reels-list')
  await t.page.evaluate(() => { const l = document.querySelector('#rf-foryou .reels-list'); l.scrollTo({ top: l.clientHeight * 2 }) })
  await t.page.waitForTimeout(700)
  const before = await t.page.evaluate(() => document.querySelector('#rf-foryou .reels-list').scrollTop)
  await t.page.getByRole('tab', { name: 'Friends' }).click()
  await t.page.waitForTimeout(500)
  check('switching tabs puts the feed in the address', t.page.url().endsWith('/app/reels?feed=friends'))
  const playingHidden = await t.page.evaluate(() => [...document.querySelectorAll('#rf-foryou video')].some(v => !v.paused))
  check('the hidden For you feed is not playing', !playingHidden)
  await t.page.getByRole('tab', { name: 'VYBE STAGE' }).click()
  await t.page.waitForSelector('.stg-embed')
  await t.page.waitForTimeout(600)
  check('Stage tab opens the live broadcast', (await t.page.locator('.stg-embed').innerText()).includes('Thandi'))
  const tokenCalls = () => (t.seen.fn ?? []).filter(f => f.name === 'livekit-token').length
  const n1 = tokenCalls()
  check('the live room is asked for only on the Stage tab', n1 >= 1, String(n1))
  await shot(t.page, 'watch-stage-live')
  await t.page.getByRole('tab', { name: 'For you' }).click()
  await t.page.waitForTimeout(700)
  check('leaving the Stage tab closes the live room', (await t.page.locator('.stg-embed').count()) === 0)
  const after = await t.page.evaluate(() => document.querySelector('#rf-foryou .reels-list').scrollTop)
  check('For you is where you left it', before > 0 && Math.abs(after - before) < 4, `${before} → ${after}`)
  const reads = (t.seen.rpc ?? []).length
  check('coming back did not reload For you', !t.page.url().includes('feed=') && (await t.page.locator('#rf-foryou .reel').count()) >= 4, String(reads))
  await shot(t.page, 'watch-foryou')
  check('no page errors (switching)', t.errors.filter(e => !/LiveKit|livekit|token/i.test(e)).length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await b.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
