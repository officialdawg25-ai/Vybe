// VYBE's share sheet (components/ShareSheet), against a MOCKED backend: chats, groups, friends, communities, pages,
// copy link, and the photo viewer's share. Build with VITE_SUPABASE_URL=https://mock.supabase.test, serve on BASE_URL.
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
const CAT = 'cccccccc-0000-4000-8000-000000000003'
const cat = { id: CAT, username: 'cat', display_name: 'Cat', avatar_path: null, verified_until: null }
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
  const ctx = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  const seen = { reactions: [], comments: [], uploads: [], saves: [], rpc: [] }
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
    if (p.startsWith('/rest/v1/rpc/')) seen.rpc.push({ fn: p.slice(13), body })
    if (p === '/rest/v1/rpc/my_profile') return json(me)
    if (p === '/rest/v1/rpc/start_dm') return json('c3')
    if (p === '/rest/v1/rpc/my_communities') return json([{ id: 'cm1', name: 'Pier Photographers', description: '', cover_path: null, avatar_path: null, topics: [], visibility: 'public', created_at: now, organization: null, members: 12, posts_14d: 3, upcoming_events: 0, my_status: 'active', my_role: 'member', notify: 'all', unread: 0, next_event: null, announcement: null },
      { id: 'cm2', name: 'Waiting room', description: '', cover_path: null, avatar_path: null, topics: [], visibility: 'private', created_at: now, organization: null, members: 4, posts_14d: 0, upcoming_events: 0, my_status: 'pending', my_role: null, notify: 'all', unread: 0, next_event: null, announcement: null }])
    if (p === '/rest/v1/conversation_members') {
      const sel = u.searchParams.get('select') ?? ''
      if (sel.includes('conversations(')) return json([{ conversation_id: 'c1', conversations: { id: 'c1', is_group: false, title: null } }, { conversation_id: 'c2', conversations: { id: 'c2', is_group: true, title: 'Weekend crew' } }])
      if (sel.includes('profiles:user_id')) return json([{ conversation_id: 'c1', profiles: bob }, { conversation_id: 'c2', profiles: bob }])
      return json([])
    }
    if (p === '/rest/v1/messages') return json(u.searchParams.get('select')?.startsWith('conversation_id,created_at') ? [{ conversation_id: 'c2', created_at: now }] : [])
    if (p === '/rest/v1/friendships') return json([{ requester: ME, addressee: OTHER }, { requester: CAT, addressee: ME }])
    if (p === '/rest/v1/organization_members') return json([{ role: 'owner', organizations: { id: 'o1', name: 'Night Co' } }])
    if (p === '/rest/v1/rpc/is_staff' || p === '/rest/v1/rpc/is_admin') return json(false)
    if (p === '/rest/v1/reactions' && r.method() === 'POST') { seen.reactions.push(body); return json([], 201) }
    if (p === '/rest/v1/saved_posts' && r.method() === 'POST') { seen.saves.push(body); return json([], 201) }
    if (p === '/rest/v1/comments' && r.method() === 'POST') { seen.comments.push(body); const row = { id: 'c-new', post_id: 'p1', author: ME, parent_id: null, created_at: now, edited_at: null, ...body, profiles: me }; return json(obj ? row : [row], 201) }
    if (p === '/rest/v1/posts') return json(obj ? post : [post])
    if (p === '/rest/v1/profiles') { const ids = u.searchParams.get('id') ?? ''; if (ids.startsWith('in.')) return json([bob, cat].filter(x => ids.includes(x.id))); return json(obj ? (u.searchParams.get('username') === 'eq.bob' ? bob : me) : [me]) }
    return json(obj ? null : [])
  })
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)))
  return { ctx, page, seen, errors }
}

const scan = async page => { await page.evaluate(axe); return (await page.evaluate(() => axe.run(document.querySelector('.sheet'), { resultTypes: ['violations'] }))).violations.filter(x => x.impact === 'serious' || x.impact === 'critical').map(x => `${x.id} (${x.impact}) ${x.nodes[0].html.slice(0, 90)}`) }
const LINK = /\/app\/posts\/p1$/
const openSheet = async page => {
  await page.goto(BASE + '/app'); await page.waitForSelector('.igp-media img', { timeout: 15000 }); await page.waitForTimeout(400)
  await page.locator('.igp').first().getByRole('button', { name: 'Share', exact: true }).click()
  const d = page.getByRole('dialog', { name: /Share this/ }); await d.waitFor({ timeout: 8000 }); await page.waitForTimeout(500)
  return d
}

// 1. The sheet: chats and groups, a friend without a chat, places to post, copy and other apps.
{
  const t = await mk()
  const d = await openSheet(t.page)
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/share-sheet.png` })
  const people = await d.getByRole('list', { name: 'Chats and friends' }).getByRole('button').evaluateAll(b => b.map(x => x.querySelector('.vsh-name').textContent + (x.querySelector('.sr-only')?.textContent ?? '')))
  check('Share opens VYBE’s sheet, not just the clipboard', await d.isVisible() && (await d.getAttribute('aria-label')) === 'Share this post')
  check('chats and groups come first, most recent first, then friends with no chat yet', JSON.stringify(people) === JSON.stringify(['Weekend crew, group', 'Bob', 'Cat']), JSON.stringify(people))
  const rows = await d.locator('.vsh-list b').allInnerTexts()
  check('post it to your feed, a community you are in (not one you only asked to join) and a page you run', JSON.stringify(rows) === JSON.stringify(['Your feed', 'Pier Photographers', 'Night Co']), JSON.stringify(rows))
  check('copy link is there', await d.getByRole('button', { name: 'Copy link' }).isVisible())
  await d.getByLabel('Search chats and friends').fill('wee'); await t.page.waitForTimeout(150)
  check('search narrows the chats', (await d.getByRole('list', { name: 'Chats and friends' }).getByRole('button').count()) === 1)
  await d.getByLabel('Search chats and friends').fill('')
  const a11y = await scan(t.page)
  check('no serious accessibility findings in the sheet', a11y.length === 0, a11y.join(' | '))
  await d.getByRole('list', { name: 'Chats and friends' }).getByRole('button', { name: /Weekend crew/ }).click(); await t.page.waitForTimeout(500)
  const draft = await t.page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? '{}'), `vybe:drafts:${ME}`)
  check('sending to a group opens that chat with the link in its message box (kept on this device only)', new URL(t.page.url()).pathname === '/app/messages/c2' && LINK.test(draft.c2?.body ?? ''), t.page.url() + ' ' + JSON.stringify(draft))
  check('no draft is written to the server for it', !t.seen.rpc.some(r => r.fn === 'message_drafts'))
  check('no page errors (sheet)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. A friend with no chat yet: the chat is started first, then opened with the link.
{
  const t = await mk()
  const d = await openSheet(t.page)
  await d.getByRole('list', { name: 'Chats and friends' }).getByRole('button', { name: 'Cat' }).click(); await t.page.waitForTimeout(700)
  const draft = await t.page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? '{}'), `vybe:drafts:${ME}`)
  check('starts a chat with the friend and opens it with the link ready', t.seen.rpc.some(r => r.fn === 'start_dm' && r.body?.other === CAT) && new URL(t.page.url()).pathname === '/app/messages/c3' && LINK.test(draft.c3?.body ?? ''))
  await t.ctx.close()
}

// 3. Post it on a page you run: the composer opens for that page with the link in it.
{
  const t = await mk()
  const d = await openSheet(t.page)
  await d.getByRole('button', { name: /Night Co/ }).click(); await t.page.waitForTimeout(900)
  const u = new URL(t.page.url())
  const val = await t.page.locator('textarea').first().inputValue().catch(() => '')
  check('posting on a page opens the composer for that page with the link', u.pathname === '/app/create' && u.searchParams.get('org') === 'o1' && LINK.test(val.trim()), u.href + ' ' + JSON.stringify(val))
  await t.ctx.close()
}

// 4. Copy link, and the photo viewer's share opens the same sheet.
{
  const t = await mk()
  let d = await openSheet(t.page)
  await d.getByRole('button', { name: 'Copy link' }).click(); await t.page.waitForTimeout(300)
  const clip = await t.page.evaluate(() => navigator.clipboard.readText()).catch(() => '')
  check('copy link copies the post’s link and says so', LINK.test(clip) && await t.page.getByText('Link copied').isVisible(), clip)
  await t.page.waitForTimeout(300)
  await t.page.locator('.igp-media').first().scrollIntoViewIfNeeded()
  const b = await t.page.locator('.igp-media').first().boundingBox()
  await t.page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await t.page.waitForTimeout(600)
  await t.page.locator('.lum').getByRole('button', { name: 'Share' }).click(); await t.page.waitForTimeout(600)
  d = t.page.getByRole('dialog', { name: /Share this/ })
  check('share in the photo viewer opens the same sheet', await d.isVisible())
  check('no page errors (copy, viewer)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await browser.close()
console.log(failures ? `${failures} check(s) failed` : 'All checks passed')
process.exit(failures ? 1 : 0)
