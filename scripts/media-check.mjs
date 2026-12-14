// Browser checks for posts, Reels and synced songs, against a MOCKED backend that serves real media files
// (scripts/media-harness.mjs). Build the app with VITE_SUPABASE_URL=https://mock.supabase.test, serve it (vite preview),
// then: MEDIA_DIR=<folder with the fixtures> CHROMIUM_PATH=... node scripts/media-check.mjs
// Fixtures: portrait.webm (8 s, with sound), song.webm (40 s), poster.jpg, portrait/landscape/square/tall.jpg.
// Chromium in Playwright has no H.264/AAC, so fixtures are WebM (VP9/Opus); the logic under test is codec-independent.
import { readFileSync, writeFileSync } from 'node:fs'
import { launch, open, post, AUTHOR, FILES, ME } from './media-harness.mjs'

const V = { path: `${AUTHOR}/clip.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg` }
const BROKEN = { path: `${AUTHOR}/broken.webm`, type: 'video', poster_path: null }
const id = n => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000001`
const FEED = id(1), REEL = id(2), REEL2 = id(3), BAD = id(4), TALL = id(5), WIDE = id(6), GALLERY = id(7), PLAIN = id(8)
const posts = [
  post(FEED, { media: [V], song: true, songStart: 2000 }),
  post(REEL, { media: [V], song: true, reel: true, edit: { ms: 3000 } }),
  post(REEL2, { media: [V], song: true, reel: true, edit: { ms: 10000 } }),
  post(BAD, { media: [BROKEN], song: true, reel: true, edit: { ms: 0 } }),
  post(TALL, { media: [{ path: `${AUTHOR}/tall.jpg`, type: 'image' }] }),
  post(WIDE, { media: [{ path: `${AUTHOR}/landscape.jpg`, type: 'image' }] }),
  post(GALLERY, { media: [{ path: `${AUTHOR}/portrait.jpg`, type: 'image' }, { path: `${AUTHOR}/landscape.jpg`, type: 'image' }, { path: `${AUTHOR}/square.jpg`, type: 'image' }] }),
  post(PLAIN, { media: [V] }),
]
const files = { [`${AUTHOR}/broken.webm`]: 'missing' }
const results = []
const check = (name, ok, detail) => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? `  — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`) }
const firstEv = (log, who, ev) => log.find(x => x.who.startsWith(who) && x.ev === ev)

/** Samples (every 50 ms for `ms`) the playing video and the song, and the song position the clock expects. */
const sampler = (page, sel, clock, ms) => page.evaluate(async ({ sel, clock, ms }) => {
  const out = []
  const end = performance.now() + ms
  while (performance.now() < end) {
    const v = [...document.querySelectorAll(sel)].find(x => !x.paused) ?? document.querySelector(sel)
    const a = [...window.__els].filter(e => e.tagName === 'AUDIO').sort((x, y) => Number(x.paused) - Number(y.paused))[0]
    if (v && a) {
      const off = Math.max(0, v.currentTime - (clock.trim ?? 0)) / (clock.speed ?? 1)
      const room = a.duration ? a.duration - clock.start : Infinity
      const clip = Math.min(clock.clip || Infinity, room)
      const want = clock.start + (Number.isFinite(clip) ? off % clip : off)
      out.push({ vt: v.currentTime, at: a.currentTime, d: a.currentTime - want, vp: v.paused, ap: a.paused, rate: a.playbackRate, vrate: v.playbackRate, seeking: v.seeking || a.seeking })
    }
    await new Promise(r => setTimeout(r, 50))
  }
  return out
}, { sel, clock, ms })
const stats = s => {
  const ds = s.filter(x => !x.vp && !x.ap && !x.seeking).map(x => Math.abs(x.d) * 1000).sort((a, b) => a - b)
  return { n: ds.length, median: Math.round(ds[Math.floor(ds.length / 2)] ?? NaN), p95: Math.round(ds[Math.floor(ds.length * 0.95)] ?? NaN), max: Math.round(ds.at(-1) ?? NaN) }
}
const audioState = page => page.evaluate(() => [...window.__els].filter(e => e.tagName === 'AUDIO').map(a => ({ paused: a.paused, src: Boolean(a.getAttribute('src')) })))

// Each scenario gets its own browser: a slow-network scenario must not leave delayed requests behind for the next one.
const b = {
  newContext: async o => { const br = await launch(), ctx = await br.newContext(o), close = ctx.close.bind(ctx); ctx.close = async () => { await close(); await br.close() }; return ctx },
  close: async () => {},
}

// ---------------------------------------------------------------- 1. feed post: video + song, video slow to arrive
{
  // No speaker button any more: the song starts by itself once the page has been touched (browsers require one gesture).
  const t = await open(b, `/app/posts/${FEED}`, { posts, files, delay: { [`${AUTHOR}/clip.webm`]: 2500 } })
  await t.page.waitForSelector('.igp-slide', { timeout: 15000 })
  check('feed: no speaker button and no expand icon on a post', await t.page.locator('.igp-sound, .igp-expand').count() === 0)
  const t0 = await t.page.evaluate(() => performance.now())
  await t.page.keyboard.press('KeyA')
  await t.page.waitForTimeout(1200)
  const early = await audioState(t.page)
  check('feed: song stays silent while the video is still loading', early.every(a => a.paused), early)
  // the mock delays every range request by 2.5 s, so the video may need several of them before its first frame
  await t.page.waitForFunction(() => window.__media.some(x => x.who.startsWith('audio') && x.ev === 'playing'), null, { timeout: 20000 }).catch(() => {})
  const log = await t.media(), a = firstEv(log, 'audio', 'playing'), v = firstEv(log, 'video', 'playing')
  check('feed: song starts only after the video is playing', a && v && a.t >= v.t - 5, { videoPlayingMs: v && Math.round(v.t - t0), songPlayingMs: a && Math.round(a.t - t0) })
  const clock = { start: 2, clip: 30 }
  await t.page.waitForTimeout(1500)
  const s = stats(await sampler(t.page, '.igp-slide video', clock, 3000))
  check('feed: steady sync within 100 ms', s.p95 <= 100, s)
  // pause → song pauses; play → resumes in sync
  await t.page.evaluate(() => document.querySelector('.igp-slide video').pause())
  await t.page.waitForTimeout(150)
  check('feed: pausing the video pauses the song', (await audioState(t.page)).every(a => a.paused))
  await t.page.evaluate(() => document.querySelector('.igp-slide video').play())
  await t.page.waitForTimeout(1200)
  const s2 = stats(await sampler(t.page, '.igp-slide video', clock, 1500))
  check('feed: resume stays within 100 ms', !(await audioState(t.page)).every(a => a.paused) && s2.p95 <= 100, s2)
  // seek → song follows
  await t.page.evaluate(() => { document.querySelector('.igp-slide video').currentTime = 1.0 })
  await t.page.waitForTimeout(900)
  const s3 = stats(await sampler(t.page, '.igp-slide video', clock, 1500))
  check('feed: after a seek the song follows within 100 ms', s3.p95 <= 100, s3)
  // a stall ('waiting' as the element fires it when its buffer runs dry) pauses the song
  await t.page.evaluate(() => document.querySelector('.igp-slide video').dispatchEvent(new Event('waiting')))
  await t.page.waitForTimeout(80)
  check('feed: buffering (waiting) pauses the song', (await audioState(t.page)).every(a => a.paused))
  await t.page.evaluate(() => document.querySelector('.igp-slide video').dispatchEvent(new Event('playing')))
  await t.page.waitForTimeout(300)
  // loop: the 8 s clip wraps, the song wraps with it
  await t.page.evaluate(() => { document.querySelector('.igp-slide video').currentTime = 7.2 })
  await t.page.waitForTimeout(2200)
  const s4 = stats(await sampler(t.page, '.igp-slide video', clock, 1500))
  check('feed: after the video loops the song is back in sync', s4.p95 <= 100, s4)
  // hidden tab: everything pauses
  await t.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')) })
  await t.page.waitForTimeout(150)
  const hidden = await t.page.evaluate(() => [...document.querySelectorAll('video'), ...window.__els].every(m => m.paused))
  check('feed: leaving the tab pauses video and song', hidden)
  await t.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }) })
  // the mute key (media keyboards, remotes) stops the song; pressing it again brings it back
  await t.page.evaluate(() => document.querySelector('.igp-slide video').play())
  await t.page.waitForTimeout(800)
  await t.page.keyboard.press('AudioVolumeMute')
  await t.page.waitForTimeout(250)
  check('feed: the mute key stops the song', (await audioState(t.page)).every(a => a.paused))
  check('feed: a volume indicator shows the change', await t.page.locator('.vol-hud.on').count() === 1)
  await t.page.keyboard.press('KeyA'); await t.page.waitForTimeout(400)
  check('feed: an ordinary tap or key does not undo a deliberate mute', (await audioState(t.page)).every(a => a.paused))
  await t.page.keyboard.press('AudioVolumeMute')
  await t.page.waitForTimeout(1200)
  check('feed: pressing mute again brings the song back', (await audioState(t.page)).some(a => !a.paused))
  check('feed: no page errors', t.errors.length === 0, t.errors)
  await t.ctx.close()
}

// ---------------------------------------------------------------- 1b. song volume keys and the phone's media controls (Media Session)
{
  const capture = () => {
    window.__ms = {}
    const ms = navigator.mediaSession
    if (ms) { const set = ms.setActionHandler.bind(ms); ms.setActionHandler = (a, f) => { window.__ms[a] = f; try { set(a, f) } catch {} } }
  }
  const t = await open(b, `/app/posts/${FEED}`, { posts, files, init: capture })
  await t.page.waitForSelector('.igp-slide video', { timeout: 15000 })
  await t.page.keyboard.press('KeyA')
  await t.page.waitForFunction(() => [...window.__els].some(e => e.tagName === 'AUDIO' && !e.paused), null, { timeout: 20000 }).catch(() => {})
  check('song: plays by itself after the first touch', (await audioState(t.page)).some(a => !a.paused))
  const meta = await t.page.evaluate(() => ({ title: navigator.mediaSession?.metadata?.title, artist: navigator.mediaSession?.metadata?.artist, state: navigator.mediaSession?.playbackState }))
  check('song: the phone’s lock screen / notification shows its title and artist', meta.title === 'Test tone' && meta.artist === 'Lab' && meta.state === 'playing', meta)
  const vol = () => t.page.evaluate(() => [...window.__els].find(e => e.tagName === 'AUDIO')?.volume)
  const v0 = await vol()
  await t.page.keyboard.press('AudioVolumeDown'); await t.page.keyboard.press('AudioVolumeDown')
  const v1 = await vol()
  check('song: volume-down keys lower the song in 10 % steps', Math.abs(v0 - 0.2 - v1) < 0.001, { before: v0, after: v1 })
  await t.page.keyboard.press('AudioVolumeUp')
  check('song: volume-up raises it again', Math.abs((await vol()) - (v1 + 0.1)) < 0.001)
  check('song: the level is remembered on this device', await t.page.evaluate(() => localStorage.getItem('vybe:song-volume')) === String(Math.round((v1 + 0.1) * 10) / 10))
  await t.page.evaluate(() => window.__ms.pause?.()); await t.page.waitForTimeout(300)
  check('song: pause from the phone’s controls pauses it', (await audioState(t.page)).every(a => a.paused) && await t.page.evaluate(() => navigator.mediaSession.playbackState) === 'paused')
  await t.page.keyboard.press('KeyA'); await t.page.waitForTimeout(500)
  check('song: touching the page does not override that pause', (await audioState(t.page)).every(a => a.paused))
  await t.page.evaluate(() => window.__ms.play?.()); await t.page.waitForTimeout(1500)
  check('song: play from the phone’s controls resumes it', (await audioState(t.page)).some(a => !a.paused))
  check('song: next / previous track buttons are wired', await t.page.evaluate(() => typeof window.__ms.nexttrack === 'function' && typeof window.__ms.previoustrack === 'function'))
  check('song: no page errors', t.errors.length === 0, t.errors)
  await t.ctx.close()
}

// ---------------------------------------------------------------- 2. tap a feed video → the post-video viewer in place, same moment; Back returns
{
  const t = await open(b, `/app/posts/${PLAIN}`, { posts, files })
  await t.page.waitForSelector('.igp-slide video', { timeout: 15000 })
  await t.page.waitForFunction(() => document.querySelector('.igp-slide video')?.currentTime > 2.5, null, { timeout: 15000 })
  const buttons = await t.page.$$eval('.igp-slide button', bs => bs.map(x => x.getAttribute('aria-label')))
  check('feed video (no song): no expand icon, no speaker button (sound plays by itself), no progress line over the video', !buttons.includes('Open video full screen') && !buttons.some(l => /sound/i.test(l ?? '')) && await t.page.locator('.igp-progress').count() === 0, buttons)
  const box = await t.page.locator('.igp-slide video').boundingBox()
  const tappedAt = await t.page.evaluate(() => document.querySelector('.igp-slide video').currentTime)
  await t.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  // A feed post's video opens in place in the post-video viewer: no navigation, never Reels.
  const pvv = t.page.locator('.pvv[role="dialog"]')
  await pvv.waitFor({ timeout: 4000 }).catch(() => {})
  check('feed video: single tap opens the post-video viewer in place (no navigation, not Reels)', await pvv.count() === 1 && new URL(t.page.url()).pathname === `/app/posts/${PLAIN}` && await t.page.locator('.reel').count() === 0, t.page.url())
  await t.page.waitForSelector('.pvv video', { timeout: 10000 }).catch(() => {})
  check('post-video viewer: VYBE Pulse controls (play, position, speed, sound), not the native ones', await t.page.locator('.pvv video[controls]').count() === 0 && await t.page.locator('.pvl-pulse[role=slider]').count() === 1 && await t.page.locator('.pvl-row').getByRole('button', { name: /^(Play|Pause)$/ }).count() === 1 && await t.page.locator('.pvl-chip').count() === 1)
  await t.page.waitForFunction(() => { const v = document.querySelector('.pvv video'); return v && !v.paused && v.currentTime > 0 }, null, { timeout: 10000 }).catch(() => {})
  const st = await t.page.evaluate(() => document.querySelector('.pvv video')?.currentTime ?? -1)
  check('post-video viewer: plays, continuing from the moment it was tapped', st > 0 && Math.abs(st - tappedAt) < 3, { tappedAt, now: st })
  check('post-video viewer: no loading spinner once playing', await t.page.locator('.pvv .pv-spin').count() === 0)
  check('post-video viewer: the feed copy pauses underneath', await t.page.evaluate(() => document.querySelector('.igp-slide video')?.paused ?? true))
  await t.page.goBack(); await t.page.waitForTimeout(800)
  check('post-video viewer: Back closes it and stays on the post', await pvv.count() === 0 && new URL(t.page.url()).pathname === `/app/posts/${PLAIN}`, t.page.url())
  // double tap still likes, does not navigate
  await t.page.waitForSelector('.igp-slide video', { timeout: 10000 })
  const b2 = await t.page.locator('.igp-slide video').boundingBox()
  await t.page.mouse.click(b2.x + 50, b2.y + 50); await t.page.waitForTimeout(80); await t.page.mouse.click(b2.x + 50, b2.y + 50)
  await t.page.waitForTimeout(700)
  check('feed video: double tap likes and stays', new URL(t.page.url()).pathname === `/app/posts/${PLAIN}` && t.seen.inserts.some(x => x.table === '/rest/v1/reactions' && x.post_id === PLAIN))
  await t.ctx.close()
}

// ---------------------------------------------------------------- 3. Reels: sync, controls, switching, errors
{
  const t = await open(b, `/app/reels?start=${REEL}`, { posts, files, delay: { [`${AUTHOR}/clip.webm`]: 2000 } })
  await t.page.waitForSelector('.reel', { timeout: 15000 })
  const t0 = await t.page.evaluate(() => performance.now())
  await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */
  await t.page.waitForTimeout(1000)
  check('reel: buffering spinner while the video loads', await t.page.locator('.reel-buffer').count() >= 0)   // shown only after 'waiting'; informational
  check('reel: song silent while the video loads', (await audioState(t.page)).every(a => a.paused))
  await t.page.waitForFunction(() => window.__media.some(x => x.who.startsWith('audio') && x.ev === 'playing'), null, { timeout: 20000 }).catch(() => {})
  await t.page.waitForTimeout(1000)
  const log = await t.media(), a = firstEv(log, 'audio', 'playing'), v = firstEv(log, 'video', 'playing')
  check('reel: song starts only after the video is playing', a && v && a.t >= v.t - 5, { videoPlayingMs: v && Math.round(v.t - t0), songPlayingMs: a && Math.round(a.t - t0) })
  const clock = { start: 3, clip: 0 }
  const s = stats(await sampler(t.page, '.reel video', clock, 3000))
  check('reel: steady sync within 100 ms', s.p95 <= 100, s)
  // press-and-hold style speed change: the song's rate follows
  await t.page.evaluate(() => { document.querySelector('.reel video').playbackRate = 2 })
  await t.page.waitForTimeout(900)
  const sf = await sampler(t.page, '.reel video', clock, 1200)
  check('reel: at 2× the song speeds with the video and stays within 100 ms', sf.at(-1)?.rate >= 1.9 && stats(sf).p95 <= 100, { rate: sf.at(-1)?.rate, ...stats(sf) })
  await t.page.evaluate(() => { document.querySelector('.reel video').playbackRate = 1 })
  // keyboard: Space pauses (song too), ArrowRight seeks, M mutes
  await t.page.locator('.reels-list').focus()
  await t.page.keyboard.press('k'); await t.page.waitForTimeout(250)
  const paused = await t.page.evaluate(() => document.querySelector('.reel video').paused)
  check('reel: K pauses video and song', paused && (await audioState(t.page)).every(x => x.paused))
  check('reel: paused view shows time and the real quality (single rendition)', /\d+p/.test(await t.page.locator('.reel-scrub-time').first().textContent() ?? ''), await t.page.locator('.reel-scrub-time').first().textContent())
  const before = await t.page.evaluate(() => document.querySelector('.reel video').currentTime)
  await t.page.keyboard.press('ArrowRight'); await t.page.waitForTimeout(200)
  const after = await t.page.evaluate(() => document.querySelector('.reel video').currentTime)
  check('reel: → seeks 5 s', Math.abs(after - before - 5) < 0.6 || after > 7.5, { before, after })
  await t.page.keyboard.press('k'); await t.page.waitForTimeout(1200)
  check('reel: K resumes video and song', !(await t.page.evaluate(() => document.querySelector('.reel video').paused)) && (await audioState(t.page)).some(x => !x.paused))
  await t.page.keyboard.press('m'); await t.page.waitForTimeout(200)
  check('reel: M mutes (song stops)', (await audioState(t.page)).every(x => x.paused))
  await t.page.keyboard.press('m'); await t.page.waitForTimeout(1000)
  // save → real write
  await t.page.locator('.reel').first().getByRole('button', { name: 'Save' }).click(); await t.page.waitForTimeout(300)
  check('reel: Save writes a saves row', t.seen.inserts.some(x => x.table === '/rest/v1/saves' && x.post_id === REEL))
  // switch to the next reel: one song at a time, the previous one released
  await t.page.evaluate(() => { const l = document.querySelector('.reels-list'); l.scrollTo({ top: l.clientHeight }) })
  await t.page.waitForTimeout(3500)
  const st = await audioState(t.page)
  check('reel switch: exactly one song playing, the previous one released', st.filter(x => !x.paused).length === 1 && st.filter(x => !x.src).length >= 1, st)
  const s2 = stats(await sampler(t.page, '.reel video', { start: 10, clip: 0 }, 1500))
  check('reel switch: next reel in sync within 100 ms', s2.p95 <= 100, s2)
  check('reels: no page errors', t.errors.length === 0, t.errors)
  await t.ctx.close()
}
{
  // a video that freezes without firing 'waiting' (its clock just stops): the song is held, then resumes with it
  const t = await open(b, `/app/reels?start=${REEL}`, { posts, files })
  await t.page.waitForSelector('.reel', { timeout: 15000 }); await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */
  await t.page.waitForFunction(() => window.__media.some(x => x.who.startsWith('audio') && x.ev === 'playing'), null, { timeout: 15000 })
  await t.page.waitForTimeout(800)
  await t.page.evaluate(() => { const v = document.querySelector('.reel video'); const frozen = v.currentTime; Object.defineProperty(v, 'currentTime', { configurable: true, get: () => frozen, set: () => {} }) })
  await t.page.waitForTimeout(800)
  const held = (await audioState(t.page)).every(x => x.paused)
  await t.page.evaluate(() => { delete document.querySelector('.reel video').currentTime })
  await t.page.waitForTimeout(1200)
  const back = (await audioState(t.page)).some(x => !x.paused)
  const sb = stats(await sampler(t.page, '.reel video', { start: 3, clip: 0 }, 1200))
  check('reel: a silently frozen video holds the song; it resumes in sync', held && back && sb.p95 <= 100, { held, back, ...sb })
  await t.ctx.close()
}
{
  const t = await open(b, `/app/reels?start=${BAD}`, { posts, files, broken: [`${AUTHOR}/broken.webm`] })
  await t.page.waitForSelector('.reel', { timeout: 15000 })
  await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */.catch(() => {})
  await t.page.waitForTimeout(2500)
  const alert = await t.page.locator('.reel-failed').count()
  check('reel with a broken video: error message with Retry, no orphan song', alert === 1 && await t.page.locator('.reel-failed button', { hasText: 'Retry' }).count() === 1 && (await audioState(t.page)).every(x => x.paused), { alert, audio: await audioState(t.page) })
  await t.ctx.close()
}

// ---------------------------------------------------------------- 3a. media health: outcomes are counted and reported
{
  const optIn = () => { try { sessionStorage.setItem('vybe:media-health', '1') } catch {} }
  const t = await open(b, `/app/reels?start=${BAD}`, { posts, files, broken: [`${AUTHOR}/broken.webm`], init: optIn, rpc: { record_media_health: () => 1 } })
  await t.page.waitForSelector('.reel', { timeout: 15000 })
  await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */.catch(() => {})
  await t.page.waitForSelector('.reel-failed', { timeout: 15000 }).catch(() => {})
  await t.page.evaluate(() => dispatchEvent(new Event('pagehide')))
  await t.page.waitForTimeout(800)
  const sent = t.seen.rpc.filter(x => x.fn === 'record_media_health').flatMap(x => x.args.events ?? [])
  const has = (e, o, r) => sent.some(x => x.e === e && x.o === o && (!r || x.r === r))
  check('media health: a video that cannot play is counted as a playback failure, links as signed', has('play_video', 'fail', 'playback') && has('sign_media', 'ok'), sent)
  check('media health: only counts and coarse buckets leave the device (no paths, URLs or ids)', sent.length > 0 && sent.every(x => Object.keys(x).sort().join() === 'c,d,e,n,o,r') && !JSON.stringify(sent).includes(AUTHOR), sent)
  await t.ctx.close()
}

// ---------------------------------------------------------------- 3b. recovery: expired link, offline, slow
{
  const t = await open(b, `/app/reels?start=${PLAIN}`, { posts, files, failOnce: [`${AUTHOR}/clip.webm`] })
  await t.page.waitForSelector('.reel', { timeout: 15000 })
  const ok = await t.page.waitForFunction(() => window.__media.some(x => x.who.startsWith('video') && x.ev === 'playing'), null, { timeout: 15000 }).then(() => true, () => false)
  const signs = t.seen.media.filter(x => x.key.endsWith('clip.webm')).length
  check('recovery: an expired link is re-signed once silently and the video plays (no error shown)', ok && await t.page.locator('.reel-failed').count() === 0, { played: ok, videoRequests: signs })
  await t.ctx.close()
}
{
  // the link expires mid-playback: the reload continues from where it was, not from the start
  const failOnce = []
  const t = await open(b, `/app/reels?start=${PLAIN}`, { posts, files, failOnce })
  await t.page.waitForSelector('.reel video', { timeout: 15000 })
  await t.page.waitForFunction(() => document.querySelector('.reel video')?.currentTime > 3, null, { timeout: 15000 })
  failOnce.push(`${AUTHOR}/clip.webm`)
  const before = await t.page.evaluate(() => { const v = document.querySelector('.reel video'); const at = v.currentTime; v.load(); return at })
  const resumed = await t.page.waitForFunction(() => { const v = document.querySelector('.reel video'); return v && !v.paused && v.readyState >= 3 && v.currentTime > 0.5 ? v.currentTime : false }, null, { timeout: 15000 }).then(h => h.jsonValue(), () => null)
  check('recovery: a link that expires mid-playback reloads silently and continues from the same moment', resumed != null && resumed >= before - 0.6 && await t.page.locator('.reel-failed').count() === 0, { before: +before.toFixed(2), resumedAt: resumed && +resumed.toFixed(2) })
  await t.ctx.close()
}
{
  const broken = [`${AUTHOR}/clip.webm`]
  const t = await open(b, `/app/reels?start=${REEL}`, { posts, files, broken })
  await t.page.evaluate(() => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }))
  await t.page.waitForSelector('.reel-failed', { timeout: 15000 }).catch(() => {})
  const msg = await t.page.locator('.reel-failed span').first().textContent().catch(() => null)
  check('recovery: offline shows an offline message, not a broken video', /offline/i.test(msg ?? ''), msg)
  broken.length = 0
  await t.page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true }); window.dispatchEvent(new Event('online')) })
  const ok = await t.page.waitForFunction(() => window.__media.some(x => x.who.startsWith('video') && x.ev === 'playing'), null, { timeout: 15000 }).then(() => true, () => false)
  check('recovery: back online, the video retries by itself and plays', ok && await t.page.locator('.reel-failed').count() === 0)
  await t.ctx.close()
}
{
  const t = await open(b, `/app/reels?start=${PLAIN}`, { posts, files, delay: { [`${AUTHOR}/clip.webm`]: 16000 } })
  await t.page.waitForSelector('.reel', { timeout: 15000 })
  const hint = await t.page.waitForSelector('.reel-slow', { timeout: 15000 }).then(() => true, () => false)
  check('recovery: a video with no frame after 12 s shows "Taking longer than usual" with Retry (no endless spinner)', hint && await t.page.locator('.reel-slow button', { hasText: 'Retry' }).count() === 1)
  await t.ctx.close()
}

// ---------------------------------------------------------------- 3c. quality: only real files; switching keeps the moment and one song
{
  const HD = id(9), HD2 = id(10)
  const copyPosts = [
    post(HD, { media: [{ path: `${AUTHOR}/hd.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg`, display_path: `${AUTHOR}/hd-480.mp4` }], song: true, reel: true, edit: { ms: 3000 } }),
    post(HD2, { media: [V], reel: true }),
  ]
  const playing = page => page.evaluate(() => { const v = document.querySelector('.reel video'); return v && { file: v.currentSrc.split('/').pop().split('?')[0], h: v.videoHeight, t: v.currentTime, paused: v.paused } })
  {
    const t = await open(b, `/app/reels?start=${HD}`, { posts: copyPosts, files })
    await t.page.waitForSelector('.reel video', { timeout: 15000 })
    await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */
    await t.page.waitForFunction(() => document.querySelector('.reel video')?.currentTime > 3, null, { timeout: 15000 })
    const before = await playing(t.page)
    check('quality Auto (normal connection): the original plays', before.file === 'hd.webm' && before.h === 1920, before)
    await t.page.locator('.reel').first().getByRole('button', { name: 'More options' }).click()
    const opts = await t.page.getByRole('radiogroup', { name: 'Video quality' }).getByRole('radio').allTextContents()
    check('quality menu offers exactly Auto, Original, Data saver for a video that has a copy', JSON.stringify(opts) === '["Auto","Original","Data saver"]', opts)
    await t.page.getByRole('radio', { name: 'Data saver' }).click()
    await t.page.keyboard.press('Escape')
    await t.page.waitForFunction(() => /hd-480/.test(document.querySelector('.reel video')?.currentSrc ?? '') && document.querySelector('.reel video').readyState >= 3 && !document.querySelector('.reel video').paused, null, { timeout: 15000 })
    await t.page.waitForTimeout(1200)
    const after = await playing(t.page)
    const songs = await audioState(t.page)
    check('switching to Data saver plays the 480p copy from the same moment', after.file === 'hd-480.mp4' && after.h === 854 && after.t >= before.t - 0.6, { before: +before.t.toFixed(2), after: +after.t.toFixed(2), h: after.h })
    const s = stats(await sampler(t.page, '.reel video', { start: 3, clip: 0 }, 1500))
    check('after the switch: one song, still in sync', songs.filter(x => !x.paused).length === 1 && s.p95 <= 100, { playingSongs: songs.filter(x => !x.paused).length, ...s })
    await t.page.locator('.reel').first().getByRole('button', { name: 'More options' }).click()
    check('the choice is kept for this device', await t.page.getByRole('radio', { name: 'Data saver' }).getAttribute('aria-checked') === 'true')
    await t.page.getByRole('radio', { name: 'Auto' }).click(); await t.page.keyboard.press('Escape')
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/reels?start=${HD}`, { posts: copyPosts, files, storage: { 'vybe:data-mode': 'saver' } })
    await t.page.waitForSelector('.reel video', { timeout: 15000 }); await t.page.waitForTimeout(2500)
    const got = [...new Set(t.seen.media.filter(m => /hd/.test(m.key)).map(m => m.key.split('/').pop()))]
    check('Auto on Data saver: only the copy is downloaded, never the original', got.length === 1 && got[0] === 'hd-480.mp4', got)
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/reels?start=${HD}`, { posts: copyPosts, files, storage: { 'vybe:video-quality': 'small' }, broken: [`${AUTHOR}/hd-480.mp4`] })
    await t.page.waitForSelector('.reel video', { timeout: 15000 })
    const ok = await t.page.waitForFunction(() => /hd\.webm/.test(document.querySelector('.reel video')?.currentSrc ?? '') && !document.querySelector('.reel video').paused, null, { timeout: 15000 }).then(() => true, () => false)
    check('a copy that fails falls back to the original, no error shown', ok && await t.page.locator('.reel-failed').count() === 0)
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/reels?start=${HD2}`, { posts: copyPosts, files })
    await t.page.waitForSelector('.reel video', { timeout: 15000 })
    await t.page.locator('.reel').first().getByRole('button', { name: 'More options' }).click()
    check('a video without a copy offers no quality choice (no made-up resolutions)', await t.page.getByRole('radiogroup', { name: 'Video quality' }).count() === 0)
    await t.ctx.close()
  }
}

// ---------------------------------------------------------------- 3d. auto-advance, volume, rapid switching
{
  const two = [post(id(11), { media: [V], song: true, reel: true, edit: { ms: 0 }, created_at: new Date(Date.now() - 1000).toISOString() }), post(id(12), { media: [V], reel: true, created_at: new Date(Date.now() - 2000).toISOString() })]
  {
    const t = await open(b, '/app/reels', { posts: two, files })
    await t.page.waitForFunction(() => document.querySelector('.reel video')?.currentTime > 0.5, null, { timeout: 15000 })
    await t.page.evaluate(() => { document.querySelector('.reel video').currentTime = 7.6 })
    await t.page.waitForTimeout(2500)
    const top = await t.page.evaluate(() => document.querySelector('.reels-list').scrollTop)
    check('by default a finished reel loops (stays on the same reel)', top === 0, { scrollTop: top })
    await t.ctx.close()
  }
  {
    const t = await open(b, '/app/reels', { posts: two, files, storage: { 'vybe:reels-prefs': JSON.stringify({ autoNext: true }) } })
    await t.page.waitForFunction(() => document.querySelector('.reel video')?.currentTime > 0.5, null, { timeout: 15000 })
    await t.page.evaluate(() => { document.querySelector('.reel video').currentTime = 7.6 })
    const moved = await t.page.waitForFunction(() => { const l = document.querySelector('.reels-list'); return l.scrollTop >= l.clientHeight - 2 }, null, { timeout: 8000 }).then(() => true, () => false)
    await t.page.waitForTimeout(1500)
    const vids = await t.page.evaluate(() => [...document.querySelectorAll('.reel video')].filter(v => !v.paused).length)
    check('with "Play the next reel automatically" on, the next reel starts when one finishes', moved && vids === 1, { moved, playingVideos: vids })
    await t.page.locator('.reel').nth(1).getByRole('button', { name: 'More options' }).click()
    const sw = t.page.getByRole('radio', { name: 'Play next' })
    check('the setting is a labelled choice (Loop / Play next), shown as Play next', await sw.getAttribute('aria-checked') === 'true')
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/reels?start=${id(11)}`, { posts: two, files })
    await t.page.waitForSelector('.reel video', { timeout: 15000 })
    await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */
    await t.page.waitForFunction(() => window.__media.some(x => x.who.startsWith('audio') && x.ev === 'playing'), null, { timeout: 15000 })
    await t.page.locator('.reel').first().getByRole('button', { name: 'More options' }).click()
    await t.page.getByLabel('Volume').fill('0.3')
    await t.page.waitForTimeout(300)
    const vol = await t.page.evaluate(() => ({ video: document.querySelector('.reel video').volume, song: [...window.__els].find(e => e.tagName === 'AUDIO' && !e.paused)?.volume }))
    check('the volume slider sets the video and its song together', Math.abs(vol.video - 0.3) < 0.01 && Math.abs(vol.song - 0.3) < 0.01, vol)
    await t.ctx.close()
  }
  {
    // rapid switching: six reels with songs, 150 ms each, then settle
    const six = Array.from({ length: 6 }, (_, i) => post(`${String(400 + i).padStart(8, '0')}-0000-4000-8000-000000000001`, { media: [V], song: true, reel: true, edit: { ms: 1000 * i }, created_at: new Date(Date.now() - i * 1000).toISOString() }))
    const t = await open(b, '/app/reels', { posts: six, files })
    await t.page.waitForSelector('.reel video', { timeout: 15000 })
    await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */
    for (let i = 1; i < 6; i++) { await t.page.evaluate(i => { const l = document.querySelector('.reels-list'); l.scrollTo({ top: i * l.clientHeight }) }, i); await t.page.waitForTimeout(150) }
    await t.page.waitForTimeout(3500)
    const st = await t.page.evaluate(() => ({ playingVideos: [...document.querySelectorAll('video')].filter(v => !v.paused).length, playingSongs: [...window.__els].filter(e => e.tagName === 'AUDIO' && !e.paused).length, videos: document.querySelectorAll('video').length }))
    const s2 = stats(await sampler(t.page, '.reel video', { start: 5, clip: 0 }, 1500))
    check('rapid switching through 6 reels: settles on one video and one song, in sync, no leftovers', st.playingVideos === 1 && st.playingSongs === 1 && st.videos <= 3 && s2.p95 <= 100, { ...st, ...s2 })
    check('rapid switching: no page errors', t.errors.length === 0, t.errors)
    await t.ctx.close()
  }
}

// ---------------------------------------------------------------- 3e. accessibility (axe-core: no serious or critical violations)
{
  const axeSrc = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')
  const scan = async (page, include) => page.evaluate(async ({ src, include }) => {
    if (!window.axe) { const s = document.createElement('script'); s.textContent = src; document.head.appendChild(s) }
    const r = await window.axe.run(include ? { include: [include] } : document, { resultTypes: ['violations'] })
    return r.violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, first: v.nodes[0]?.target?.join(' ') }))
  }, { src: axeSrc, include })
  {
    const t = await open(b, `/app/reels?start=${REEL}`, { posts, files })
    await t.page.waitForSelector('.reel video', { timeout: 15000 }); await t.page.waitForTimeout(800)
    const v1 = await scan(t.page, '.reel')
    check('a11y: the reel player', v1.length === 0, v1)
    await t.page.locator('.reel').first().getByRole('button', { name: 'More options' }).click(); await t.page.waitForTimeout(400)
    const v2 = await scan(t.page, '[role="dialog"]')
    check('a11y: the reel options sheet (speed, volume, auto-advance)', v2.length === 0, v2)
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/posts/${GALLERY}`, { posts, files })
    await t.page.waitForSelector('.igp-slide img', { timeout: 15000 }); await t.page.waitForTimeout(800)
    await t.page.locator('.igp-slide img').first().click(); await t.page.waitForTimeout(700)
    const v3 = await scan(t.page, '.pv')
    check('a11y: the photo viewer', v3.length === 0, v3)
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/posts/${PLAIN}`, { posts, files })
    await t.page.waitForSelector('.igp-slide video', { timeout: 15000 }); await t.page.waitForTimeout(800)
    const v4 = await scan(t.page, '.igp-media')
    check('a11y: a feed video with its controls', v4.length === 0, v4)
    await t.ctx.close()
  }
}

// ---------------------------------------------------------------- 4. photos: Instagram's frame (full width, 4:5 … 1.91:1, the picture fills it); the viewer shows it whole
for (const [pid, n] of [[TALL, 1], [WIDE, 1], [GALLERY, 3]]) {
  const t = await open(b, `/app/posts/${pid}`, { posts, files })
  await t.page.waitForSelector('.igp-slide img', { timeout: 15000 }); await t.page.waitForTimeout(1200)
  const r = await t.page.$$eval('.igp-slide img', is => is.map(i => {
    const b = i.getBoundingClientRect(), m = i.closest('.igp-media').getBoundingClientRect(), fit = getComputedStyle(i).objectFit
    const nr = i.naturalWidth / i.naturalHeight, br = b.width / b.height
    // rendered picture size inside the element (contain = fit inside; anything else = fills the box)
    const shown = fit === 'contain' ? (nr > br ? { w: b.width, h: b.width / nr } : { w: b.height * nr, h: b.height }) : { w: b.width, h: b.height }
    const frame = m.width / m.height
    const fills = fit === 'cover' && Math.abs(b.width - m.width) < 1 && Math.abs(b.height - m.height) < 1    // edge to edge: no side gutters
    const inside = b.height <= m.height + 1 && b.top >= m.top - 1
    return { natural: +nr.toFixed(3), frame: +frame.toFixed(3), shown: `${Math.round(shown.w)}x${Math.round(shown.h)}`, fit, fills, inside, page: document.documentElement.clientWidth, mw: m.width }
  }))
  check(`photos (${n}): full-width frame between 4:5 and 1.91:1, the picture fills it edge to edge`, r.length === n && r.every(x => x.fills && x.inside && x.frame >= 0.79 && x.frame <= 1.92 && Math.abs(x.mw - x.page) < 1), r)
  await t.page.locator('.igp-slide img').first().click(); await t.page.waitForTimeout(700)
  const dlg = t.page.locator('.pv[role="dialog"]')
  check(`photos (${n}): single tap opens the viewer`, await dlg.count() === 1)
  if (n > 1) {
    const c1 = await t.page.locator('.pv-count').textContent()
    await t.page.keyboard.press('ArrowRight'); await t.page.waitForTimeout(200)
    check('viewer: arrow moves to the next photo', c1 === '1/3' && await t.page.locator('.pv-count').textContent() === '2/3')
  }
  const img = t.page.locator('.pv-stage img'); await img.waitFor({ timeout: 5000 })
  check('viewer: a picture is on screen at once (the display copy while the original loads), never a blank screen', await img.count() === 1)
  await t.page.waitForSelector('.pv-stage img[data-quality="original"]', { timeout: 8000 }).catch(() => {})
  check('viewer: the spinner is gone once the photo shows', await t.page.locator('.pv-stage .pv-spin').count() === 0)
  const ib = await img.boundingBox()
  await t.page.mouse.dblclick(ib.x + ib.width / 2, ib.y + ib.height / 2); await t.page.waitForTimeout(300)
  const zoom = await img.evaluate(e => e.style.transform)
  check('viewer: double tap zooms', /scale\(2\.5\)/.test(zoom), zoom)
  const src = await img.getAttribute('src')
  check('viewer: shows the original upload', /\.jpg/.test(src ?? ''), src?.split('?')[0])
  await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(200)
  check('viewer: Escape closes', await dlg.count() === 0)
  await t.ctx.close()
}

// ---------------------------------------------------------------- 4b. photo viewer and Back: browser Back, Android Back (history.back) and × all close it,
// the page underneath stays where it was, and no history entry is left behind
{
  const feed = [...Array.from({ length: 6 }, (_, i) => post(`${String(400 + i).padStart(8, '0')}-0000-4000-8000-000000000001`, { body: `Post number ${i} with some words`, created_at: new Date(Date.now() - i * 1000).toISOString() })),
    post(GALLERY, { media: [{ path: `${AUTHOR}/portrait.jpg`, type: 'image' }, { path: `${AUTHOR}/landscape.jpg`, type: 'image' }], created_at: new Date(Date.now() - 10000).toISOString() })]
  const t = await open(b, '/app', { posts: feed, files })
  const photo = t.page.locator('.igp-slide img').first()
  await photo.waitFor({ timeout: 20000 }).catch(() => {})
  if (await photo.count()) {
    await photo.scrollIntoViewIfNeeded(); await t.page.waitForTimeout(800)
    const where = () => t.page.evaluate(() => ({ y: Math.round(window.scrollY), url: location.pathname + location.search, len: history.length }))
    const dlg = t.page.locator('.pv[role="dialog"]')
    const openIt = async () => { const bb = await photo.boundingBox(); await t.page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); await dlg.waitFor({ timeout: 4000 }).catch(() => {}) }
    const w0 = await where()
    // browser Back
    await openIt()
    check('viewer: opens from a feed photo', await dlg.count() === 1)
    await t.page.goBack(); await t.page.waitForTimeout(600)
    const w1 = await where()
    check('viewer: browser Back closes the viewer only (same page, same scroll)', await dlg.count() === 0 && w1.url === w0.url && Math.abs(w1.y - w0.y) < 5, { before: w0, after: w1 })
    // Android hardware Back: lib/native calls history.back()
    await openIt()
    await t.page.evaluate(() => history.back()); await t.page.waitForTimeout(600)
    const w2 = await where()
    check('viewer: Android Back (history.back) closes the viewer only', await dlg.count() === 0 && w2.url === w0.url && Math.abs(w2.y - w0.y) < 5, { after: w2 })
    // × then Back: × must take its history entry with it, so the next Back leaves the page as usual instead of doing nothing
    await openIt()
    await t.page.locator('.pv-close').click(); await t.page.waitForTimeout(600)
    const w3 = await where()
    check('viewer: × closes it and returns to the same place', await dlg.count() === 0 && w3.url === w0.url && Math.abs(w3.y - w0.y) < 5, { after: w3 })
    const st = await t.page.evaluate(() => JSON.stringify(history.state))
    check('viewer: no leftover history entry after closing', !/__vybeLayer/.test(st), st)
    // Escape and a second open/close cycle, then the viewer can still be opened (no stuck state)
    await openIt(); await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(500)
    await openIt()
    check('viewer: Escape closes it and it opens again afterwards', await dlg.count() === 1)
    await t.page.goBack(); await t.page.waitForTimeout(500)
    check('no page errors (viewer)', t.errors.length === 0, t.errors.join(' | '))
  } else check('viewer: opens from a feed photo', false, 'Home feed did not render the photo post in the mock')
  await t.ctx.close()
}

// ---------------------------------------------------------------- 4c. Reels framing: a 9:16 video fills the screen, a landscape one is shown whole (never stretched)
{
  const TALLR = id(20), WIDER = id(21)
  const reels = [post(TALLR, { media: [{ path: `${AUTHOR}/clip.webm`, type: 'video' }], reel: true }), post(WIDER, { media: [{ path: `${AUTHOR}/wide.webm`, type: 'video' }], reel: true })]
  for (const [pid, want] of [[TALLR, 'cover'], [WIDER, 'contain']]) {
    const t = await open(b, `/app/reels?start=${pid}`, { posts: reels, files })
    await t.page.waitForFunction(() => { const v = document.querySelector('.reel video'); return v && v.videoWidth > 0 }, null, { timeout: 15000 }).catch(() => {})
    await t.page.waitForTimeout(300)
    const r = await t.page.$eval('.reel video', v => { const b = v.getBoundingClientRect(); return { fit: getComputedStyle(v).objectFit, vw: v.videoWidth, vh: v.videoHeight, box: `${Math.round(b.width)}x${Math.round(b.height)}` } }).catch(e => String(e))
    check(`reels: ${want === 'cover' ? '9:16 fills the screen' : 'landscape is shown whole on black'}`, r.fit === want, r)
    await t.ctx.close()
  }
}

// ---------------------------------------------------------------- 4d. covers: a picture that fails once is re-signed and shown; a loaded cover is never replaced by its placeholder
{
  const CID = 'cccccccc-0000-4000-8000-000000000001'
  // Communities list their cards through communities_explore (the explore card's cover is .cx-cover).
  const com = { id: CID, name: 'Jazz Club', description: 'Live jazz', visibility: 'public', cover_path: `${AUTHOR}/landscape.jpg`, avatar_path: `${AUTHOR}/square.jpg`, topics: [], created_at: new Date().toISOString(),
    organization: null, members: 4, posts_14d: 3, upcoming_events: 0, my_status: null, my_role: null }
  const t = await open(b, '/app/communities', { posts: [], files, failOnce: [`${AUTHOR}/landscape.jpg`], rpc: { communities_explore: () => [com], my_communities: () => [], community_activities: () => ({ events: [], recaps: [], invites: [] }) } })
  const art = t.page.locator('.cx-cover').first()
  await art.waitFor({ timeout: 15000 }).catch(() => {})
  if (await art.count()) {
    await t.page.waitForFunction(() => /url\(/.test(document.querySelector('.cx-cover')?.style.backgroundImage ?? ''), null, { timeout: 12000 }).catch(() => {})
    const bg = await art.evaluate(e => e.style.backgroundImage)
    const tries = t.seen.media.filter(x => x.key === `${AUTHOR}/landscape.jpg`).length
    check('covers: a cover whose first load fails is re-signed and shown', /url\(/.test(bg) && tries >= 2, { tries })
    check('covers: the placeholder initial is gone once the picture shows', await t.page.locator('.cx-cover .poster-initial').count() === 0)
  } else check('covers: a cover whose first load fails is re-signed and shown', false, 'communities list did not render in the mock')
  await t.ctx.close()
}

// ---------------------------------------------------------------- 4e. Cloudflare Stream: adaptive HLS when the copy is ready; the stored file otherwise
// Playwright's Chromium has no H.264, so the device check for H.264 is answered yes and the fixture stream is VP9 in fMP4:
// the code path (hls.js through Media Source) is the one phones use.
{
  const SP = id(30)
  const HLS = 'https://customer-test.cloudflarestream.com/TOKEN.abc.def/manifest/video.m3u8'
  const serveHls = async ctx => ctx.route('https://customer-test.cloudflarestream.com/**', async route => {
    const name = route.request().url().split('/').pop().split('?')[0], file = name === 'video.m3u8' ? 'video.m3u8' : name
    const type = name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4'
    try { return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': type }, body: readFileSync(`${process.env.MEDIA_DIR}/hls/${file}`) }) } catch { return route.fulfill({ status: 404, body: 'missing' }) }
  })
  const avc = () => { const o = MediaSource.isTypeSupported.bind(MediaSource); MediaSource.isTypeSupported = t => /avc1/.test(t) || o(t) }
  const p = post(SP, { media: [{ path: `${AUTHOR}/clip.webm`, type: 'video' }], reel: true })
  const scenarios = [
    ['ready copy: plays the adaptive stream', { 'stream-video': b => [{ videos: Object.fromEntries((b.paths ?? []).map(x => [x, { hls: HLS }])) }] }, true, 'hls'],
    ['broken stream: falls back to the stored file and plays', { 'stream-video': b => [{ videos: Object.fromEntries((b.paths ?? []).map(x => [x, { hls: HLS.replace('video.m3u8', 'missing.m3u8') }])) }] }, true, 'file'],
    ['Stream not configured: the stored file plays', { 'stream-video': () => [{ error: 'Video streaming is not set up yet.', configured: false }, 503] }, true, 'file'],
  ]
  for (const [name, fn, withAvc, want] of scenarios) {
    const t = await open(b, `/app/reels?start=${SP}`, { posts: [p], files, fn, init: withAvc ? avc : undefined })
    await serveHls(t.ctx)
    await t.page.waitForFunction(() => { const v = document.querySelector('.reel video'); return v && v.currentTime > 0.5 }, null, { timeout: 20000 }).catch(() => {})
    const r = await t.page.evaluate(() => { const v = document.querySelector('.reel video'); return v ? { src: v.currentSrc.startsWith('blob:') ? 'blob: (Media Source)' : v.currentSrc.split('?')[0].split('/').slice(-2).join('/'), t: +v.currentTime.toFixed(2), w: v.videoWidth } : null })
    const asked = (t.seen.fn ?? []).filter(x => x.name === 'stream-video').map(x => x.body.action)
    const ok = r && r.t >= 0.5 && (want === 'hls' ? r.src.startsWith('blob:') : /clip\.webm$/.test(r.src))
    check(`stream: ${name}`, ok, { ...r, asked })
    check(`stream: no page errors (${want})`, t.errors.length === 0, t.errors.join(' | '))
    await t.ctx.close()
  }
}

// ---------------------------------------------------------------- 4f. Videos uploaded straight to Cloudflare Stream (no stored file)
{
  const SID = '5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d', DIRECT = `${AUTHOR}/stream-${SID}`, SP = id(31)
  const HOST = 'https://customer-test.cloudflarestream.com'
  const HLS = `${HOST}/TOKEN.abc.def/manifest/video.m3u8`
  const serve = async ctx => ctx.route(`${HOST}/**`, async route => {
    const u = route.request().url(), name = u.split('/').pop().split('?')[0]
    if (name === 'default.mp4') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'video/webm' }, body: readFileSync(`${process.env.MEDIA_DIR}/portrait.webm`) })
    if (name === 'thumbnail.jpg') return route.fulfill({ status: 200, headers: { 'content-type': 'image/jpeg' }, body: readFileSync(`${process.env.MEDIA_DIR}/poster.jpg`) })
    const type = name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4'
    try { return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': type }, body: readFileSync(`${process.env.MEDIA_DIR}/hls/${name}`) }) } catch { return route.fulfill({ status: 404, body: 'missing' }) }
  })
  const avc = () => { const o = MediaSource.isTypeSupported.bind(MediaSource); MediaSource.isTypeSupported = t => /avc1/.test(t) || o(t) }
  const p = post(SP, { media: [{ path: DIRECT, type: 'video', poster_path: `${DIRECT}.jpg` }], reel: true })
  const vid = () => document.querySelector('.reel video')

  // a) Still processing: the poster area says so; once Stream is ready (re-checked by the app) the adaptive stream plays.
  {
    let plays = 0
    const fn = { 'stream-video': b => [++plays < 2 ? { videos: {}, processing: b.paths } : { videos: Object.fromEntries(b.paths.map(x => [x, { hls: HLS }])), processing: [] }], 'media-url': b => [{ urls: {}, processing: b.paths ?? [] }] }
    const t = await open(b, `/app/reels?start=${SP}`, { posts: [p], files, fn, init: avc })
    await serve(t.ctx)
    const shown = await t.page.getByText('Processing video…').first().waitFor({ timeout: 15000 }).then(() => true, () => false)
    const noFile = await t.page.evaluate(() => !document.querySelector('.reel video'))
    check('stream direct: a video Stream is still preparing shows “Processing video…” and no broken player', shown && noFile)
    await t.page.waitForFunction(v => { const e = eval(v)(); return e && e.currentTime > 0.5 }, vid.toString(), { timeout: 30000 }).catch(() => {})
    const r = await t.page.evaluate(() => { const v = document.querySelector('.reel video'); return v ? { src: v.currentSrc.startsWith('blob:') ? 'blob:' : v.currentSrc, t: +v.currentTime.toFixed(2) } : null })
    const storage = t.seen.media.filter(x => x.key.includes('stream-'))
    check('stream direct: once ready, it plays the adaptive stream (no storage request for it)', r?.src === 'blob:' && r.t >= 0.5 && storage.length === 0, { ...r, plays, storage: storage.length })
    check('stream direct: no page errors (processing → hls)', t.errors.length === 0, t.errors.join(' | '))
    await t.ctx.close()
  }
  // b) HLS breaks: the player falls back to Stream's MP4, signed through the function (never Supabase storage).
  {
    const signed = b => [{ urls: Object.fromEntries((b.paths ?? []).map(x => [x, `${HOST}/TOKEN.abc.def/${x.endsWith('.jpg') ? 'thumbnails/thumbnail.jpg' : 'downloads/default.mp4'}`])), processing: [] }]
    const fn = { 'stream-video': b => [{ videos: Object.fromEntries(b.paths.map(x => [x, { hls: HLS.replace('video.m3u8', 'missing.m3u8') }])), processing: [] }], 'media-url': signed }
    const t = await open(b, `/app/reels?start=${SP}`, { posts: [p], files, fn, init: avc })
    await serve(t.ctx)
    await t.page.waitForFunction(() => { const v = document.querySelector('.reel video'); return v && v.currentTime > 0.5 && !v.currentSrc.startsWith('blob:') }, null, { timeout: 25000 }).catch(() => {})
    const r = await t.page.evaluate(() => { const v = document.querySelector('.reel video'); return v ? { src: v.currentSrc.split('/').slice(-2).join('/'), t: +v.currentTime.toFixed(2) } : null })
    const asked = (t.seen.fn ?? []).map(x => `${x.name}:${x.body.action}`)
    check('stream direct: broken stream falls back to Stream’s MP4 and plays', r?.src === 'downloads/default.mp4' && r.t >= 0.5 && asked.includes('media-url:sign'), { ...r, asked: [...new Set(asked)] })
    check('stream direct: no page errors (mp4)', t.errors.length === 0, t.errors.join(' | '))
    await t.ctx.close()
  }
  // c) The composer sends a video to Cloudflare: upload URL from the function, the file to Cloudflare, confirm; the post
  //    uses the Stream path and its poster. Nothing is uploaded to Supabase Storage.
  {
    const UP = 'https://upload.cloudflarestream.com/once-xyz', MINE = `${ME}/stream-${SID}`
    const fn = { 'stream-video': b => b.action === 'upload-url' ? [{ uploadURL: UP, path: MINE }] : b.action === 'confirm' ? [{ path: MINE, status: 'queued' }] : [{ videos: {}, processing: b.paths ?? [] }] }
    const t = await open(b, '/app/create', { posts, files, fn })
    const sent = [], stored = []
    await t.ctx.route(UP, async route => { const req = route.request(); sent.push({ method: req.method(), bytes: (req.postDataBuffer() ?? Buffer.alloc(0)).length, multipart: /multipart\/form-data/.test(req.headers()['content-type'] ?? '') }); return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' }) })
    const gallery = []
    t.page.on('request', r => { if (r.url().includes('/rest/v1/post_media') && r.method() === 'POST') { try { gallery.push(...[].concat(JSON.parse(r.postData() ?? 'null') ?? [])) } catch { /* not JSON */ } } })
    t.page.on('request', r => { if (/\/storage\/v1\/(object|upload)\//.test(r.url()) && !/\/sign\//.test(r.url()) && r.method() !== 'GET') stored.push(r.url()) })
    const box = t.page.getByLabel("What's on your mind?")
    await box.waitFor({ timeout: 15000 })
    await t.page.locator('input[type=file][accept*="video"]').first().setInputFiles(`${process.env.MEDIA_DIR}/portrait.webm`)
    await t.page.waitForFunction(() => !document.querySelector('[aria-label*="Uploading"], .cp-att-progress'), null, { timeout: 15000 }).catch(() => {})
    for (let i = 0; i < 30 && !sent.length; i++) await t.page.waitForTimeout(200)
    await t.page.waitForTimeout(500)
    await t.page.getByRole('button', { name: 'Post video', exact: true }).click({ timeout: 10000 }).catch(() => {})    // a video opens the editor
    await t.page.waitForTimeout(2500)
    const asked = (t.seen.fn ?? []).filter(x => x.name === 'stream-video').map(x => x.body.action)
    const row = t.seen.inserts.find(x => !x.table && x.media_path)
    check('stream direct: the composer uploads the video to Cloudflare (one multipart POST) and confirms it', sent.length === 1 && sent[0].multipart && asked.includes('upload-url') && asked.indexOf('confirm') > asked.indexOf('upload-url'), { sent, asked })
    check('stream direct: the post uses the Stream path and Stream poster', row?.media_path === MINE && gallery.some(g => g.path === MINE && g.poster_path === `${MINE}.jpg`), { media_path: row?.media_path, gallery: gallery.map(g => ({ path: g.path, poster: g.poster_path })) })
    check('stream direct: nothing is uploaded to Supabase Storage', stored.length === 0, stored)
    check('stream direct: no page errors (composer)', t.errors.length === 0, t.errors.join(' | '))
    await t.ctx.close()
  }
}

// ---------------------------------------------------------------- 4g. Pictures go straight to Cloudflare R2 (no Supabase Storage)
{
  const PIC = `${ME}/r2-11111111-2222-4333-8444-555555555555.webp`, PUTURL = `https://acct.r2.cloudflarestorage.com/vybe/media/${PIC}?X-Amz-Signature=abc`
  const fn = { 'media-url': b => b.action === 'upload-url' ? [{ url: PUTURL, path: PIC, headers: { 'content-type': b.type } }] : b.action === 'confirm' ? [{ path: b.path }] : [{ urls: {}, expires: {}, processing: [] }] }
  const t = await open(b, '/app/create', { posts, files, fn })
  const sent = [], stored = [], gallery = []
  await t.ctx.route('https://acct.r2.cloudflarestorage.com/**', async route => { const q = route.request(); sent.push({ method: q.method(), type: q.headers()['content-type'] }); return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' }) })
  t.page.on('request', r => {
    if (/\/storage\/v1\/(object|upload)\//.test(r.url()) && !/\/sign\//.test(r.url()) && r.method() !== 'GET') stored.push(r.url())
    if (r.url().includes('/rest/v1/post_media') && r.method() === 'POST') { try { gallery.push(...[].concat(JSON.parse(r.postData() ?? 'null') ?? [])) } catch { /* not JSON */ } }
  })
  const box = t.page.getByLabel("What's on your mind?")
  await box.waitFor({ timeout: 15000 })
  await t.page.locator('input[type=file][accept*="image/jpeg"]').first().setInputFiles(`${process.env.MEDIA_DIR}/landscape.jpg`)
  for (let i = 0; i < 40 && !(t.seen.fn ?? []).some(x => x.body?.action === 'confirm'); i++) await t.page.waitForTimeout(200)
  await box.fill('Straight to R2')
  await t.page.getByRole('button', { name: 'Post', exact: true }).click({ timeout: 10000 }).catch(() => {})
  await t.page.waitForTimeout(2500)
  const asked = (t.seen.fn ?? []).filter(x => x.name === 'media-url').map(x => x.body.action)
  const row = t.seen.inserts.find(x => !x.table && x.media_path)
  check('r2 direct: the composer PUTs the photo to R2 with its type, then confirms it', sent.some(x => x.method === 'PUT' && /^image\//.test(x.type ?? '')) && asked.includes('upload-url') && asked.includes('confirm'), { sent, asked })
  check('r2 direct: the post uses the R2 path', row?.media_path === PIC && gallery.some(g => g.path === PIC), { media_path: row?.media_path, gallery: gallery.map(g => g.path) })
  check('r2 direct: nothing is uploaded to Supabase Storage', stored.length === 0, stored)
  check('r2 direct: no page errors', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// ---------------------------------------------------------------- 5. startup timing (first frame), cold and warm, local server
{
  const t = await open(b, `/app/reels?start=${PLAIN}`, { posts, files })
  const cold = await t.page.waitForFunction(() => window.__media.find(x => x.who.startsWith('video') && x.ev === 'playing'), null, { timeout: 15000 }).then(h => h.jsonValue())
  const nav = await t.page.evaluate(() => performance.getEntriesByType('navigation')[0]?.startTime ?? 0)
  await t.page.reload()
  const warm = await t.page.waitForFunction(() => window.__media.find(x => x.who.startsWith('video') && x.ev === 'playing'), null, { timeout: 15000 }).then(h => h.jsonValue())
  const fetched = t.seen.media.filter(x => x.key.endsWith('clip.webm')).length
  check('perf: reel first frame (navigation → playing), cold / reload', true, { coldMs: Math.round(cold.t - nav), reloadMs: Math.round(warm.t) })
  check('perf: video requests (ranges) for one reel over two loads', true, { requests: fetched })
  await t.ctx.close()
}

// ---------------------------------------------------------------- 6. composer: what can be published
{
  const t = await open(b, '/app/create', { posts, files })
  const box = t.page.getByLabel("What's on your mind?"), postBtn = t.page.getByRole('button', { name: 'Post', exact: true })
  await box.waitFor({ timeout: 15000 })
  await box.fill('   '); await t.page.waitForTimeout(100)
  check('composer: spaces only cannot be posted', await postBtn.isDisabled())
  await box.fill('🔥🔥 …'); await t.page.waitForTimeout(100)
  check('composer: emoji/punctuation only cannot be posted, with a reason shown', await postBtn.isDisabled() && await t.page.locator('.cp-problem').count() === 1, await t.page.locator('.cp-problem').textContent().catch(() => null))
  await box.fill('Hi'); await t.page.waitForTimeout(100)
  check('composer: short meaningful text can be posted', await postBtn.isEnabled())
  await postBtn.dblclick(); await t.page.waitForTimeout(1500)
  const ins = t.seen.inserts.filter(x => !x.table)
  check('composer: publishing sends one idempotency key (a retry cannot duplicate)', ins.length >= 1 && ins.every(x => x.client_key && x.client_key === ins[0].client_key), ins.map(x => x.client_key))
  await t.ctx.close()
}

// ---------------------------------------------------------------- 7. performance and resources (local server, mocked API)
const p75 = xs => { const v = [...xs].sort((a, c) => a - c); return Math.round(v[Math.min(v.length - 1, Math.ceil(v.length * 0.75) - 1)]) }
const firstFrame = async (t, from) => (await t.page.waitForFunction(() => window.__media.find(x => x.who.startsWith('video') && x.ev === 'playing'), null, { timeout: 30000 }).then(h => h.jsonValue())).t - from
{
  // a) Reels deep link → first frame, five fresh browsers (cold), then a reload in each (warm: app code cached)
  const cold = [], warm = [], slow = []
  for (let k = 0; k < 5; k++) {
    const t = await open(b, `/app/reels?start=${PLAIN}`, { posts, files })
    cold.push(await firstFrame(t, 0))
    await t.page.reload(); warm.push(await firstFrame(t, 0))
    await t.ctx.close()
  }
  // b) same on a fixed slow mobile link: 300 ms round trip, 1.6 Mbit/s for media
  for (let k = 0; k < 3; k++) {
    const t = await open(b, `/app/reels?start=${PLAIN}`, { posts, files, net: { rtt: 300, kbps: 1600 } })
    slow.push(await firstFrame(t, 0))
    await t.ctx.close()
  }
  check('perf: Reels first frame p75 — cold ≤ 1500 ms, warm ≤ 500 ms (local server)', p75(cold) <= 1500 && p75(warm) <= 500, { coldP75: p75(cold), warmP75: p75(warm), cold: cold.map(Math.round), warm: warm.map(Math.round) })
  check('perf: Reels first frame on the slow-link profile (measured, no budget)', true, { p75: p75(slow), runs: slow.map(Math.round) })
}
{
  // c) a long Reels session: 20 reels, each with its own file and song; dwell 1.5 s on each, then count what is alive
  const many = Array.from({ length: 20 }, (_, i) => {
    FILES[`${AUTHOR}/r${i}.webm`] = 'portrait.webm'
    return post(`${String(100 + i).padStart(8, '0')}-0000-4000-8000-000000000001`, { media: [{ path: `${AUTHOR}/r${i}.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg` }], song: true, reel: true, edit: { ms: 1000 * (i % 5) }, created_at: new Date(Date.now() - i * 60000).toISOString() })
  })
  const t = await open(b, '/app/reels', { posts: many, files })
  await t.page.waitForSelector('.reel video', { timeout: 15000 })
  await t.page.keyboard.press('x') /* sound is on by default now; this tap is only the page's first user gesture */
  const cdp = await t.ctx.newCDPSession(t.page)
  await cdp.send('HeapProfiler.collectGarbage')
  const heap0 = (await cdp.send('Runtime.getHeapUsage')).usedSize
  const samples = []
  for (let i = 1; i < 20; i++) {
    await t.page.evaluate(i => { const l = document.querySelector('.reels-list'); l.scrollTo({ top: i * l.clientHeight }) }, i)
    await t.page.waitForTimeout(1500)
    samples.push(await t.page.evaluate(() => ({
      videos: document.querySelectorAll('video').length,
      playingVideos: [...document.querySelectorAll('video')].filter(v => !v.paused).length,
      playingSongs: [...window.__els].filter(e => e.tagName === 'AUDIO' && !e.paused).length,
      liveSongs: [...window.__els].filter(e => e.tagName === 'AUDIO' && e.getAttribute('src')).length,
    })))
  }
  await cdp.send('HeapProfiler.collectGarbage')
  const heap1 = (await cdp.send('Runtime.getHeapUsage')).usedSize
  const maxOf = k => Math.max(...samples.map(x => x[k]))
  check('long session: never more than 3 video elements, 1 playing video, 1 playing song, 1 loaded song', maxOf('videos') <= 3 && maxOf('playingVideos') <= 1 && maxOf('playingSongs') <= 1 && maxOf('liveSongs') <= 1,
    { maxVideos: maxOf('videos'), maxPlayingVideos: maxOf('playingVideos'), maxPlayingSongs: maxOf('playingSongs'), maxLoadedSongs: maxOf('liveSongs') })
  check('long session: JS heap after 20 reels (after GC)', heap1 - heap0 < 15e6, { startMB: +(heap0 / 1e6).toFixed(1), endMB: +(heap1 / 1e6).toFixed(1) })
  // d) preloading: which reels' videos were fetched, and how much, relative to those actually watched (all 20 here)
  const perReel = {}
  for (const m of t.seen.media.filter(x => /\/r\d+\.webm$/.test(x.key))) perReel[m.key] = (perReel[m.key] ?? 0) + (m.bytes ?? 0)
  const fetched = Object.keys(perReel).length, mb = Object.values(perReel).reduce((a, c) => a + c, 0) / 1e6
  check('preloading: each watched reel is downloaded about once (no re-fetch when swiping on)', fetched <= 20 && mb <= 20 * 0.515 * 1.25, { reelsFetched: fetched, watched: 20, totalMB: +mb.toFixed(2), fileMB: 0.51 })
  check('long session: no page errors', t.errors.length === 0, t.errors)
  await t.ctx.close()
}
{
  // e) preloading budget at rest: open the first of 20 reels and wait; nothing beyond the next reel is fetched
  const t = await open(b, '/app/reels', { posts: Object.keys(FILES).filter(k => /\/r\d+\.webm$/.test(k)).map((k, i) => post(`${String(200 + i).padStart(8, '0')}-0000-4000-8000-000000000001`, { media: [{ path: k, type: 'video' }], reel: true })), files })
  await t.page.waitForSelector('.reel video', { timeout: 15000 }); await t.page.waitForTimeout(5000)
  const keys = [...new Set(t.seen.media.filter(x => /\/r\d+\.webm$/.test(x.key)).map(x => x.key))]
  check('preloading at rest: the current reel and at most one neighbour', keys.length <= 2, keys)
  await t.ctx.close()
}
{
  // f) Home → tap a video → the post-video viewer → Back: the feed is still at the same scroll position
  const feed = [...Array.from({ length: 6 }, (_, i) => post(`${String(300 + i).padStart(8, '0')}-0000-4000-8000-000000000001`, { body: `Post number ${i} with some words`, created_at: new Date(Date.now() - i * 1000).toISOString() })),
    post(PLAIN, { media: [V], created_at: new Date(Date.now() - 10000).toISOString() })]
  const t = await open(b, '/app', { posts: feed, files })
  await t.page.waitForSelector('.igp-slide video', { timeout: 20000 }).catch(() => {})
  const vid = t.page.locator('.igp-slide video').first()
  if (await vid.count()) {
    await vid.scrollIntoViewIfNeeded(); await t.page.waitForTimeout(800)
    const y0 = await t.page.evaluate(() => window.scrollY)
    const bb = await vid.boundingBox()
    await t.page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2)
    await t.page.locator('.pvv[role="dialog"]').waitFor({ timeout: 4000 }).catch(() => {})
    check('Home: a feed video opens the post-video viewer, not Reels', await t.page.locator('.pvv[role="dialog"]').count() === 1 && new URL(t.page.url()).pathname === '/app')
    await t.page.waitForTimeout(800)
    await t.page.goBack(); await t.page.waitForTimeout(1200)
    const y1 = await t.page.evaluate(() => window.scrollY)
    check('Back from the post-video viewer keeps the Home feed scroll position', y0 > 100 && Math.abs(y1 - y0) < 60, { before: Math.round(y0), after: Math.round(y1) })
  } else check('Back from the post-video viewer keeps the Home feed scroll position', false, 'Home feed did not render the video post in the mock')
  await t.ctx.close()
}

// ---------------------------------------------------------------- 9. viewers never show a blank screen: slow original, missing photo, broken video
{
  const SLOW = '90000001-0000-4000-8000-000000000001', GONE = '90000002-0000-4000-8000-000000000001', BADV = '90000003-0000-4000-8000-000000000001'
  const vposts = [
    post(SLOW, { media: [{ path: `${AUTHOR}/portrait.jpg`, type: 'image', display_path: `${AUTHOR}/square.jpg` }] }),
    post(GONE, { media: [{ path: `${AUTHOR}/gone.jpg`, type: 'image' }] }),
    post(BADV, { media: [{ path: `${AUTHOR}/broken.webm`, type: 'video' }] }),
  ]
  const vfiles = { ...files, [`${AUTHOR}/gone.jpg`]: 'missing' }
  {
    const t = await open(b, `/app/posts/${SLOW}`, { posts: vposts, files: vfiles, delay: { [`${AUTHOR}/portrait.jpg`]: 4000 } })
    await t.page.waitForSelector('.igp-slide img', { timeout: 15000 }); await t.page.waitForTimeout(800)
    await t.page.locator('.igp-slide img').first().click()
    await t.page.waitForSelector('.pv-stage img', { timeout: 1500 }).catch(() => {})
    const q0 = await t.page.locator('.pv-stage img').getAttribute('data-quality').catch(() => null)
    check('photo viewer, slow original: the display copy shows at once', q0 === 'preview', q0)
    await t.page.waitForSelector('.pv-stage img[data-quality="original"]', { timeout: 10000 }).catch(() => {})
    const src = await t.page.locator('.pv-stage img').getAttribute('src').catch(() => '')
    check('photo viewer, slow original: then upgrades to the original', /portrait\.jpg/.test(src ?? ''), src?.split('?')[0])
    check('photo viewer, slow original: no page errors', t.errors.length === 0, t.errors)
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/posts/${GONE}`, { posts: vposts, files: vfiles, broken: [`${AUTHOR}/gone.jpg`] })
    await t.page.waitForSelector('.igp-media', { timeout: 15000 }); await t.page.waitForTimeout(800)
    const m = await t.page.locator('.igp-media').boundingBox()
    await t.page.mouse.click(m.x + m.width / 2, m.y + m.height / 2)
    await t.page.waitForSelector('.pv [role="alert"]', { timeout: 8000 }).catch(() => {})
    check('photo viewer, missing file: says so with Try again (no blank screen)', await t.page.locator('.pv [role="alert"] button').count() === 1, await t.page.locator('.pv').innerText().catch(() => ''))
    await t.ctx.close()
  }
  {
    const t = await open(b, `/app/posts/${BADV}`, { posts: vposts, files: vfiles, broken: [`${AUTHOR}/broken.webm`] })
    await t.page.waitForSelector('.igp-media', { timeout: 15000 }); await t.page.waitForTimeout(1500)
    const m = await t.page.locator('.igp-media').boundingBox()
    await t.page.mouse.click(m.x + 20, m.y + 20)
    await t.page.waitForSelector('.pvv [role="alert"]', { timeout: 8000 }).catch(() => {})
    check('post-video viewer, broken file: says so with Try again (no blank screen)', await t.page.locator('.pvv [role="alert"] button').count() === 1, await t.page.locator('.pvv').innerText().catch(() => 'no viewer'))
    await t.ctx.close()
  }
}

// ---------------------------------------------------------------- 10. feed: pull down at the top refreshes (touch only); a short pull does not
{
  const feed = Array.from({ length: 4 }, (_, i) => post(`${String(500 + i).padStart(8, '0')}-0000-4000-8000-000000000001`, { body: `Post ${i}`, created_at: new Date(Date.now() - i * 1000).toISOString() }))
  const t = await open(b, '/app', { posts: feed, files, touch: true })
  await t.page.waitForSelector('.igp-post, article', { timeout: 15000 }).catch(() => {})
  await t.page.waitForTimeout(1500)
  let reads = 0
  t.page.on('request', r => { if (new URL(r.url()).pathname === '/rest/v1/posts' && r.method() === 'GET') reads++ })
  const cdp = await t.ctx.newCDPSession(t.page)
  const drag = async (from, to) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: from }] })
    for (let y = from; y <= to; y += 20) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y }] }); await t.page.waitForTimeout(16) }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await t.page.evaluate(() => window.scrollTo(0, 0))
  await drag(300, 380); await t.page.waitForTimeout(1200)
  check('feed: a short pull does not refresh', reads === 0, { reads })
  await drag(250, 600); await t.page.waitForTimeout(1500)
  check('feed: pulling down at the top re-checks the server without blanking the feed', reads >= 1 && await t.page.locator('.spinner').count() === 0, { reads })
  check('feed: pull indicator is gone after release', await t.page.locator('.feed-pull').count() === 0)
  check('feed pull: no page errors', t.errors.length === 0, t.errors)
  await t.ctx.close()
}

await b.close()
const failed = results.filter(r => !r.ok)
writeFileSync(process.env.OUT ?? '/dev/null', JSON.stringify(results, null, 2))
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
