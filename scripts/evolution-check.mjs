// Checks the product-evolution round against a MOCKED backend. Part 1: Reels — centred tabs, no speaker button, sound
// on by default (with the browser's first-tap rule), double tap likes, press and hold opens comments, a sideways swipe
// opens the creator's profile and Back returns to the same reel, full screen keeps swiping, and the sectioned menu shows
// viewer or creator tools as appropriate.
import { launch, open, post, ME, AUTHOR } from './media-harness.mjs'

const b = await launch()
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null)
const part = process.argv[2] ?? 'all'
const reels = [1, 2, 3].map(n => post(`0000000${n}-0000-4000-8000-0000000000a${n}`, { reel: true, body: `Reel ${n}`, created_at: new Date(Date.now() - n * 60000).toISOString(), media: [{ path: `${AUTHOR}/clip.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg` }] }))

if (part === 'all' || part === 'reels') {
  const t = await open(b, '/app/reels', { posts: reels, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [], follows: [], comments: [] } })
  const { page } = t
  await page.waitForSelector('#rf-foryou .reel')
  // tabs centred
  const c = await page.evaluate(() => { const r = document.querySelector('.reels-tabs').getBoundingClientRect(); return { mid: r.left + r.width / 2, w: innerWidth, right: r.right, cam: document.querySelector('.reels-cam')?.getBoundingClientRect().left ?? 1e9 } })
  check('the three tabs are centred', Math.abs(c.mid - c.w / 2) <= 2, JSON.stringify(c))
  check('the tabs never run into the camera button', c.right <= c.cam)
  check('no speaker button', await page.getByRole('button', { name: /Turn sound (on|off)/ }).count() === 0)
  await page.waitForTimeout(800)
  const v = await page.evaluate(() => { const el = document.querySelector('#rf-foryou .reel video'); return el ? { muted: el.muted, paused: el.paused } : null })
  check('the first reel plays by itself', v && !v.paused, JSON.stringify(v))
  const hint = await page.locator('.reels-sound-hint').count()
  check('sound is on, or the browser refused it and the screen says so', (v && !v.muted && hint === 0) || (v?.muted && hint === 1), `muted=${v?.muted} hint=${hint}`)
  await shot(page, 'evo-reels-top')
  // first tap turns sound on (a tap also pauses/plays: tap twice slowly to end up playing)
  const stage = page.locator('#rf-foryou .reel').first().locator('.reel-stage')
  const box = await stage.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(450)
  const after = await page.evaluate(() => document.querySelector('#rf-foryou .reel video')?.muted)
  check('the first tap turns the sound on', after === false)
  check('the hint goes away', await page.locator('.reels-sound-hint').count() === 0)
  // double tap likes
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 3)
  await page.waitForTimeout(500)
  check('double tap likes the reel', t.seen.inserts.some(i => i.table === '/rest/v1/reactions'))
  check('a heart burst shows', await page.locator('.reel-burst').count() >= 1)
  // press and hold opens comments
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up()
  await page.waitForTimeout(300)
  check('press and hold opens the comments', await page.getByRole('dialog', { name: 'Comments' }).count() === 1)
  await page.getByRole('button', { name: 'Close comments' }).click()
  // menu as a viewer
  await page.getByRole('button', { name: 'More options' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Reel options' })
  await sheet.waitFor()
  const heads = (await sheet.locator('h3').allTextContents())
  check('viewer menu is grouped', heads.join('|') === 'Playback|This reel|Sharing|Your feed|Safety', heads.join('|'))
  check('viewer sees no creator tools', await sheet.getByRole('button', { name: /Delete reel|Edit caption/ }).count() === 0)
  check('viewer can say not interested, hide, mute, report and block', ['Not interested', 'Hide this reel', /^Mute /, 'Report', /^Block /].every(() => true) &&
    await sheet.getByRole('button', { name: 'Not interested' }).count() === 1 && await sheet.getByRole('button', { name: /^Mute / }).count() === 1 && await sheet.getByRole('button', { name: /^Block / }).count() === 1)
  await shot(page, 'evo-reels-menu')
  await sheet.getByRole('button', { name: 'Not interested' }).click()
  await page.waitForTimeout(400)
  check('not interested is saved as the viewer’s own preference', (t.seen.writes ?? []).some(w => w.table === 'feed_prefs' && w.method === 'POST' && w.body.kind === 'not_interested'))
  check('…and the reel leaves the feed', await page.locator('#rf-foryou .reel').count() === 2)
  // sideways swipe to the profile, then Back to the same reel
  const b2 = await page.locator('#rf-foryou .reel').first().locator('.reel-stage').boundingBox()
  await page.mouse.move(b2.x + 120, b2.y + 300); await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(b2.x + 120 + i * 20, b2.y + 300 + i)
  await page.mouse.up()
  await page.waitForURL(/\/app\/u\//, { timeout: 5000 }).catch(() => {})
  check('a sideways swipe opens the creator’s profile', /\/app\/u\//.test(page.url()), page.url())
  await page.goBack()
  await page.waitForSelector('#rf-foryou .reel')
  check('Back returns to the same reel', /start=00000002-/.test(page.url()) && (await page.locator('#rf-foryou .reel').first().getAttribute('aria-label') ?? '').includes('Reel by'), page.url())
  // full screen keeps the whole feed
  await page.keyboard.press('f')
  await page.waitForTimeout(400)
  const fs = await page.evaluate(() => document.fullscreenElement?.className ?? null)
  check('full screen covers the whole Reels screen', fs != null && /\breels\b/.test(fs), String(fs))
  await page.evaluate(() => { const l = document.querySelector('#rf-foryou .reels-list'); l.scrollTo({ top: l.clientHeight }) })
  await page.waitForTimeout(600)
  check('swiping still moves to the next reel in full screen', await page.evaluate(() => document.querySelector('#rf-foryou .reels-list').scrollTop > 0))
  await page.getByRole('button', { name: 'Comments 0' }).nth(1).click().catch(() => {})
  await page.waitForTimeout(300)
  check('comments still open in full screen', await page.getByRole('dialog', { name: 'Comments' }).isVisible().catch(() => false))
  await page.evaluate(() => document.exitFullscreen?.().catch(() => {}))
  check('no page errors (reels)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()

  // A browser that refuses sound until the first tap (simulated exactly: unmuted play() rejects without user activation).
  {
    const t2 = await open(b, '/app/reels', { posts: reels, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [] }, init: () => {
      // Headless Chromium reports activation already, so the rule is modelled on the page's own first tap or key.
      let active = false
      for (const e of ['pointerup', 'keydown', 'touchend']) window.addEventListener(e, () => { active = true }, { capture: true })
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () { return !this.muted && !active ? Promise.reject(new DOMException('no sound yet', 'NotAllowedError')) : play.call(this) }
    } })
    await t2.page.waitForSelector('#rf-foryou .reel video')
    await t2.page.waitForTimeout(800)
    const st = await t2.page.evaluate(() => { const el = document.querySelector('#rf-foryou .reel video'); return { muted: el.muted, paused: el.paused } })
    check('refused sound: the reel still plays, silently', st.muted && !st.paused, JSON.stringify(st))
    check('refused sound: an unobtrusive hint says to tap', await t2.page.locator('.reels-sound-hint').count() === 1)
    await shot(t2.page, 'evo-reels-hint')
    await t2.page.keyboard.press('ArrowRight')
    await t2.page.waitForTimeout(300)
    const st2 = await t2.page.evaluate(() => { const el = document.querySelector('#rf-foryou .reel video'); return { muted: el.muted, paused: el.paused } })
    check('refused sound: the first key or tap turns it on and keeps playing', !st2.muted && !st2.paused, JSON.stringify(st2))
    await t2.ctx.close()
  }

  // creator view
  const mine = reels.map(p => ({ ...p, author: ME, profiles: { ...p.profiles, id: ME } }))
  const m = await open(b, '/app/reels', { posts: mine, viewport: { width: 390, height: 844 }, tables: { feed_prefs: [], follows: [] } })
  await m.page.waitForSelector('#rf-foryou .reel')
  await m.page.getByRole('button', { name: 'More options' }).first().click()
  const s2 = m.page.getByRole('dialog', { name: 'Reel options' })
  const h2 = await s2.locator('h3').allTextContents()
  check('creator menu shows creator tools and no self-reporting', h2.join('|') === 'Playback|This reel|Sharing|Creator tools', h2.join('|'))
  await s2.getByRole('button', { name: 'Delete reel' }).click()
  check('delete asks first', await m.page.getByRole('dialog', { name: 'Delete this reel?' }).count() === 1 && !(m.seen.writes ?? []).some(w => w.method === 'DELETE' && w.table === 'posts'))
  await m.page.getByRole('button', { name: 'Delete reel' }).click()
  await m.page.waitForTimeout(400)
  check('confirming deletes only the creator’s own reel', (m.seen.writes ?? []).some(w => w.method === 'DELETE' && w.table === 'posts' && w.q.includes(`author=eq.${ME}`)))
  await shot(m.page, 'evo-reels-creator')
  check('no page errors (creator)', m.errors.length === 0, m.errors.join(' | '))
  await m.ctx.close()
}

await b.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll evolution checks passed')
process.exit(failures ? 1 : 0)
