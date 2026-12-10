// Group calls and screen sharing (migration 95) end to end against a REAL LiveKit server (start one first:
//   livekit-server --dev --bind 127.0.0.1 --node-ip 127.0.0.1          dev keys devkey / secret, ws://127.0.0.1:7880).
// The app runs from a local build with the Supabase API mocked (one shared in-memory call, so all three browsers see the
// same database). The token function is replaced by tokens signed here for the dev server with the same grants the Edge
// Function gives a group call member. Three browsers in one group chat: Alice starts a video call, Bob and Carol join it
// from the chat's "Join" banner, Bob shares his screen, Bob leaves. Everything asserted is what each browser actually shows.
import { chromium } from 'playwright'
import { createHmac } from 'node:crypto'

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const LK_URL = process.env.LK_URL ?? 'ws://127.0.0.1:7880'
const KEY = 'devkey', SECRET = 'secret'
const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'bbbbbbbb-0000-4000-8000-000000000002', C = 'cccccccc-0000-4000-8000-000000000003'
const NAMES = { [A]: 'Alice', [B]: 'Bongani', [C]: 'Carol' }
const CONV = '99999999-0000-4000-8000-000000000095'
const now = new Date().toISOString()
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url')
const jwt = claims => { const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64(claims); return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}` }
const t = () => Math.floor(Date.now() / 1000)
const prof = id => ({ id, username: NAMES[id].toLowerCase(), display_name: NAMES[id], avatar_path: null, verified_until: null, onboarded_at: now, interests: [] })
const session = uid => { const tk = `${b64({ alg: 'none' })}.${b64({ sub: uid, aud: 'authenticated', exp: t() + 3600 })}.sig`; return { access_token: tk, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: t() + 3600, user: { id: uid, aud: 'authenticated', email: `${uid.slice(0, 4)}@example.com`, app_metadata: {}, user_metadata: {} } } }

// The shared "database": one group call at most, with who has joined. Mirrors start_group_call / call_join / call_leave.
const srv = { call: null, joined: new Set(), rpcs: [] }

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--auto-select-desktop-capture-source=Entire screen', '--auto-accept-this-tab-capture'] })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise(r => setTimeout(r, 300)) } return false }

async function open(uid, viewport) {
  const ctx = await browser.newContext({ viewport, permissions: ['camera', 'microphone'] })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session(uid)))
  await ctx.route('https://mock.supabase.test/**', async route => {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = (b, status = 200) => route.fulfill({ status, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
    const one = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    const body = () => { try { return JSON.parse(r.postData() ?? 'null') } catch { return null } }
    const p = u.pathname
    if (p === '/functions/v1/livekit-token') {
      const b = body() ?? {}
      if (!srv.call || b.call_id !== srv.call.id || !srv.joined.has(uid)) return json({ error: 'Join the call first' }, 403)
      // The Edge Function's grant for a group call member: publish (camera, microphone, screen) and subscribe in the call's room.
      return json({ token: jwt({ iss: KEY, sub: uid, name: NAMES[uid], nbf: t() - 10, exp: t() + 3600, metadata: JSON.stringify({ role: 'member' }), video: { room: srv.call.room, roomJoin: true, canSubscribe: true, canPublish: true, canPublishData: true } }), url: LK_URL, room: srv.call.room, kind: srv.call.kind, name: NAMES[uid], is_group: true })
    }
    if (p.startsWith('/rest/v1/rpc/')) {
      const fn = p.slice('/rest/v1/rpc/'.length), b = body(); srv.rpcs.push({ uid, fn, b })
      if (fn === 'my_profile') return json(prof(uid))
      if (fn === 'start_group_call') {
        if (srv.call?.status === 'active') { srv.joined.add(uid); return json({ ...srv.call, is_group: true, existing: true }) }
        srv.call = { id: 'eeeeeeee-0000-4000-8000-000000000095', conversation_id: CONV, caller: uid, callee: null, kind: b.p_kind, status: 'active', room: `call-e2e${Date.now()}`, created_at: new Date().toISOString(), is_group: true, max_participants: 8 }
        srv.joined.add(uid); return json({ ...srv.call, existing: false })
      }
      if (fn === 'call_join') { if (srv.call?.status !== 'active') return json({ message: 'This call has ended' }, 400); srv.joined.add(uid); return json(null) }
      if (fn === 'call_leave') { srv.joined.delete(uid); if (!srv.joined.size && srv.call) srv.call.status = 'ended'; return json(null) }
      if (fn === 'start_call') return json({ message: 'Use a group call in group chats' }, 400)
      return json(null)
    }
    const tb = p.replace('/rest/v1/', '')
    if (tb === 'conversations') return json(one ? { id: CONV, is_group: true, title: 'Gig crew', key_epoch: 0 } : [{ id: CONV, is_group: true, title: 'Gig crew' }])
    if (tb === 'conversation_members') {
      const others = [A, B, C].filter(x => x !== uid).map(x => ({ conversation_id: CONV, user_id: x, profiles: prof(x) }))
      return json(u.searchParams.get('user_id')?.startsWith('eq.') ? [{ conversation_id: CONV, last_read_at: now, conversations: { id: CONV, is_group: true, title: 'Gig crew' } }] : others)
    }
    if (tb === 'calls') {
      const rows = srv.call && srv.call.status === 'active' && (u.searchParams.get('is_group') === 'eq.true' || u.searchParams.get('id') === `eq.${srv.call.id}`) ? [srv.call] : []
      return json(one ? rows[0] ?? null : rows)
    }
    if (tb === 'profiles') { const id = (u.searchParams.get('id') ?? '').replace('eq.', ''); const x = [A, B, C].includes(id) ? prof(id) : prof(uid); return json(one ? x : [x]) }
    if (r.method() !== 'GET') return route.fulfill({ status: 201, headers: h, body: '' })
    return json(one ? null : [])
  })
  const page = await ctx.newPage()
  const errs = []; page.on('pageerror', e => errs.push(e.message)); if (process.env.DEBUG) page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[${NAMES[uid]}] ${m.text().slice(0, 300)}`) })
  await page.goto(`${BASE}/app/messages/${CONV}`)
  return { page, ctx, errs }
}
const playing = page => page.evaluate(() => [...document.querySelectorAll('.gcall-tile video')].filter(v => v.getAttribute('aria-hidden') !== 'true' && v.videoWidth > 0).length)
const tiles = page => page.locator('.gcall-tile').count()

const a = await open(A, { width: 1280, height: 800 })
await a.page.getByRole('button', { name: 'Group video call in Gig crew' }).waitFor({ timeout: 15000 })
check('a group chat offers voice and video calls', await a.page.getByRole('button', { name: 'Group voice call in Gig crew' }).isVisible())
await a.page.getByRole('button', { name: 'Group video call in Gig crew' }).click()
check('starting asks the database for a group call (not the one-to-one call)', await until(async () => srv.rpcs.some(x => x.uid === A && x.fn === 'start_group_call' && x.b?.p_kind === 'video')) && !srv.rpcs.some(x => x.fn === 'start_call'))
check('Alice sees the group call screen, alone and waiting', await until(async () => await a.page.getByRole('dialog', { name: 'Group call in Gig crew' }).isVisible() && /Waiting for others/.test(await a.page.locator('.gcall').innerText())))
check('her own camera is live in her tile', await until(async () => await playing(a.page) === 1), String(await playing(a.page)))

const b = await open(B, { width: 390, height: 844 })
const c = await open(C, { width: 390, height: 844 })
for (const [x, n] of [[b, 'Bongani'], [c, 'Carol']]) {
  check(`${n} sees "a group video call is on" in the chat`, await until(async () => /A group video call is on/.test(await x.page.locator('.dm-livecall').innerText())))
  await x.page.locator('.dm-livecall').getByRole('button', { name: 'Join' }).click()
  check(`${n} joins through call_join`, await until(async () => srv.rpcs.some(r => r.uid === (n === 'Carol' ? C : B) && r.fn === 'call_join')))
}
check('everyone sees three people, each with live video', await until(async () => (await Promise.all([a, b, c].map(x => playing(x.page)))).every(n => n === 3), 30000),
  JSON.stringify(await Promise.all([a, b, c].map(x => playing(x.page)))))
if (process.env.DEBUG) for (const x of [a, b, c]) console.log(JSON.stringify(await x.page.evaluate(() => [...document.querySelectorAll('.gcall-tile')].map(t => { const v = t.querySelector('video'); return { n: t.getAttribute('aria-label'), hidden: v.hidden, w: v.videoWidth, src: Boolean(v.srcObject), paused: v.paused, tracks: v.srcObject ? v.srcObject.getTracks().map(k => k.readyState + ':' + k.muted) : [] } }))))
check('the status says 3 in call', /3 in call/.test(await a.page.locator('.gcall-head').innerText()))
if (process.env.SHOTS) { await a.page.screenshot({ path: `${process.env.SHOTS}/gcall-desktop.png` }); await b.page.screenshot({ path: `${process.env.SHOTS}/gcall-phone.png` }) }
check('no sideways scroll on a phone during the call', await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
// LiveKit pauses video scrolled out of view, so every tile must be on screen, on a phone and on a desktop.
for (const [x, n] of [[a, 'desktop'], [b, 'phone']]) check(`every tile is fully on screen (${n})`, await x.page.evaluate(() => [...document.querySelectorAll('.gcall-tile')].every(t => { const r = t.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.height > 60 })))

// Screen sharing: Bob shares; the others see his screen on a large stage, the faces move to a strip.
const share = b.page.getByRole('button', { name: 'Share your screen' })
check('a Share your screen button is offered where the browser can share', await share.isVisible())
await share.click()
const stageLive = x => x.page.evaluate(() => { const v = document.querySelector('.gcall-stage video'); return Boolean(v && v.videoWidth > 0) })
check('Alice and Carol see Bongani’s shared screen, live', await until(async () => (await stageLive(a)) && (await stageLive(c)), 25000))
check('the stage is labelled with whose screen it is', await a.page.getByLabel('Bongani’s shared screen').count() === 1)
check('Bongani’s button now stops sharing', await b.page.getByRole('button', { name: 'Stop sharing your screen' }).isVisible())
if (process.env.SHOTS) await a.page.screenshot({ path: `${process.env.SHOTS}/gcall-share-desktop.png` })
await b.page.getByRole('button', { name: 'Stop sharing your screen' }).click()
check('stopping the share removes the stage for everyone', await until(async () => !(await a.page.locator('.gcall-stage').count()) && !(await c.page.locator('.gcall-stage').count())))

// Leaving: Bob leaves; the call goes on for Alice and Carol.
await b.page.getByRole('button', { name: 'Leave call' }).click()
check('leaving goes through call_leave', await until(async () => srv.rpcs.some(r => r.uid === B && r.fn === 'call_leave')))
check('the others stay in the call and see two people', await until(async () => (await tiles(a.page)) === 2 && (await tiles(c.page)) === 2))
check('Bongani is back in the chat with the Join banner', await until(async () => await b.page.locator('.dm-livecall').isVisible()))
for (const [x, n] of [[a, 'Alice'], [b, 'Bongani'], [c, 'Carol']]) check(`no page errors (${n})`, x.errs.length === 0, x.errs.join(' | '))

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nall group call checks passed')
process.exit(failures ? 1 : 0)
