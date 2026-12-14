// The photo viewer (components/MediaViewer) opened from a feed post, against a MOCKED backend: the post's own controls,
// ambient light, filmstrip, clean view, loupe, the conversation beside the photo, and "Ask about this detail" (a zoomed
// detail becomes the picture of a new comment, sent only when the member sends it).
// Build with VITE_SUPABASE_URL=https://mock.supabase.test, serve on BASE_URL (default http://localhost:4174).
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const SHOTS = process.env.SHOTS
const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const now = new Date().toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'alice@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: null, cover_path: null, interests: [], onboarded_at: now, verified_until: null, show_followers: 'public', follow_policy: 'everyone', dm_policy: 'everyone' }
const bob = { id: OTHER, username: 'bob', display_name: 'Bob', avatar_path: null, verified_until: null }
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }

// Two real photos (1200x900), each in four coloured quarters, made in the browser.
const gen = await browser.newPage()
const photo = async hue => Buffer.from(await gen.evaluate(h => {
  const c = document.createElement('canvas'); c.width = 1200; c.height = 900; const g = c.getContext('2d')
  ;[[0, 0], [600, 0], [0, 450], [600, 450]].forEach(([x, y], k) => { g.fillStyle = `hsl(${h + k * 70},75%,50%)`; g.fillRect(x, y, 600, 450) })
  return c.toDataURL('image/png').split(',')[1]
}, hue), 'base64')
const PHOTOS = { 'a.png': await photo(10), 'b.png': await photo(190) }
await gen.close()

const post = {
  id: 'p1', author: OTHER, body: 'Golden hour on the pier. Who else was there?', media_path: null, media_type: null, visibility: 'public', community_id: null, event_id: null,
  created_at: now, edited_at: null, profiles: bob, reactions: [{ count: 4 }], comments: [{ count: 2 }], mine_reaction: [], mine_save: [], tags: [],
  post_media: [{ path: `${OTHER}/a.png`, type: 'image', sort: 0, poster_path: null, display_path: null }, { path: `${OTHER}/b.png`, type: 'image', sort: 1, poster_path: null, display_path: null }],
}

const mk = async (viewport = { width: 390, height: 844 }) => {
  const ctx = await browser.newContext({ viewport })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  const seen = { reactions: [], comments: [], uploads: [], saves: [] }
  const ch = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range' }
  await ctx.route('https://r2.mock.test/**', route => {
    const r = route.request()
    if (r.method() !== 'OPTIONS') seen.uploads.push({ type: r.headers()['content-type'], body: r.postDataBuffer() })
    return route.fulfill({ status: r.method() === 'OPTIONS' ? 204 : 200, headers: ch, body: '' })
  })
  await ctx.route('https://mock.supabase.test/**', route => {
    const r = route.request(), u = new URL(r.url())
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: ch })
    const json = (b, status = 200) => route.fulfill({ status, headers: ch, contentType: 'application/json', body: JSON.stringify(b) })
    const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object'), p = u.pathname
    let body = null; try { body = JSON.parse(r.postData() ?? 'null') } catch {}
    if (p.startsWith('/storage/v1/object/sign/media/') && r.method() === 'GET') { const f = p.split('/').pop(); return route.fulfill({ status: 200, headers: { ...ch, 'content-type': 'image/png' }, body: PHOTOS[f] ?? PHOTOS['a.png'] }) }
    if (p === '/functions/v1/media-url') {
      if (body?.action === 'sign') return json({ urls: Object.fromEntries((body.paths ?? []).map(x => [x, `https://mock.supabase.test/storage/v1/object/sign/media/${x}?token=t`])) })
      if (body?.action === 'upload-url') { const path = `${ME}/r2-detail.jpg`; return json({ url: `https://r2.mock.test/vybe/media/${path}?X-Amz-Signature=x`, path, headers: { 'content-type': body.type } }) }
      if (body?.action === 'confirm') return json({ path: body.path })
      return json({ ok: true })
    }
    if (p === '/functions/v1/stream-video') return json({ videos: {} })
    if (p === '/rest/v1/rpc/my_profile') return json(me)
    if (p === '/rest/v1/rpc/is_staff' || p === '/rest/v1/rpc/is_admin') return json(false)
    if (p === '/rest/v1/reactions' && r.method() === 'POST') { seen.reactions.push(body); return json([], 201) }
    if (p === '/rest/v1/saved_posts' && r.method() === 'POST') { seen.saves.push(body); return json([], 201) }
    if (p === '/rest/v1/comments' && r.method() === 'POST') { seen.comments.push(body); const row = { id: 'c-new', post_id: 'p1', author: ME, parent_id: null, created_at: now, edited_at: null, ...body, profiles: me }; return json(obj ? row : [row], 201) }
    if (p === '/rest/v1/posts') return json(obj ? post : [post])
    if (p === '/rest/v1/profiles') return json(obj ? (u.searchParams.get('username') === 'eq.bob' ? bob : me) : [me])
    return json(obj ? null : [])
  })
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)))
  return { ctx, page, seen, errors }
}
// Every axe rule (as media-check does), serious and critical findings.
const scan = async page => { await page.evaluate(axe); return (await page.evaluate(() => axe.run(document.querySelector('.lum'), { resultTypes: ['violations'] }))).violations.filter(x => x.impact === 'serious' || x.impact === 'critical').map(x => `${x.id} (${x.impact}) ${x.nodes[0].html.slice(0, 90)}`) }
const openViewer = async page => {
  await page.goto(BASE + '/app'); await page.waitForSelector('.igp-media img', { timeout: 15000 }); await page.waitForTimeout(500)
  await page.locator('.igp-media').first().scrollIntoViewIfNeeded(); await page.waitForTimeout(300)
  const b = await page.locator('.igp-media').first().boundingBox()
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(500)
}

let t = await mk()
await openViewer(t.page)
const dlg = t.page.getByRole('dialog', { name: 'Photo 1 of 2' })
check('a tap on a post photo opens the viewer on that photo', await dlg.isVisible())
await t.page.waitForSelector('.pv-stage img', { timeout: 10000 }); await t.page.waitForTimeout(400)
const amb = await t.page.locator('.lum-amb').evaluate(e => getComputedStyle(e).backgroundImage).catch(() => '')
check('ambient light: the room behind the photo is lit by the same picture', /a\.png/.test(amb), amb.slice(0, 120))
check('who posted it is shown, with a way to their profile', await dlg.getByRole('button', { name: /^Bob\b.*open their profile$/ }).isVisible())
check('the caption is shown', await dlg.getByText('Golden hour on the pier').isVisible())
check('the post’s own controls are there: like, conversation, share, save', await dlg.getByRole('button', { name: 'Like, 4' }).isVisible() && await dlg.getByRole('button', { name: 'Comments, 2' }).isVisible() && await dlg.getByRole('button', { name: 'Share' }).isVisible() && await dlg.getByRole('button', { name: 'Save' }).isVisible())
check('a filmstrip shows both photos, the first one marked', await dlg.getByRole('group', { name: 'Photos in this post' }).getByRole('button').count() === 2 && await dlg.getByRole('button', { name: 'Photo 1 of 2' }).getAttribute('aria-current') === 'true')
check('before zooming there is no detail button, only a hint', await dlg.getByRole('button', { name: 'Ask about this detail' }).count() === 0 && await dlg.getByText('Zoom in to ask about a detail').isVisible())
let v = await scan(t.page)
check('axe: photo viewer', v.length === 0, v.join(' | '))
if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/photo-viewer.png` })

await dlg.getByRole('button', { name: 'Like, 4' }).click(); await t.page.waitForTimeout(400)
check('Like in the viewer likes the post (and shows it)', t.seen.reactions.length === 1 && t.seen.reactions[0].post_id === 'p1' && await dlg.getByRole('button', { name: 'Unlike, 5' }).isVisible(), JSON.stringify(t.seen.reactions))

// Clean view: one tap on the photo hides the controls; another brings them back.
const st = await t.page.locator('.pv-stage').boundingBox()
await t.page.mouse.click(st.x + st.width / 2, st.y + st.height / 2); await t.page.waitForTimeout(500)
const bare = await t.page.locator('.lum').evaluate(e => [e.classList.contains('bare'), getComputedStyle(e.querySelector('.pv-close')).opacity])
check('one tap leaves just the photo (clean view)', bare[0] && Number(bare[1]) < 0.05, JSON.stringify(bare))
await t.page.mouse.click(st.x + st.width / 2, st.y + st.height / 2); await t.page.waitForTimeout(500)
check('another tap brings the controls back', !(await t.page.locator('.lum').evaluate(e => e.classList.contains('bare'))))

// Loupe: press and hold.
await t.page.mouse.move(st.x + st.width * 0.3, st.y + st.height / 2); await t.page.mouse.down(); await t.page.waitForTimeout(700)
const lens = await t.page.locator('.lum-loupe').evaluate(e => ({ bg: getComputedStyle(e).backgroundImage, size: getComputedStyle(e).backgroundSize })).catch(() => null)
check('press and hold shows a loupe with the same photo, magnified', Boolean(lens && /a\.png/.test(lens.bg)), JSON.stringify(lens))
await t.page.mouse.move(st.x + st.width * 0.6, st.y + st.height / 2, { steps: 4 }); await t.page.waitForTimeout(100)
await t.page.mouse.up(); await t.page.waitForTimeout(500)
check('letting go hides the loupe and is not a tap (the controls stay)', await t.page.locator('.lum-loupe').count() === 0 && !(await t.page.locator('.lum').evaluate(e => e.classList.contains('bare'))))

// The filmstrip goes to a photo.
await dlg.getByRole('button', { name: 'Photo 2 of 2' }).click(); await t.page.waitForTimeout(500)
check('the filmstrip goes to the photo tapped', await t.page.getByRole('dialog', { name: 'Photo 2 of 2' }).isVisible() && /b\.png/.test(await t.page.locator('.lum-amb').evaluate(e => getComputedStyle(e).backgroundImage)))
await t.page.keyboard.press('ArrowLeft'); await t.page.waitForTimeout(400)

// Ask about this detail.
await t.page.keyboard.press('+'); await t.page.waitForTimeout(400)
const ask = t.page.getByRole('button', { name: 'Ask about this detail' })
check('zooming in brings up “Ask about this detail”', await ask.isVisible())
if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/photo-viewer-detail.png` })
await ask.click()
await t.page.getByRole('complementary', { name: 'Conversation' }).waitFor({ timeout: 8000 }).catch(() => {})
await t.page.locator('.cmt-pic-pre img').waitFor({ timeout: 8000 }).catch(() => {})
check('it opens the conversation beside the photo with the detail ready as the comment’s picture', await t.page.getByRole('complementary', { name: 'Conversation' }).isVisible() && await t.page.locator('.cmt-pic-pre img').isVisible())
check('nothing is sent until the member sends it', t.seen.comments.length === 0 && t.seen.uploads.length === 0)
const pre = await t.page.locator('.cmt-pic-pre img').evaluate(async im => { await im.decode().catch(() => {}); return { w: im.naturalWidth, h: im.naturalHeight } })
// 390 px wide phone: the 1200x900 photo shows 390 px wide, ×1.5 = 585 px, so 390/585 of its width is on screen (800 px of
// the original) and all of its height (the zoomed photo is still shorter than the screen).
check('the picture is exactly the part on screen, cut from the full-size photo', Math.abs(pre.w - 800) <= 4 && pre.h === 900, JSON.stringify(pre))
if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/photo-viewer-talk.png` })
await t.page.getByLabel('Write a comment').fill('What is this blue thing?')
await t.page.getByRole('button', { name: 'Post reply' }).click(); await t.page.waitForTimeout(1200)
check('sending uploads the detail as a JPEG and saves the comment with it', t.seen.uploads.length === 1 && t.seen.uploads[0].type === 'image/jpeg' && t.seen.comments[0]?.image_path === `${ME}/r2-detail.jpg` && t.seen.comments[0]?.body === 'What is this blue thing?', JSON.stringify({ up: t.seen.uploads.map(x => x.type), c: t.seen.comments }))
v = await scan(t.page)
check('axe: viewer with the conversation open', v.length === 0, v.join(' | '))
await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(300)
check('Escape closes the conversation first, the photo stays', await t.page.getByRole('complementary', { name: 'Conversation' }).count() === 0 && await t.page.locator('.lum').count() === 1)
await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(400)
check('Escape again closes the viewer', await t.page.locator('.lum').count() === 0)
check('no page errors', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// The author chip goes to their profile; desktop puts the conversation beside the photo.
t = await mk({ width: 1280, height: 800 })
await openViewer(t.page)
await t.page.getByRole('dialog').getByRole('button', { name: /^Comments/ }).click(); await t.page.waitForTimeout(600)
const side = await t.page.evaluate(() => { const a = document.querySelector('.pvv-talk')?.getBoundingClientRect(), m = document.querySelector('.pvv-main')?.getBoundingClientRect(); return a && m ? { talkLeft: a.left, mainRight: m.right, w: a.width } : null })
check('on a large screen the conversation sits beside the photo', Boolean(side && side.talkLeft >= side.mainRight - 1 && side.w > 300), JSON.stringify(side))
await t.page.getByRole('button', { name: /^Bob\b.*open their profile$/ }).click(); await t.page.waitForTimeout(800)
check('the author chip closes the viewer and opens their profile', new URL(t.page.url()).pathname === '/app/u/bob' && await t.page.locator('.lum').count() === 0, t.page.url())
check('no page errors (desktop)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

await browser.close()
if (failures) { console.log(`${failures} check(s) failed`); process.exit(1) }
console.log('All photo viewer checks passed')
