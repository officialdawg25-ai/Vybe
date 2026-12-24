// Browser checks for conversation round 3 (update 115), against the MOCKED backend with real media (scripts/media-harness.mjs):
//  * feed videos play with sound by themselves (no speaker button); a browser that refuses sound before the first touch
//    plays them silently until that touch, then the sound comes on;
//  * the post-video viewer carries the post's controls under the video, Moments on its timeline (times written in
//    comments), the conversation in a panel while the video plays, "Comment at 0:0x", and times in comments that jump;
//  * a voice note played in the panel pauses the video and the video carries on when the note stops;
//  * @mentions are suggested while typing; the author can mark an answer; a picture can be added;
//  * notifications of the same kind on the same post are grouped, with real counts.
// Run: bash scripts/media-fixtures.sh <dir>; build with the mock env; vite preview on :4174;
//      MEDIA_DIR=<dir> CHROMIUM_PATH=… SHOTS=… node scripts/conversation-media-check.mjs
import { launch, open, post, ME, AUTHOR, me } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const P = 'cccccccc-0000-4000-8000-0000000000a1'
const V = { path: `${AUTHOR}/clip.webm`, type: 'video', poster_path: `${AUTHOR}/poster.jpg` }
const ppl = [
  { id: 'dddddddd-0000-4000-8000-000000000001', username: 'ben', display_name: 'Ben', avatar_path: null, verified_until: null },
  { id: 'dddddddd-0000-4000-8000-000000000002', username: 'cat', display_name: 'Cat', avatar_path: null, verified_until: null },
  { id: 'dddddddd-0000-4000-8000-000000000003', username: 'dumi', display_name: 'Dumi', avatar_path: null, verified_until: null },
]
const t0 = Date.now() - 3 * 36e5
const cm = (i, who, body, o = {}) => ({ id: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`, post_id: P, author: who.id, parent_id: null, body, audio_path: o.audio ?? null, audio_ms: o.audio ? 6000 : null,
  video_path: null, video_ms: null, image_path: null, answered_at: null, created_at: new Date(t0 + i * 6e5).toISOString(), edited_at: null, moderation_state: 'published', highlighted_at: null, hidden_at: null, is_idea: false, profiles: who, rx: [] })
const comments = [
  cm(1, ppl[0], 'The drop at 0:02 is wild, ask @cat'),
  cm(2, ppl[1], '0:02 yes! and 0:05 too'),
  cm(3, ppl[2], '', { audio: `${AUTHOR}/song.webm` }),
  cm(4, ppl[0], 'Take two, for sure'),
]
const fixture = (mine = false) => ({ ...post(P, { body: 'Which take is better?', media: [V] }), author: mine ? ME : AUTHOR, comments: [{ count: comments.length }] })
const rpc = { comment_set_flag: () => null }
const friends = { friends_list: () => [{ id: ppl[1].id, username: 'cat', display_name: 'Cat', avatar_path: null, close: false, since: null }] }

const b = await launch()   // Chromium here refuses sound before the first user gesture (--autoplay-policy=user-gesture-required)

// ---- 1. The feed: sound by itself, no speaker button
let t = await open(b, '/app', { posts: [fixture()], tables: { comments }, rpc: { ...rpc, ...friends } })
await t.page.waitForSelector('.igp-slide video', { timeout: 15000 }).catch(() => {})
await t.page.evaluate(() => document.querySelector('.igp-slide video')?.scrollIntoView({ block: 'center' }))
await t.page.waitForFunction(() => { const v = document.querySelector('.igp-slide video'); return v && !v.paused && v.currentTime > 0.3 }, null, { timeout: 15000 }).catch(() => {})
check('feed: no speaker button on the video', await t.page.locator('.igp-vol, .igp-slide button[aria-label*="ound"]').count() === 0)
check('feed: the video plays by itself (silently until the first touch, as the browser requires)', await t.page.evaluate(() => { const v = document.querySelector('.igp-slide video'); return Boolean(v && !v.paused) }))
await t.page.keyboard.press('Shift')          // the first user gesture anywhere on the page
await t.page.waitForTimeout(300)
check('feed: after the first touch the video has its sound', await t.page.evaluate(() => { const v = document.querySelector('.igp-slide video'); return Boolean(v && !v.muted && !v.paused) }))

// ---- 2. The viewer: controls, Moments, conversation panel
const box = await t.page.locator('.igp-slide video').boundingBox()
await t.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
const pvv = t.page.locator('.pvv[role="dialog"]')
await pvv.waitFor({ timeout: 6000 }).catch(() => {})
await t.page.waitForFunction(() => { const v = document.querySelector('.pvv video'); return v && v.duration > 0 }, null, { timeout: 10000 }).catch(() => {})
const bar = pvv.locator('.pvv-bar')
const labels = await bar.locator('button').evaluateAll(bs => bs.map(x => x.getAttribute('aria-label')))
check('viewer: the post’s controls sit under the video (like, comments, comment at a time, share, save)',
  labels[0] === 'Like' && labels[1] === 'Comments, 4' && /^Comment at \d+:\d\d$/.test(labels[2] ?? '') && labels.includes('Share') && labels.includes('Save'), JSON.stringify(labels))
await pvv.locator('.pvv-mark').first().waitFor({ timeout: 6000 }).catch(() => {})
const marks = await pvv.locator('.pvv-mark').evaluateAll(bs => bs.map(x => x.getAttribute('aria-label')))
check('viewer: Moments mark the times people wrote about, with real counts', JSON.stringify(marks) === JSON.stringify(['0:02: 2 comments. Play from here', '0:05: 1 comment. Play from here']), JSON.stringify(marks))
await pvv.locator('.pvv-mark').nth(1).click()
await t.page.waitForTimeout(400)
const at5 = await t.page.evaluate(() => document.querySelector('.pvv video').currentTime)
check('viewer: a Moment jumps the video there', at5 >= 4.9 && at5 < 6.5, String(at5))
await pvv.locator('.pvv-mark').first().click()
await t.page.waitForFunction(() => { const v = document.querySelector('.pvv video'); return v.currentTime >= 2 && v.currentTime < 4 }, null, { timeout: 4000 }).catch(() => {})
await pvv.locator('.pvv-said', { hasText: 'Ben' }).waitFor({ timeout: 4000 }).catch(() => {})
const said = await pvv.locator('.pvv-said', { hasText: 'Ben' }).innerText().catch(e => String(e))
check('viewer: as the video passes a Moment, what was said about it shows on the video', said.includes('Ben') && said.includes('0:02') && said.includes('+1'), said)
await t.page.screenshot({ path: `${SHOTS}/viewer-moments.png` })
// ---- 2b. VYBE Pulse: the player's own controls
check('pulse: no native controls; a Pulse slider instead', await t.page.locator('.pvv video[controls]').count() === 0 && await pvv.locator('.pvl-pulse[role=slider]').count() === 1)
const line = await pvv.locator('.pvl-pulse .pvl-thread.on').getAttribute('d')
// Every point of the path as [x, y]; the highest point (smallest y) is the crest.
const pts = [...line.matchAll(/[ML ]?(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])])
const crest = pts.reduce((a, p) => (p[1] < a[1] ? p : a))
check('thread: one line that rises where the comments talk (0:02, two comments, is the crest)', await pvv.locator('.pvl-pulse i').count() === 0 && crest[1] < 16 && crest[0] < 500 && Math.max(...pts.map(p => p[1])) > 30, JSON.stringify({ crest, n: pts.length }))
const pulseBox = await pvv.locator('.pvl-pulse').boundingBox()
await t.page.mouse.move(pulseBox.x + pulseBox.width * 0.5, pulseBox.y + pulseBox.height / 2)
await t.page.mouse.down()
await t.page.mouse.move(pulseBox.x + pulseBox.width * 0.3, pulseBox.y + pulseBox.height / 2, { steps: 4 })
await t.page.waitForTimeout(500)
const lensTxt = await pvv.locator('.pvl-lens.open').innerText().catch(() => '')
check('pulse: press and drag opens the Lens with the time under the finger', /^\d:\d\d/.test(lensTxt.trim()) && await pvv.locator('.pvl-lens.open video').count() === 1, lensTxt)
await t.page.screenshot({ path: `${SHOTS}/pulse-lens.png` })
await t.page.mouse.up()
await t.page.waitForTimeout(300)
const afterScrub = await t.page.evaluate(() => { const v = document.querySelector('.pvv-stage > video'); return [v.currentTime, v.duration] })
check('pulse: letting go plays from there', Math.abs(afterScrub[0] - afterScrub[1] * 0.3) < 1.2, JSON.stringify(afterScrub))
const tapB = await pvv.locator('.pvl-tap').boundingBox()
const wasPaused = await t.page.evaluate(() => document.querySelector('.pvv-stage > video').paused)
await t.page.mouse.click(tapB.x + tapB.width / 2, tapB.y + tapB.height / 2)
await t.page.waitForTimeout(450)
check('pulse: a tap on the video plays or pauses it', await t.page.evaluate(() => document.querySelector('.pvv-stage > video').paused) === !wasPaused)
await t.page.evaluate(() => { document.querySelector('.pvv-stage > video').currentTime = 1 })
await t.page.mouse.click(tapB.x + tapB.width * 0.85, tapB.y + tapB.height / 2); await t.page.waitForTimeout(60); await t.page.mouse.click(tapB.x + tapB.width * 0.85, tapB.y + tapB.height / 2)
await t.page.waitForTimeout(300)
const fwd = await t.page.evaluate(() => { const v = document.querySelector('.pvv-stage > video'); return [v.currentTime, v.duration] })
check('pulse: a double tap on the right side skips forward (to the end of a short clip)', fwd[0] > 1.5, JSON.stringify(fwd))
await pvv.locator('.pvl-chip').click()
check('pulse: the speed chip changes the playback speed', await t.page.evaluate(() => document.querySelector('.pvv-stage > video').playbackRate) === 1.25)
await pvv.locator('.pvl-chip').click({ clickCount: 4 })
await pvv.locator('.pvl-pulse').focus(); await t.page.keyboard.press('Home')
check('pulse: the slider answers the keyboard', await t.page.evaluate(() => document.querySelector('.pvv-stage > video').currentTime) < 0.5)
await t.page.evaluate(() => document.querySelector('.pvv-stage > video').play())
await bar.getByRole('button', { name: 'Comments, 4' }).click()
const panel = pvv.locator('.pvv-talk')
await panel.getByText('Take two, for sure').waitFor({ timeout: 8000 }).catch(() => {})
check('panel: the composer starts folded to one row', await panel.locator('.cmt-fold').count() === 1 && await panel.locator('.cmt-input').count() === 0)
await panel.locator('.vn-wave.real i').first().waitFor({ timeout: 6000 }).catch(() => {})
check('panel: the voice note shows the recording’s own waveform', await panel.locator('.vn-wave.real i').count() === 36)
check('panel: a comment that is only a voice note has no bubble behind it', await panel.locator('.cmt-bubble.note-only').count() === 1)
await t.page.screenshot({ path: `${SHOTS}/panel-folded.png` })
check('viewer: the conversation opens in a panel while the video keeps playing', await panel.count() === 1 && await t.page.evaluate(() => !document.querySelector('.pvv video').paused))
check('viewer: mentions in comments link to the person', await panel.locator('a.cmt-at[href="/app/u/cat"]').count() === 1)
await panel.getByRole('button', { name: 'Play from 0:05' }).click()
await t.page.waitForTimeout(400)
const at5b = await t.page.evaluate(() => document.querySelector('.pvv video').currentTime)
check('viewer: a time in a comment jumps the video there', at5b >= 4.9 && at5b < 6.5, String(at5b))
await t.page.screenshot({ path: `${SHOTS}/viewer-panel-phone.png` })

// ---- 3. A voice note pauses the video, which carries on when the note stops
await t.page.evaluate(() => { const v = document.querySelector('.pvv video'); v.currentTime = 1; void v.play() })
await t.page.waitForTimeout(300)
await panel.getByRole('button', { name: /Play voice note/ }).click()
await t.page.waitForFunction(() => [...document.querySelectorAll('audio')].some(a => !a.paused), null, { timeout: 8000 }).catch(() => {})
await t.page.waitForTimeout(300)
check('voice note: playing it pauses the video', await t.page.evaluate(() => document.querySelector('.pvv video').paused && [...document.querySelectorAll('audio')].some(a => !a.paused)))
await panel.getByRole('button', { name: 'Pause voice note' }).click()
await t.page.waitForTimeout(500)
check('voice note: when it stops, the video carries on', await t.page.evaluate(() => !document.querySelector('.pvv video').paused))

// ---- 4. Comment at a time; @mentions
await t.page.evaluate(() => { document.querySelector('.pvv video').currentTime = 3 })
await t.page.waitForTimeout(300)
await bar.locator('.pvv-at').click()
await t.page.waitForTimeout(300)
const v = await panel.locator('.cmt-input').inputValue()
check('“Comment at” starts the comment with the moment and pauses the video', /^0:0[34] $/.test(v) && await t.page.evaluate(() => document.querySelector('.pvv video').paused), JSON.stringify(v))
await panel.locator('.cmt-input').pressSequentially('nice @ca')
await panel.locator('.cmt-mention').waitFor({ timeout: 4000 }).catch(() => {})
check('mentions: typing @ suggests people (from the conversation and friends)', await panel.locator('.cmt-mention [role=option]').count() >= 1 && await panel.locator('.cmt-mention').innerText().then(s => s.includes('@cat')))
await panel.locator('.cmt-input').press('Enter')
check('mentions: Enter puts the name in', /nice @cat $/.test(await panel.locator('.cmt-input').inputValue()), await panel.locator('.cmt-input').inputValue())
check('a photo or GIF can be added to a comment', await panel.getByRole('button', { name: 'Add a photo or GIF' }).count() === 1)
await panel.getByRole('button', { name: 'Post reply' }).click()
await t.page.waitForTimeout(500)
const sent = (t.seen.writes ?? []).filter(x => x.table === 'comments' && x.method === 'POST').pop()
check('the comment is sent with the moment and the mention, as written', /^0:0[34] nice @cat$/.test(sent?.body?.body ?? ''), JSON.stringify(sent?.body))
check('no sideways scroll (viewer, phone)', await t.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0)
await t.page.keyboard.press('Escape')                    // closes the panel first
await t.page.waitForTimeout(200)
check('Escape closes the panel first, then the viewer', await panel.count() === 0 && await pvv.count() === 1)
check('no page errors (feed and viewer)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- 5. Desktop: the panel sits beside the video
t = await open(b, '/app', { posts: [fixture()], tables: { comments }, rpc, viewport: { width: 1280, height: 820 } })
await t.page.waitForSelector('.igp-slide video', { timeout: 15000 }).catch(() => {})
await t.page.evaluate(() => document.querySelector('.igp-slide video')?.scrollIntoView({ block: 'center' }))
await t.page.waitForTimeout(500)
const db = await t.page.locator('.igp-slide video').boundingBox()
await t.page.mouse.click(db.x + db.width / 2, db.y + db.height / 2)
await t.page.locator('.pvv-bar').waitFor({ timeout: 6000 }).catch(() => {})
await t.page.getByRole('button', { name: 'Comments, 4' }).click()
await t.page.locator('.pvv-talk').getByText('Take two, for sure').waitFor({ timeout: 8000 }).catch(() => {})
const vb = await t.page.locator('.pvv-main').boundingBox(), pb = await t.page.locator('.pvv-talk').boundingBox()
check('desktop: the conversation sits beside the video', Boolean(vb && pb && vb.x + vb.width <= pb.x + 1 && pb.width >= 400), JSON.stringify({ vb, pb }))
await t.page.waitForTimeout(300)
await t.page.screenshot({ path: `${SHOTS}/viewer-panel-desktop.png` })
check('no page errors (desktop viewer)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- 6. The author marks an answer (the post asks a question)
t = await open(b, `/app/posts/${P}`, { posts: [fixture(true)], tables: { comments }, rpc })
await t.page.getByText('Take two, for sure').waitFor({ timeout: 10000 }).catch(() => {})
await t.page.locator('li', { hasText: 'Take two, for sure' }).getByRole('button', { name: 'More actions' }).first().click()
await t.page.locator('li', { hasText: 'Take two, for sure' }).getByRole('button', { name: 'Answer', exact: true }).click()
await t.page.waitForTimeout(400)
const fl = t.seen.rpc.filter(r => r.fn === 'comment_set_flag').pop()
check('the author can mark an answer (comment_set_flag with p_flag answer)', fl?.args?.p_flag === 'answer' && fl?.args?.p_on === true, JSON.stringify(fl?.args))
check('no page errors (answers)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- 7. Grouped notifications
const nt = (i, type, actor, read = false, entity = P) => ({ id: `99999999-0000-4000-8000-${String(i).padStart(12, '0')}`, type, entity_type: 'post', entity_id: entity, read_at: read ? new Date().toISOString() : null, created_at: new Date(Date.now() - i * 6e4).toISOString(), actor })
const notifications = [nt(1, 'comment', ppl[0]), nt(2, 'comment', ppl[1], true), nt(3, 'comment', ppl[2]), nt(4, 'comment', ppl[0]), nt(5, 'comment_mention', ppl[1]), nt(6, 'reaction', ppl[2], true)]
t = await open(b, '/app/notifications', { tables: { notifications } })
await t.page.getByText(/commented on your post/).first().waitFor({ timeout: 10000 }).catch(() => {})
const items = await t.page.locator('.list > a').allInnerTexts()
check('notifications: the same kind on the same post is grouped, people named once, with the real count',
  items.length === 3 && /Ben, Cat and 1 other commented on your post/.test(items[0]) && /4 notifications/.test(items[0]) && /Cat mentioned you in a comment/.test(items[1]), JSON.stringify(items))
await t.page.locator('.list > a').first().click()
await t.page.waitForTimeout(400)
const mark = (t.seen.writes ?? []).filter(x => x.table === 'notifications' && x.method === 'PATCH').pop()
check('notifications: opening a group marks each unread one in it as read', Boolean(mark && ['99999999-0000-4000-8000-000000000001', '99999999-0000-4000-8000-000000000003', '99999999-0000-4000-8000-000000000004'].every(id => decodeURIComponent(mark.q).includes(id)) && !decodeURIComponent(mark.q).includes('000000000002')), JSON.stringify(mark))
check('no page errors (notifications)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

await b.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
