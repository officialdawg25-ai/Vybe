// Browser checks, MOCKED backend (scripts/media-harness.mjs):
//  * landing: Join VYBE and VYBE Experience side by side on a phone;
//  * comments: the action row stays on one line (the rest behind ⋯), a highlighted voice note's gold mark clears the waveform;
//  * post options: grouped by intent, quick actions first, every earlier control still there;
//  * Discover: category covers kept on the device paint on the first frame (no colour-only cards while the list reloads).
// Run: bash scripts/media-fixtures.sh <dir>; build with the mock env; vite preview on :4174;
//      MEDIA_DIR=<dir> CHROMIUM_PATH=… SHOTS=… node scripts/polish-check.mjs
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launch, open, post, AUTHOR, ME, me, BASE, MEDIA } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + JSON.stringify(detail) : ''}`); if (!ok) failed++ }
const b = await launch()

// ---- 1. Landing
{
  const ctx = await b.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' })
  const join = page.locator('[data-cta="hero-join"]'), exp = page.locator('[data-cta="hero-explore"]')
  await exp.waitFor({ timeout: 10000 })
  await page.waitForTimeout(1600)
  const [a, c] = [await join.boundingBox(), await exp.boundingBox()]
  check('landing: the second button reads “VYBE Experience”', (await exp.innerText()).trim() === 'VYBE Experience', await exp.innerText())
  check('landing: Join VYBE and VYBE Experience sit side by side (360px phone)', a && c && Math.abs(a.y - c.y) < 2 && c.x >= a.x + a.width - 1, { a, c })
  check('landing: neither spills off the screen', c && c.x + c.width <= 360)
  await page.screenshot({ path: `${SHOTS}/landing-cta.png` })
  await ctx.close()
}

// ---- 2. Comments on my post: one-line actions, ⋯ menu, highlighted voice note
const P = 'cccccccc-0000-4000-8000-000000000101'
const ben = { id: 'dddddddd-0000-4000-8000-000000000001', username: 'ben', display_name: 'Ben', avatar_path: null, verified_until: null }
const cm = (i, body, o = {}) => ({ id: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`, post_id: P, author: o.mine ? ME : ben.id, parent_id: null, body, audio_path: o.audio ?? null, audio_ms: o.audio ? 6000 : null,
  video_path: null, video_ms: null, image_path: null, answered_at: null, created_at: new Date(Date.now() - (10 - i) * 6e5).toISOString(), edited_at: null, moderation_state: 'published',
  highlighted_at: o.hl ? new Date().toISOString() : null, hidden_at: null, is_idea: false, profiles: o.mine ? me : ben, rx: [] })
{
  const comments = [cm(1, '', { audio: `${AUTHOR}/song.webm`, hl: true }), cm(2, 'Love this, the light at the end is perfect'), cm(3, 'Mine, to edit', { mine: true })]
  const t = await open(b, `/app/posts/${P}`, { posts: [{ ...post(P, { body: 'Golden hour', media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }] }), author: ME, profiles: me, comments: [{ count: 3 }] }], tables: { comments }, rpc: { comment_set_flag: () => null } })
  await t.page.locator('.cmt-actions').first().waitFor({ timeout: 10000 })
  await t.page.waitForTimeout(500)
  const rows = await t.page.evaluate(() => [...document.querySelectorAll('.cmt-actions')].map(r => { const kids = [...r.children].map(k => k.getBoundingClientRect()).filter(x => x.width), mid = kids.map(k => k.top + k.height / 2); return { tops: Math.max(...mid) - Math.min(...mid) < 6 ? 1 : 2, over: r.scrollWidth > r.clientWidth + 1, h: Math.round(r.getBoundingClientRect().height) } }))
  check('comments: every action row stays on one line', rows.length === 3 && rows.every(r => r.tops === 1 && !r.over), rows)
  const gap = await t.page.evaluate(() => { const bub = document.querySelector('.cmt-is-hl .cmt-bubble.note-only'), vn = bub?.querySelector('.voice-note'); if (!bub || !vn) return null; return vn.getBoundingClientRect().left - bub.getBoundingClientRect().left })
  check('comments: a highlighted voice note’s gold mark stands clear of the waveform', gap != null && gap >= 8, gap)
  await t.page.locator('li.cmt').first().scrollIntoViewIfNeeded(); await t.page.waitForTimeout(300)
  await t.page.screenshot({ path: `${SHOTS}/comments-row.png` })
  const li = t.page.locator('li.cmt', { hasText: 'Love this' })
  await li.getByRole('button', { name: 'More actions' }).click()
  const menu = t.page.getByRole('group', { name: 'Comment actions' })
  check('comments: ⋯ holds the author’s tools (Highlight, Hide, Delete, Report)', /Highlight[\s\S]*Hide[\s\S]*Delete[\s\S]*Report/.test(await menu.innerText()), await menu.innerText())
  const box = await menu.boundingBox()
  const top = await t.page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.cmt-menu') != null, [box.x + box.width / 2, box.y + box.height / 2])
  check('comments: the open menu is on top of the comments around it', top)
  await t.page.screenshot({ path: `${SHOTS}/comments-menu.png` })
  await menu.getByRole('button', { name: 'Highlight' }).click(); await t.page.waitForTimeout(300)
  check('comments: Highlight from the menu asks the server', t.seen.rpc.some(r => (r.fn ?? r.name) === 'comment_set_flag'), t.seen.rpc)
  check('no page errors (comments)', t.errors.length === 0, t.errors)
  await t.ctx.close()
}

// ---- 3. Post options
{
  const other = { ...post('cccccccc-0000-4000-8000-000000000201', { body: 'Rooftop session tonight', media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }], song: true }), comments: [{ count: 2 }] }
  let t = await open(b, '/app', { posts: [other], tables: { comments: [] } })
  await t.page.getByRole('button', { name: 'More options' }).first().click()
  const sheet = t.page.getByRole('dialog', { name: 'Post options' })
  await sheet.waitFor({ timeout: 6000 })
  const dock = await sheet.getByRole('group', { name: 'Quick actions' }).getByRole('button').allInnerTexts()
  check('post options: quick actions first (save, share, copy link, comments, open)', ['Save', 'Share', 'Copy link', 'Comments', 'Open post'].every(n => dock.includes(n)), dock)
  check('post options: the post itself is described (song)', (await sheet.locator('.pox-facts').innerText()).includes('Test tone'))
  for (const n of ['Not interested', 'More like this', 'Why am I seeing this?', 'Hide post', 'Report post']) check(`post options: “${n}” is still there`, await sheet.getByRole('button', { name: n }).count() === 1)
  await sheet.screenshot({ path: `${SHOTS}/post-options-other.png` })
  await sheet.getByRole('button', { name: 'Copy link' }).click().catch(() => {})
  const used = await t.page.evaluate(() => localStorage.getItem('vybe:post-options-use'))
  check('post options: what you use is counted on this device only', /"copy":1/.test(used ?? ''), used)
  await t.page.getByRole('button', { name: 'More options' }).first().click()
  const first = await t.page.getByRole('dialog', { name: 'Post options' }).getByRole('group', { name: 'Quick actions' }).getByRole('button').first().innerText()
  check('post options: the action used most comes first next time', first.trim() === 'Copy link', first)
  check('no page errors (post options)', t.errors.length === 0, t.errors)
  await t.ctx.close()

  const mine = { ...post('cccccccc-0000-4000-8000-000000000202', { body: 'My night out', media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }] }), author: ME, profiles: me, comments: [{ count: 0 }] }
  t = await open(b, '/app', { posts: [mine], tables: { comments: [] } })
  await t.page.getByRole('button', { name: 'More options' }).first().click()
  const s2 = t.page.getByRole('dialog', { name: 'Post options' })
  await s2.waitFor({ timeout: 6000 })
  for (const n of ['Edit caption', 'Delete post']) check(`post options (mine): “${n}”`, await s2.getByRole('button', { name: n }).count() === 1)
  for (const n of ['Commenting', 'Conversation can appear on Discover', 'Show like and comment counts']) check(`post options (mine): switch “${n}” is on`, await s2.getByRole('switch', { name: n }).getAttribute('aria-checked') === 'true')
  check('post options (mine): switch “Ripples” shows off', await s2.getByRole('switch', { name: /Ripples/ }).getAttribute('aria-checked') === 'false')
  check('post options (mine): who can comment', await s2.getByRole('group', { name: 'Who can comment' }).isVisible())
  check('post options (mine): no feed tuning on your own post', await s2.getByRole('button', { name: 'Not interested' }).count() === 0)
  await t.page.setViewportSize({ width: 390, height: 1400 }); await t.page.waitForTimeout(200)
  await s2.screenshot({ path: `${SHOTS}/post-options-mine.png` })
  check('no page errors (post options, mine)', t.errors.length === 0, t.errors)
  await t.ctx.close()
}

// ---- 4. Discover: covers kept on the device paint at once
{
  const jpg = readFileSync(join(MEDIA, 'landscape.jpg'))
  const kept = JSON.stringify([['music', 'discover/m.jpg'], ['things', 'discover/t.jpg'], ['comedy', 'discover/c.jpg'], ['artists', 'discover/a.jpg'], ['communities', 'discover/o.jpg']])
  const cats = [{ slug: 'comedy', label: 'Comedy', group_key: 'events', sort: 1, active: true }]
  const slowTiles = { n: 0 }
  const t = await open(b, '/app/discover', {
    storage: { 'vybe:tile-media:v1': kept, 'vybe:categories:v1': JSON.stringify(cats) },
    tables: { event_categories: cats },
    routes: async ctx => {
      await ctx.route('**/functions/v1/brand-media/**', r => r.fulfill({ status: 200, contentType: 'image/jpeg', body: jpg, headers: { 'access-control-allow-origin': '*' } }))
      // The fresh cover list is slow: the kept one must already be on screen.
      await ctx.route('**/rest/v1/discover_tiles*', async r => { slowTiles.n++; await new Promise(f => setTimeout(f, 4000)); r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify([{ id: 'music', media_path: 'discover/m.jpg' }, { id: 'things', media_path: 'discover/t.jpg' }, { id: 'comedy', media_path: 'discover/c.jpg' }, { id: 'artists', media_path: 'discover/a.jpg' }, { id: 'communities', media_path: 'discover/o.jpg' }]) }) })
    },
  })
  await t.page.locator('.crail-item').first().waitFor({ timeout: 10000 })
  await t.page.waitForTimeout(1200)
  const st = await t.page.evaluate(() => { const ids = ['music', 'things', 'comedy', 'artists', 'communities']; return ids.map(id => { const a = document.querySelector(`.crail-item[href="/app/discover/c/${id}"] .crail-tile`); return a ? getComputedStyle(a).backgroundImage.includes('brand-media') : null }) })
  check('Discover: every kept cover (events, comedy, artists, communities) is painted before the cover list answers', st.every(Boolean), st)
  check('Discover: a kept category has its tile at once', await t.page.locator('.crail-item[href="/app/discover/c/comedy"]').count() > 0)
  await t.page.screenshot({ path: `${SHOTS}/discover-rail.png` })
  check('no page errors (Discover)', t.errors.length === 0, t.errors)
  await t.ctx.close()
}

await b.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
