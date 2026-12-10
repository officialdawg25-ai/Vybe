// One-to-one call with screen sharing end to end against a REAL LiveKit server (start one first:
//   livekit-server --dev --bind 127.0.0.1 --node-ip 127.0.0.1          dev keys devkey / secret, ws://127.0.0.1:7880).
// The app runs from a local build with the Supabase API mocked (one shared in-memory call, so all three browsers see the
// same database). The token function is replaced by tokens signed here for the dev server with the same grants the Edge
// Function gives a one-to-one caller and callee. Alice calls Bongani, he answers from the incoming-call banner, she shares
// her screen and he sees it full size with her camera as the small picture. Everything asserted is what each browser shows.
import { chromium } from 'playwright'
import { createHmac } from 'node:crypto'

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const LK_URL = process.env.LK_URL ?? 'ws://127.0.0.1:7880'
const KEY = 'devkey', SECRET = 'secret'
const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'bbbbbbbb-0000-4000-8000-000000000002', C = 'cccccccc-0000-4000-8000-000000000003'
const NAMES = { [A]: 'Alice', [B]: 'Bongani', [C]: 'Carol' }
const CONV = '99999999-0000-4000-8000-000000000001'
const now = new Date().toISOString()
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url')
const jwt = claims => { const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64(claims); return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}` }
const t = () => Math.floor(Date.now() / 1000)
const prof = id => ({ id, username: NAMES[id].toLowerCase(), display_name: NAMES[id], avatar_path: null, verified_until: null, onboarded_at: now, interests: [] })
const session = uid => { const tk = `${b64({ alg: 'none' })}.${b64({ sub: uid, aud: 'authenticated', exp: t() + 3600 })}.sig`; return { access_token: tk, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: t() + 3600, user: { id: uid, aud: 'authenticated', email: `${uid.slice(0, 4)}@example.com`, app_metadata: {}, user_metadata: {} } } }

const srv = { call: null, rpcs: [] }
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
    const p = u.pathname, other = uid === A ? B : A
    if (p === '/functions/v1/livekit-token') {
      if (!srv.call) return json({ error: 'Call not found' }, 403)
      if (uid === B && srv.call.status !== 'active') return json({ error: 'Answer the call first' }, 403)
      return json({ token: jwt({ iss: KEY, sub: uid, name: NAMES[uid], nbf: t() - 10, exp: t() + 3600, metadata: JSON.stringify({ role: uid === A ? 'caller' : 'callee' }), video: { room: srv.call.room, roomJoin: true, canSubscribe: true, canPublish: true, canPublishData: true } }), url: LK_URL, room: srv.call.room, kind: srv.call.kind, name: NAMES[uid] })
    }
    if (p.startsWith('/rest/v1/rpc/')) {
      const fn = p.slice('/rest/v1/rpc/'.length), b = body(); srv.rpcs.push({ uid, fn, b })
      if (fn === 'my_profile') return json(prof(uid))
      if (fn === 'start_call') { srv.call = { id: 'eeeeeeee-0000-4000-8000-000000000001', conversation_id: CONV, caller: A, callee: B, kind: b.p_kind, status: 'ringing', room: `call-1to1${Date.now()}`, created_at: new Date().toISOString(), encrypted: false }; return json({ id: srv.call.id, room: srv.call.room, kind: srv.call.kind, encrypted: false }) }
      if (fn === 'respond_call') { if (b.p_accept) srv.call.status = 'active'; return json(null) }
      if (fn === 'end_call') { if (srv.call) srv.call.status = 'ended'; return json(null) }
      return json(null)
    }
    const tb = p.replace('/rest/v1/', '')
    if (tb === 'conversations') return json(one ? { id: CONV, is_group: false, title: null, key_epoch: 0 } : [{ id: CONV, is_group: false, title: null }])
    if (tb === 'conversation_members') return json(u.searchParams.get('user_id')?.startsWith('eq.') ? [{ conversation_id: CONV, last_read_at: now, conversations: { id: CONV, is_group: false, title: null } }] : [{ conversation_id: CONV, user_id: other, profiles: prof(other) }])
    if (tb === 'calls') { const rows = srv.call && srv.call.status === 'ringing' && u.searchParams.get('callee') === `eq.${uid}` ? [srv.call] : []; return json(one ? rows[0] ?? null : rows) }
    if (tb === 'profiles') { const id = (u.searchParams.get('id') ?? '').replace('eq.', ''); const x = [A, B].includes(id) ? prof(id) : prof(uid); return json(one ? x : [x]) }
    if (r.method() !== 'GET') return route.fulfill({ status: 201, headers: h, body: '' })
    return json(one ? null : [])
  })
  const page = await ctx.newPage()
  const errs = []; page.on('pageerror', e => errs.push(e.message)); if (process.env.DEBUG) page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[${NAMES[uid]}] ${m.text().slice(0, 300)}`) })
  await page.goto(`${BASE}/app/messages/${CONV}`)
  return { page, ctx, errs }
}

const a = await open(A, { width: 1280, height: 800 })
await a.page.getByRole('button', { name: 'Video call Bongani' }).click({ timeout: 15000 })
check('calling asks the database for a one-to-one call (not a group call)', await until(async () => srv.rpcs.some(x => x.fn === 'start_call')) && !srv.rpcs.some(x => x.fn === 'start_group_call'))
const b = await open(B, { width: 390, height: 844 })
check('Bongani sees the incoming call and answers it', await until(async () => await b.page.getByRole('button', { name: 'Answer call' }).isVisible()))
await b.page.getByRole('button', { name: 'Answer call' }).click()
const remoteVideos = x => x.page.evaluate(() => [...document.querySelectorAll('.call-remote video')].filter(v => v.videoWidth > 0).map(v => v.className))
check('both see each other’s camera', await until(async () => (await remoteVideos(a)).length === 1 && (await remoteVideos(b)).length === 1, 30000))
await a.page.getByRole('button', { name: 'Share your screen' }).click()
check('Bongani sees Alice’s screen full size, with her camera as the small picture', await until(async () => { const v = await remoteVideos(b); return v.length === 2 && v[0].includes('call-share') }, 25000), JSON.stringify(await remoteVideos(b)))
check('Alice is told she is sharing', await a.page.getByText('You are sharing your screen').isVisible())
if (process.env.SHOTS) await b.page.screenshot({ path: `${process.env.SHOTS}/call-share-phone.png` })
await a.page.getByRole('button', { name: 'Stop sharing your screen' }).click()
if (process.env.DEBUG) { await new Promise(r => setTimeout(r, 4000)); console.log(JSON.stringify(await b.page.evaluate(() => [...document.querySelectorAll('.call-remote > *')].map(e => ({ tag: e.tagName, cls: e.className, w: e.videoWidth, src: Boolean(e.srcObject), tr: e.srcObject ? e.srcObject.getTracks().map(k => k.kind + ':' + k.readyState) : [] }))))) }
check('stopping removes the shared screen', await until(async () => (await remoteVideos(b)).length === 1 && !(await b.page.locator('.call-share').count())))
check('the call is still on after the share', await b.page.getByRole('dialog', { name: /Call with Alice/ }).isVisible())
await a.page.getByRole('button', { name: 'End call' }).click()
check('ending tells the database', await until(async () => srv.rpcs.some(x => x.fn === 'end_call')))
for (const [x, n] of [[a, 'Alice'], [b, 'Bongani']]) check(`no page errors (${n})`, x.errs.length === 0, x.errs.join(' | '))
await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nall one-to-one call checks passed')
process.exit(failures ? 1 : 0)
