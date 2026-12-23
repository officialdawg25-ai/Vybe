// Browser checks for unsent-message drafts and the admin Sounds screen (migration 111), against a MOCKED backend.
// Build with VITE_SUPABASE_URL=https://mock.supabase.test, then preview on :4174.
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL ?? 'http://localhost:4174'
const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const now = new Date().toISOString()
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = `${b64({ alg: 'none' })}.${b64({ sub: ME, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`
const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: ME, aud: 'authenticated', email: 'a@example.com', app_metadata: {}, user_metadata: {} } }
const me = { id: ME, username: 'alice', display_name: 'Alice', bio: '', avatar_path: null, interests: [], onboarded_at: now, dm_policy: 'everyone', follow_policy: 'everyone', show_followers: 'public' }
const other = { id: OTHER, username: 'bob', display_name: 'Bob', avatar_path: null }
const conversation = { id: 'cv1', is_group: false, title: null, key_epoch: 0 }
const members = [{ conversation_id: 'cv1', user_id: ME, last_read_at: now, conversations: conversation, profiles: me }, { conversation_id: 'cv1', user_id: OTHER, last_read_at: now, conversations: conversation, profiles: other }]
const message = { id: 'm1', conversation_id: 'cv1', sender: OTHER, body: 'hello there', created_at: now, deleted_at: null, client_id: null, media_path: null, audio_path: null }

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
const writes = []
await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
await ctx.route('https://mock.supabase.test/**', route => {
  const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }
  if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
  const json = (b, status = 200) => route.fulfill({ status, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
  const obj = (r.headers().accept ?? '').includes('vnd.pgrst.object')
  const p = u.pathname
  if (p.startsWith('/rest/v1/rpc/')) {
    const fn = p.split('/').pop()
    if (fn === 'my_profile') return json(me)
    if (fn === 'is_admin' || fn === 'is_staff') return json(true)
    return json(null)
  }
  const t = p.replace('/rest/v1/', '')
  if (r.method() !== 'GET' && r.method() !== 'HEAD' && p.startsWith('/rest/v1/')) { writes.push({ m: r.method(), t, body: r.postDataJSON?.() ?? null }); return json(null, 201) }
  if (t === 'conversation_members') return json(members)
  if (t === 'conversations') return json(obj ? conversation : [conversation])
  if (t === 'messages') return json(obj ? message : [message])
  if (t === 'profiles') return json(obj ? me : [me, other])
  return json(obj ? null : [])
})
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push(String(e)))

await page.goto(BASE + '/app/messages/cv1')
const box = page.getByLabel('Message', { exact: true })
await box.waitFor({ timeout: 15000 }); await page.waitForTimeout(800)
await box.fill('Running ten minutes late'); await page.waitForTimeout(1800)
const saved = writes.find(w => w.t === 'message_drafts' && w.m === 'POST')
check('an unsent message is saved as a draft while typing', JSON.stringify(saved?.body ?? '').includes('Running ten minutes late'), JSON.stringify(saved))
await page.goto(BASE + '/app/messages')
check('the inbox shows the draft', await page.getByText(/Draft:/).first().waitFor({ timeout: 8000 }).then(() => true, () => false) && /Running ten minutes late/.test(await page.locator('main').innerText()))
await page.reload(); await page.goto(BASE + '/app/messages/cv1')
await box.waitFor({ timeout: 15000 }); await page.waitForTimeout(800)
check('coming back after a reload restores what was typed', await box.inputValue() === 'Running ten minutes late', await box.inputValue())

await page.goto(BASE + '/admin/sounds')
await page.getByRole('heading', { name: /Sounds/ }).first().waitFor({ timeout: 15000 }); await page.waitForTimeout(800)
check('the admin sees every platform sound', await page.getByRole('button', { name: /^Play / }).count() >= 4, String(await page.getByRole('button', { name: /^Play / }).count()))
check('no horizontal scroll on a phone (sounds)', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
check('no page errors', errors.length === 0, errors.join(' | '))

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
