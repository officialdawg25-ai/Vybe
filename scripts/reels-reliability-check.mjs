// Reels that always play, and are downloaded once. Mocked backend (media-harness.mjs), real playback through hls.js.
//   MEDIA_DIR=<fixtures, plus hevc.mp4: an HEVC clip with sound> CHROMIUM_PATH=... node scripts/reels-reliability-check.mjs
// Playwright's Chromium has no HEVC: hevc.mp4 plays its sound and no picture, exactly as on a phone without that decoder.
import { readFileSync } from 'node:fs'
import { launch, open, post, AUTHOR, FILES } from './media-harness.mjs'

const results = []
const check = (name, ok, extra) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? `  — ${JSON.stringify(extra)}` : ''}`) }
const b = await launch()
const DIR = process.env.MEDIA_DIR, P = '80000001-0000-4000-8000-000000000001', path = `${AUTHOR}/clip.mp4`
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
let hour = 1
const hls = () => `https://customer-test.cloudflarestream.com/${b64({ alg: 'RS256', h: hour })}.${b64({ sub: 'v1', exp: hour })}.sig${hour}/manifest/video.m3u8`
const videos = x => [{ videos: Object.fromEntries((x.paths ?? []).map(p => [p, { hls: hls() }])), processing: [] }]
const none = () => [{ videos: {}, processing: [] }]
const avc = () => { const o = MediaSource.isTypeSupported.bind(MediaSource); MediaSource.isTypeSupported = t => /avc1/.test(t) || o(t) }
const reel = post(P, { media: [{ path, type: 'video' }], reel: true })
const serve = async (ctx, log) => ctx.route('https://customer-test.cloudflarestream.com/**', async r => {
  const name = r.request().url().split('/').pop().split('?')[0]; log.push(name)
  try { return await r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4' }, body: readFileSync(`${DIR}/hls/${name}`) }) } catch { return r.fulfill({ status: 404, body: '' }).catch(() => {}) }
})
const state = t => t.page.evaluate(() => { const v = document.querySelector('.reel video'); return { v: v ? { w: v.videoWidth, t: +v.currentTime.toFixed(1), hls: v.currentSrc.startsWith('blob:') } : null, said: document.querySelector('.reel')?.innerText.includes('can’t show the picture') ?? false } })
const until = (t, f, ms = 15000) => t.page.waitForFunction(f, null, { timeout: ms }).then(() => true, () => false)
const drawing = () => { const v = document.querySelector('.reel video'); return Boolean(v && v.videoWidth > 0 && v.currentTime > 0.5) }
FILES[path] = 'hevc.mp4'
const fine = post(P, { media: [{ path: `${AUTHOR}/clip.webm`, type: 'video' }], reel: true })

const parts = [
  async () => {
    // The converted copy exists, but the first answer said it did not (just made): the black picture moves to it by itself.
    let asks = 0
    const t = await open(b, `/app/reels?start=${P}`, { posts: [reel], fn: { 'stream-video': x => (++asks < 2 ? none() : videos(x)) }, init: avc }), log = []
    await serve(t.ctx, log)
    const ok = await until(t, drawing)
    check('sound without a picture: moves to the converted copy by itself, and it draws', ok && (await state(t)).v.hls, { ...(await state(t)), asks })
    check('no page errors (converted copy)', !t.errors.length, t.errors); await t.ctx.close()
  },
  async () => {
    const t = await open(b, `/app/reels?start=${P}`, { posts: [reel], fn: { 'stream-video': none } })
    const ok = await until(t, () => document.querySelector('.reel')?.innerText.includes('can’t show the picture'))
    check('sound without a picture and no other version: says so instead of a black screen', ok, await state(t)); await t.ctx.close()
  },
  async () => {
    const t = await open(b, `/app/reels?start=${P}`, { posts: [fine], fn: { 'stream-video': none } })
    await until(t, drawing); await t.page.waitForTimeout(3000); const s = await state(t)
    check('a normal file is left alone (no false alarm)', s.v?.w > 0 && s.v.t > 2 && !s.said, s); await t.ctx.close()
  },
  async () => {
    // Watched, then the app is opened again an hour later (a new signature): nothing of the video is downloaded again.
    const log = [], w = { posts: [reel], fn: { 'stream-video': videos }, init: avc }
    const t = await open(b, '/app/reels', w); await serve(t.ctx, log)
    const first = await until(t, drawing); await until(t, () => document.querySelector('.reel video')?.currentTime > 4)
    await t.page.waitForTimeout(1500)
    const segs = log.filter(n => n.startsWith('seg')).length, kept = await t.page.evaluate(async () => (await (await caches.open('reel-segments-v1')).keys()).map(r => r.url))
    check('first watch plays and keeps the pieces on the phone, without the signature', first && segs > 0 && kept.length >= segs && !kept.some(u => u.includes('sig1')), { segs, kept: kept.length })
    hour = 2; log.length = 0
    await t.page.evaluate(() => localStorage.removeItem('vybe:streams:v1'))
    await t.page.reload(); const again = await until(t, drawing); await until(t, () => document.querySelector('.reel video')?.currentTime > 4)
    check('second watch, new signature: plays with no video downloaded', again && !log.some(n => /seg|init/.test(n)), { asked: log })
    // The connection drops: the kept reel still plays, from the phone alone.
    await t.ctx.route('https://mock.supabase.test/rest/v1/posts**', async r => { await new Promise(f => setTimeout(f, 6000)); await r.abort().catch(() => {}) })
    log.length = 0; const t0 = Date.now(); await t.page.reload(); const quick = await until(t, drawing, 5500)
    check('the server slow to answer: the kept reel is already playing', quick, { ms: Date.now() - t0 })
    check('no page errors (kept)', !t.errors.length, t.errors); await t.ctx.close()
  },
  // Signing out and in again: the same person's video is still on their phone; anyone else, or a computer, starts empty.
  ...[['phone, same person', true, null, true], ['phone, somebody else', true, 'cccccccc-0000-4000-8000-000000000003', false], ['computer, same person', false, null, false]].map(([name, phone, other, stays]) => async () => {
    const log = [], t = await open(b, '/app/reels', { posts: [reel], fn: { 'stream-video': videos }, init: avc + `;{const m=window.matchMedia.bind(window);window.matchMedia=q=>q==='(pointer: coarse)'?{matches:${phone},addEventListener(){},removeEventListener(){}}:m(q)}` })
    await serve(t.ctx, log); await until(t, drawing); await until(t, () => document.querySelector('.reel video')?.currentTime > 4); await t.page.waitForTimeout(1200)
    const count = () => t.page.evaluate(async () => (await (await caches.open('reel-segments-v1')).keys()).length), before = await count()
    await t.page.goto(new URL('/app/settings', t.page.url()).href); await t.page.getByRole('button', { name: /^(Sign|Log) out/ }).first().click()
    await t.page.waitForFunction(() => !localStorage.getItem('sb-mock-auth-token')); await t.page.waitForTimeout(500); const out = await count(); log.length = 0
    if (other) await t.ctx.addInitScript(id => { const k = 'sb-mock-auth-token', s = JSON.parse(localStorage.getItem(k)); s.user.id = id; localStorage.setItem(k, JSON.stringify(s)) }, other)
    await t.page.goto(new URL('/app/reels', t.page.url()).href); await until(t, drawing); await until(t, () => document.querySelector('.reel video')?.currentTime > 4)
    const asked = log.filter(n => /seg|init/.test(n)).length
    check(`signed out and in again (${name}): ${stays ? 'no video downloaded' : 'the earlier video is gone'}`, before > 0 && (stays ? out === before && asked === 0 : asked > 0), { before, out, asked }); await t.ctx.close()
  }),
]
await Promise.all(parts.map(p => p().catch(e => check('ran', false, String(e).slice(0, 300)))))
await b.close()
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`)
process.exit(results.every(Boolean) ? 0 : 1)
