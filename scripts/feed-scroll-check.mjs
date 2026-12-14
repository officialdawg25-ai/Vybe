// Browser checks, MOCKED backend with real media (scripts/media-harness.mjs):
//  * the post-video viewer opened from a feed video moves up and down through the feed's other videos (swipe, wheel,
//    arrow keys), skipping photo posts; a swipe down on the first closes it; closing leaves the feed at the last one;
//    a like made in the viewer is the feed post's own like;
//  * Reels in "Play next" mode: scrolling back up to a reel that already played stays there (it starts again), even when
//    that reel was left at its very end; the app never pushes the viewer back down.
// Run: bash scripts/media-fixtures.sh <dir>; build with the mock env; vite preview on :4174;
//      MEDIA_DIR=<dir> CHROMIUM_PATH=… SHOTS=… node scripts/feed-scroll-check.mjs
import { launch, open, post, AUTHOR } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + JSON.stringify(detail) : ''}`); if (!ok) failed++ }
const id = n => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = n => new Date(Date.now() - n * 6e4).toISOString()
const vid = (n, file) => ({ ...post(id(n), { body: `Video post ${n}`, media: [{ path: `${AUTHOR}/${file}`, type: 'video' }], created_at: at(n) }), comments: [{ count: 0 }] })
const b = await launch()

// ---- 1. Feed videos, up and down inside the viewer
{
  const posts = [vid(1, 'clip.webm'), { ...post(id(2), { body: 'A photo', media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }], created_at: at(2) }), comments: [{ count: 0 }] }, vid(3, 'wide.webm'), vid(4, 'hd.webm')]
  const t = await open(b, '/app', { posts, tables: { comments: [] } })
  const errors = []; t.page.on('pageerror', e => errors.push(String(e)))
  await t.page.waitForSelector('.igp-slide video', { timeout: 15000 })
  await t.page.keyboard.press('Shift')
  await t.page.evaluate(() => document.querySelector('.igp-slide video')?.scrollIntoView({ block: 'center' })); await t.page.waitForTimeout(600)
  const v1 = await t.page.locator('.igp-slide video').first().boundingBox()
  await t.page.mouse.click(v1.x + v1.width / 2, v1.y + v1.height / 2)
  const pvv = t.page.locator('.pvv[role="dialog"]')
  await pvv.waitFor({ timeout: 6000 }).catch(async () => { await t.page.screenshot({ path: `${SHOTS}/feed-debug.png` }); console.log(errors, t.page.url()) })
  const file = () => t.page.evaluate(() => { const v = document.querySelector('.pvv-stage > video'); return v ? (v.currentSrc || v.src).split('?')[0].split('/').pop() : null })
  const settle = () => t.page.waitForFunction(() => { const v = document.querySelector('.pvv-stage > video'); return v && v.readyState >= 1 }, null, { timeout: 8000 }).catch(() => {})
  await settle()
  check('the viewer opens on the tapped video', /clip/.test(await file() ?? ''), await file())
  check('it says more videos are a swipe away', await pvv.locator('.pvv-more').count() === 1)
  const swipe = async dy => {
    const r = await pvv.locator('.pvl-tap').boundingBox()
    await t.page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await t.page.mouse.down()
    await t.page.mouse.move(r.x + r.width / 2, r.y + r.height / 2 + dy, { steps: 6 }); await t.page.mouse.up()
    await t.page.waitForTimeout(500); await settle()
  }
  await swipe(-220)
  check('swipe up: the next video in the feed (the photo post in between is skipped)', /wide/.test(await file() ?? ''), await file())
  await t.page.screenshot({ path: `${SHOTS}/feed-viewer-next.png` })
  await t.page.mouse.move(195, 300); await t.page.mouse.wheel(0, 300); await t.page.waitForTimeout(600); await settle()
  check('the wheel moves on too', /hd/.test(await file() ?? ''), await file())
  await t.page.mouse.wheel(0, 300); await t.page.waitForTimeout(600)
  check('at the last feed video it stays put', /hd/.test(await file() ?? ''), await file())
  await t.page.waitForTimeout(800)
  await swipe(220)
  check('swipe down: back to the previous one', /wide/.test(await file() ?? ''), await file())
  await pvv.locator('.pvv-bar').getByRole('button', { name: 'Like' }).click()
  await t.page.waitForTimeout(400)
  check('a like in the viewer is that feed post’s like (saved, and shown on the post)', t.seen.inserts.some(x => x.table === '/rest/v1/reactions' && x.post_id === id(3))
    && await pvv.locator('.pvv-bar').getByRole('button', { name: 'Unlike' }).count() === 1, t.seen.inserts.map(x => x.post_id))
  await t.page.keyboard.press('ArrowUp'); await t.page.waitForTimeout(500); await settle()
  check('↑ goes back to the first video', /clip/.test(await file() ?? ''), await file())
  await t.page.keyboard.press('ArrowDown'); await t.page.waitForTimeout(500); await settle()
  check('↓ goes to the next one', /wide/.test(await file() ?? ''), await file())
  await pvv.getByRole('button', { name: 'Close' }).click()
  await t.page.waitForTimeout(600)
  const inView = await t.page.evaluate(i => { const v = [...document.querySelectorAll('.igp')].find(e => e.textContent.includes(i)); if (!v) return null; const r = v.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0 }, 'Video post 3')
  check('closing leaves the feed at the video last watched', await pvv.count() === 0 && inView === true, inView)
  // swipe down on the first one closes
  const v1b = await t.page.locator('.igp-slide video').first().boundingBox()
  await t.page.evaluate(() => document.querySelector('.igp-slide video')?.scrollIntoView({ block: 'center' })); await t.page.waitForTimeout(600)
  const v1c = await t.page.locator('.igp-slide video').first().boundingBox()
  await t.page.mouse.click(v1c.x + v1c.width / 2, v1c.y + v1c.height / 2)
  await pvv.waitFor({ timeout: 6000 }).catch(() => {}); await settle()
  await swipe(220)
  check('swipe down on the first feed video closes the viewer', await pvv.count() === 0, Boolean(v1b))
  check('no page errors (feed viewer)', errors.length === 0, errors)
  await t.ctx.close()
}

// ---- 2. Reels: scrolling back up after a reel has played
{
  const reels = [1, 2, 3, 4].map(n => post(id(10 + n), { media: [{ path: `${AUTHOR}/clip.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg` }], reel: true, created_at: at(n) }))
  const t = await open(b, '/app/reels', { posts: reels, storage: { 'vybe:reels-prefs': JSON.stringify({ autoNext: true }) } })
  const errors = []; t.page.on('pageerror', e => errors.push(String(e)))
  await t.page.waitForSelector('.reel video', { timeout: 15000 })
  await t.page.keyboard.press('x')
  const pos = () => t.page.evaluate(() => { const l = document.querySelector('.reels-list'); return Math.round(l.scrollTop / l.clientHeight) })
  const wheel = async d => { await t.page.mouse.move(195, 400); await t.page.mouse.wheel(0, d * 844); await t.page.waitForTimeout(1200) }
  await t.page.waitForFunction(() => { const l = document.querySelector('.reels-list'); return l && l.scrollTop / l.clientHeight > 0.9 }, null, { timeout: 20000 }).catch(() => {})
  check('Play next: a reel that finishes moves on by itself', await pos() === 1)
  await wheel(-1)
  check('scrolling back up to the reel that just played stays there', await pos() === 0)
  const restarted = await t.page.evaluate(() => { const v = document.querySelectorAll('.reel')[0].querySelector('video'); return v ? v.currentTime : -1 })
  await t.page.waitForTimeout(1500)
  check('and it plays again from the start, without throwing the viewer back down', restarted < 1.5 && await pos() === 0, { restarted, pos: await pos() })
  // A reel left at its very end (as after a reload near the end) must not bounce either.
  await wheel(1)
  await t.page.evaluate(() => { const v = document.querySelectorAll('.reel')[0].querySelector('video'); if (v && v.duration) { v.pause(); v.currentTime = v.duration - 0.05 } })
  await wheel(-1)
  await t.page.waitForTimeout(1500)
  check('a reel left at its very end, scrolled back to, starts over and stays', await pos() === 0, await pos())
  check('no page errors (reels)', errors.length === 0, errors)
  await t.ctx.close()
}

// ---- 3. A post's song starts with its viewpoint (photo or video), not when most of a long post is on screen
{
  const long = 'A long caption, the kind a poll, a quiz or a vibe choice makes. '.repeat(60)
  const songPosts = [
    { ...post(id(21), { body: 'First', media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }], created_at: at(1) }), comments: [{ count: 0 }] },
    { ...post(id(22), { body: long, song: true, media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }], created_at: at(2) }), comments: [{ count: 0 }] },
    { ...post(id(23), { body: 'With a video and a song', song: true, media: [{ path: `${AUTHOR}/clip.webm`, type: 'video' }], created_at: at(3) }), comments: [{ count: 0 }] },
  ]
  const spy = () => {
    window.__aud = new Set(); window.__ev = []
    const o = HTMLMediaElement.prototype.play
    // Song players are not in the page, so their events are watched on each one.
    const watch = a => { if (window.__aud.has(a)) return; window.__aud.add(a); a.addEventListener('playing', () => window.__ev.push(['AUDIO', performance.now()])) }
    HTMLMediaElement.prototype.play = function () { if (this instanceof HTMLAudioElement) watch(this); return o.apply(this, arguments) }
    const load = HTMLMediaElement.prototype.load
    HTMLMediaElement.prototype.load = function () { if (this instanceof HTMLAudioElement) watch(this); return load.apply(this, arguments) }
    document.addEventListener('playing', e => { if (e.target.tagName === 'VIDEO') window.__ev.push(['VIDEO', performance.now()]) }, true)
  }
  const t = await open(b, '/app', { posts: songPosts, tables: { comments: [] }, init: spy })
  const errors = []; t.page.on('pageerror', e => errors.push(String(e)))
  await t.page.waitForSelector('[data-song-post]', { timeout: 15000 })
  await t.page.keyboard.press('Shift')
  const songOn = () => t.page.evaluate(() => [...window.__aud].some(a => !a.paused && /song/.test(a.currentSrc || a.src)))
  await t.page.evaluate(() => document.querySelector('.igp')?.scrollIntoView({ block: 'start' })); await t.page.waitForTimeout(1200)
  check('the next post’s song is loaded ahead, before it reaches the screen', await t.page.evaluate(() => [...window.__aud].some(a => /song/.test(a.currentSrc || a.src) && a.paused)) && !(await songOn()))
  // Bring the tall post's photo fully into view: far less than 60% of the whole post is on screen.
  const share = await t.page.evaluate(i => {
    const card = [...document.querySelectorAll('[data-song-post]')].find(c => c.dataset.songPost === i)
    // A poll, quiz or vibe choice makes a post taller than the screen: stand one in under the photo.
    const tall = document.createElement('div'); tall.style.height = '1400px'; tall.className = 'stand-in-poll'
    card.querySelector('.igp-media').after(tall)
    card.querySelector('.igp-media').scrollIntoView({ block: 'center' })
    const r = card.getBoundingClientRect(), vis = Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top))
    return vis / r.height
  }, id(22))
  await t.page.waitForFunction(() => [...window.__aud].some(a => !a.paused && /song/.test(a.currentSrc || a.src)), null, { timeout: 2000 }).catch(() => {})
  check('a long post (poll, quiz, long caption) plays its song as soon as its photo is in view', share < 0.6 && await songOn(), { postOnScreen: share })
  // A video post: song and video start together.
  await t.page.evaluate(() => { window.__ev = [] })
  await t.page.evaluate(i => [...document.querySelectorAll('[data-song-post]')].find(c => c.dataset.songPost === i).querySelector('.igp-media').scrollIntoView({ block: 'center' }), id(23))
  await t.page.waitForTimeout(2500)
  const ev = await t.page.evaluate(() => window.__ev)
  const vT = ev.find(e => e[0] === 'VIDEO')?.[1], aT = ev.find(e => e[0] === 'AUDIO')?.[1]
  check('a video post’s song starts with its video (within half a second)', vT != null && aT != null && Math.abs(aT - vT) < 500, ev)
  check('only one song plays at a time', await t.page.evaluate(() => [...window.__aud].filter(a => !a.paused).length) === 1)
  check('no page errors (songs)', errors.length === 0, errors)
  await t.ctx.close()
}

await b.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
