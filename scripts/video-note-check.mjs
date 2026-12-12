// Browser checks for the video note recorder (round circle with real controls), against the MOCKED backend with Chromium's
// fake camera and microphone: the 3-second timer, pause and resume (paused time is not counted), microphone off, stop,
// then review in the circle (tap to pause), Redo and Send. Also the folded comment composer that opens it.
// Run: bash scripts/media-fixtures.sh <dir>; build with the mock env; vite preview on :4174;
//      MEDIA_DIR=<dir> CHROMIUM_PATH=… SHOTS=… node scripts/video-note-check.mjs
import { chromium } from 'playwright'
import { open, post, AUTHOR } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const P = 'cccccccc-0000-4000-8000-0000000000b1'
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const t = await open(b, `/app/posts/${P}`, { posts: [{ ...post(P, { body: 'Sunset run' }), author: AUTHOR, comments: [{ count: 0 }] }], tables: { comments: [] } })
const errors = []; t.page.on('pageerror', e => errors.push(String(e)))
await t.page.locator('.cmt-fold').waitFor({ timeout: 15000 }).catch(() => {})
check('the comment composer starts folded, with a video note at hand', await t.page.locator('.cmt-fold').getByRole('button', { name: 'Record a video note' }).count() === 1)
await t.page.locator('.cmt-fold').getByRole('button', { name: 'Record a video note' }).click()
const sheet = t.page.getByRole('dialog', { name: 'Record a video note' })
await sheet.getByRole('button', { name: 'Start recording' }).waitFor({ timeout: 10000 }).catch(() => {})
check('the recorder opens on the live circle with its tools (close, timer, microphone, switch camera)',
  await sheet.getByRole('button', { name: 'Close' }).count() === 1 && await sheet.getByRole('button', { name: '3-second timer' }).count() === 1
  && await sheet.getByRole('button', { name: 'Turn the microphone off' }).count() === 1 && await sheet.getByRole('button', { name: 'Switch camera' }).count() === 1)
check('no light button when the camera has no light (never assumed)', await sheet.getByRole('button', { name: /light/ }).count() === 0)
await t.page.waitForTimeout(500)
await t.page.screenshot({ path: `${SHOTS}/vnote-ready.png` })

await sheet.getByRole('button', { name: '3-second timer' }).click()
check('the timer toggles on', await sheet.getByRole('button', { name: '3-second timer' }).getAttribute('aria-pressed') === 'true')
await sheet.getByRole('button', { name: 'Start recording' }).click()
await t.page.waitForTimeout(200)
check('with the timer, a countdown runs first (and can be cancelled)', /Recording in [123]/.test(await sheet.getByRole('status').innerText()) && await sheet.getByRole('button', { name: 'Cancel the countdown' }).count() === 1)
await t.page.screenshot({ path: `${SHOTS}/vnote-countdown.png` })
await sheet.getByRole('button', { name: 'Stop recording' }).waitFor({ timeout: 5000 }).catch(() => {})
check('then it records', await sheet.getByRole('button', { name: 'Stop recording' }).count() === 1 && await sheet.locator('.vn-circle.rec').count() === 1)
await t.page.waitForTimeout(1300)
await sheet.getByRole('button', { name: 'Pause recording' }).click()
const p1 = await sheet.getByRole('status').innerText()
await t.page.waitForTimeout(1500)
const p2 = await sheet.getByRole('status').innerText()
check('pause holds the clock still (paused time is not counted)', p1 === p2 && /paused/.test(p2) && /left/.test(p2), JSON.stringify([p1, p2]))
await t.page.screenshot({ path: `${SHOTS}/vnote-paused.png` })
await sheet.getByRole('button', { name: 'Resume recording' }).click()
await sheet.getByRole('button', { name: 'Turn the microphone off' }).click()
await t.page.waitForTimeout(300)
check('the microphone can be turned off while recording, and says so', /mic off/.test(await sheet.getByRole('status').innerText()) && await t.page.evaluate(() => [...document.querySelectorAll('.vn-sheet video')].some(v => v.srcObject && v.srcObject.getAudioTracks().every(a => !a.enabled))))
await t.page.screenshot({ path: `${SHOTS}/vnote-recording.png` })
await t.page.waitForTimeout(900)
await sheet.getByRole('button', { name: 'Stop recording' }).click()
await sheet.getByRole('button', { name: 'Send' }).waitFor({ timeout: 5000 }).catch(() => {})
const rv = await sheet.getByRole('status').innerText()
const secs = Number((/0:(\d\d) recorded/.exec(rv) ?? [])[1])
check('review: the length is the recorded time only (about 2 s, not the paused 1.5 s)', secs >= 1 && secs <= 3 && /without sound/.test(rv), rv)
check('review: Redo, Send and play/pause', await sheet.getByRole('button', { name: 'Redo' }).count() === 1 && await sheet.getByRole('button', { name: 'Send' }).count() === 1 && await sheet.getByRole('button', { name: 'Pause', exact: true }).count() === 1)
await sheet.locator('.vn-circle').click()
await t.page.waitForTimeout(200)
check('review: tapping the circle pauses the clip', await sheet.getByRole('button', { name: 'Play your video note' }).count() === 1 && await t.page.evaluate(() => document.querySelector('.vn-circle video').paused))
await t.page.screenshot({ path: `${SHOTS}/vnote-review.png` })
await sheet.getByRole('button', { name: 'Redo' }).click()
await sheet.getByRole('button', { name: 'Start recording' }).waitFor({ timeout: 6000 }).catch(() => {})
check('Redo goes back to the live camera', await sheet.getByRole('button', { name: 'Start recording' }).count() === 1)
await sheet.getByRole('button', { name: 'Close' }).click()
check('Close leaves the comment box as it was', await t.page.locator('.vn-sheet').count() === 0 && await t.page.locator('.cmt-fold').count() === 1)
check('no page errors', errors.length === 0, errors.join(' | '))
await b.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
