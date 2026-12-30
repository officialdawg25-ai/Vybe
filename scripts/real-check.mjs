// The administration against real servers (scripts/real-stack.sh): real sign-in, a real authenticator code, real sessions, real
// emails into a local mailbox, real scheduled jobs. Nothing leaves this machine.
//   DIR=<dir> [CHROMIUM_PATH=…] node --experimental-strip-types scripts/real-check.mjs
import { chromium } from 'playwright'
import { createHmac } from 'node:crypto'
import { createServer as http, request } from 'node:http'
import { createServer as tcp } from 'node:net'
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { registerHooks } from 'node:module'
registerHooks({ resolve: (s, c, n) => { try { return n(s, c) } catch (e) { if (s.startsWith('.')) return n(`${s}.ts`, c); throw e } } })
const { handleAdminOps } = await import('../supabase/functions/_shared/handlers/adminOps.ts')
const { handleEmailSend } = await import('../supabase/functions/_shared/handlers/email.ts')
const { guard } = await import('../supabase/functions/_shared/http.ts')

const DIR = process.env.DIR, SECRET = 'local-test-secret-local-test-secret-1234', kids = []
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url')
const jwt = role => { const t = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role, iss: 'local', exp: 4102444800 })}`; return `${t}.${createHmac('sha256', SECRET).update(t).digest('base64url')}` }
const ANON = jwt('anon'), SERVICE = jwt('service_role')
const sql = q => execFileSync('psql', ['-h', '127.0.0.1', '-p', '5499', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', q], { encoding: 'utf8' }).trim()
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? '✓' : '✗'} ${n}${ok ? '' : ` — ${d}`}`) }
const until = async (f, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms;) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 200)) } return null }
const post = async (path, body, token = ANON) => { const r = await fetch(`http://localhost:8000${path}`, { method: 'POST', headers: { apikey: ANON, authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) } }
const totp = (secret, at = Date.now()) => {
  let bits = ''; for (const c of secret.replace(/=+$/, '')) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')
  const n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(Math.floor(at / 30000))); const h = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map(x => parseInt(x, 2)))).update(n).digest(), o = h[19] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}

// A mailbox: takes what the Auth server sends.
const mail = []
const smtp = tcp(s => { let data = false, buf = '', m = ''; s.write('220 local\r\n'); s.on('error', () => {}); s.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2)
  if (data) { if (l === '.') { data = false; mail.push(m.replace(/=\r?\n/g, '').replace(/=3D/g, '=')); m = ''; s.write('250 ok\r\n') } else m += l + '\n' }
  else if (/^DATA/i.test(l)) { data = true; s.write('354 go\r\n') } else if (/^QUIT/i.test(l)) { s.end('221 bye\r\n') } else { if (/^RCPT/i.test(l)) m += l + '\n'; s.write('250 ok\r\n') } } }) }).listen(2525, '127.0.0.1')

const env = { ...process.env, GOTRUE_DB_DRIVER: 'postgres', DATABASE_URL: 'postgres://supabase_auth_admin@127.0.0.1:5499/postgres?sslmode=disable', GOTRUE_DB_MIGRATIONS_PATH: `${DIR}/auth/migrations`, GOTRUE_API_HOST: '127.0.0.1', PORT: '9999', API_EXTERNAL_URL: 'http://localhost:8000/auth/v1', GOTRUE_SITE_URL: 'http://localhost:4176', GOTRUE_URI_ALLOW_LIST: 'http://localhost:4176/**',
  GOTRUE_JWT_SECRET: SECRET, GOTRUE_JWT_EXP: '3600', GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role', GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'true', GOTRUE_MFA_TOTP_ENROLL_ENABLED: 'true', GOTRUE_MFA_TOTP_VERIFY_ENABLED: 'true',
  GOTRUE_SMTP_HOST: '127.0.0.1', GOTRUE_SMTP_PORT: '2525', GOTRUE_SMTP_ADMIN_EMAIL: 'test@vybe.test', GOTRUE_SMTP_MAX_FREQUENCY: '1s', GOTRUE_RATE_LIMIT_EMAIL_SENT: '1000', GOTRUE_LOG_LEVEL: 'error' }
kids.push(spawn(`${DIR}/auth/auth`, ['serve'], { env, stdio: 'ignore', cwd: DIR }))
kids.push(spawn(`${DIR}/rest/postgrest`, [], { env: { ...process.env, PGRST_DB_URI: 'postgres://authenticator@127.0.0.1:5499/postgres', PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: SECRET, PGRST_SERVER_PORT: '9998', PGRST_SERVER_HOST: '127.0.0.1', PGRST_DB_EXTRA_SEARCH_PATH: 'public,extensions' }, stdio: 'ignore' }))

// The addresses Supabase serves, in front of both, with VYBE's own functions.
const FN = { SUPABASE_URL: 'http://localhost:8000', SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE, APP_ORIGIN: 'http://localhost:4176' }
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }
const gate = http((q, r) => {
  if (q.method === 'OPTIONS') { r.writeHead(204, cors); return r.end() }
  const to = q.url.startsWith('/auth/v1/') ? [9999, q.url.slice(8)] : q.url.startsWith('/rest/v1/') ? [9998, q.url.slice(8)] : null
  if (to) { const { origin, ...h } = q.headers; const p = request({ host: '127.0.0.1', port: to[0], path: to[1], method: q.method, headers: { ...h, authorization: h.authorization ?? `Bearer ${h.apikey}` } }, x => { r.writeHead(x.statusCode, { ...x.headers, ...cors }); x.pipe(r) }); p.on('error', () => { r.writeHead(502, cors); r.end('{}') }); return q.pipe(p) }
  const b = []; q.on('data', d => b.push(d)); q.on('end', async () => {
    if (!q.url.startsWith('/functions/v1/admin-ops')) { r.writeHead(404, cors); return r.end('{}') }
    const deps = { env: FN, fetch }, a = await guard('admin-ops', deps, () => handleAdminOps(new Request('http://x', { method: q.method, headers: q.headers, body: Buffer.concat(b) }), deps)); r.writeHead(a.status, { ...Object.fromEntries(a.headers), ...cors }); r.end(await a.text()) })
}).listen(8000)
// The app itself, built for these addresses.
if (!process.env.NOBUILD) execFileSync('npx', ['vite', 'build', '--outDir', `${DIR}/app`, '--emptyOutDir'], { env: { ...process.env, VITE_SUPABASE_URL: 'http://localhost:8000', VITE_SUPABASE_PUBLISHABLE_KEY: ANON }, stdio: 'ignore' })
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' }
const site = http((q, r) => { const p = join(`${DIR}/app`, decodeURIComponent(new URL(q.url, 'http://x').pathname)), f = extname(p) && existsSync(p) ? p : `${DIR}/app/index.html`; r.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream' }); r.end(readFileSync(f)) }).listen(4176)

let browser
try {
  const ready = await until(async () => { const [a, b] = await Promise.all(['auth/v1/health', 'rest/v1/feature_switches?limit=1'].map(p => fetch(`http://localhost:8000/${p}`, { headers: { apikey: ANON } }).then(r => r.status < 500, () => false))); return a && b }, 20000)
  check('the real Auth and API servers answer', !!ready); if (!ready) throw new Error('not ready')
  const run = Date.now().toString(36), PW = 'Correct-horse-9', who = n => `${n}${run}@vybe.test`
  const join_ = async n => { const r = await post('/auth/v1/signup', { email: who(n), password: PW, data: { username: `${n}${run}`, display_name: n } }); if (!r.body?.user) throw new Error(`sign-up: ${JSON.stringify(r.body)}`); return { id: r.body.user.id, token: r.body.access_token, refresh: r.body.refresh_token } }
  const boss = await join_('boss'), ann = await join_('ann')
  check('signing up makes a profile', sql(`select count(*) from public.profiles where id in ('${boss.id}', '${ann.id}')`) === '2')
  sql(`update public.profiles set onboarded_at = now(); delete from public.staff; insert into public.staff (user_id, role) values ('${boss.id}', 'admin'); update public.app_settings set value = 'false' where key = 'security.require_mfa'`)
  check('a member’s real token is refused by the administration', (await post('/rest/v1/rpc/admin_config', {}, ann.token)).status === 403)
  check('a visitor without an account too', [401, 403, 404].includes((await post('/rest/v1/rpc/admin_config', {})).status))

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  const errs = []
  const enter = async (path = '/admin') => { const c = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); await p.goto('http://localhost:4176/signin'); await p.locator('#login').fill(who('boss')); await p.locator('#password').fill(PW); await p.locator('#password').press('Enter'); await p.waitForURL(u => !u.pathname.startsWith('/signin'), { timeout: 15000 }); await p.goto(`http://localhost:4176${path}`); return p }
  const tokenOf = p => p.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => /auth-token/.test(k))[1]).access_token)
  const p = await enter(); await p.getByRole('heading', { name: 'Executive overview' }).waitFor()
  check('signing in with a password opens the administration', true)
  check('it says what is still to be set up', await p.getByText('Every full administrator has an authenticator app').waitFor({ timeout: 8000 }).then(() => true, () => false))
  await p.goto('http://localhost:4176/admin/security?tab=mine'); await p.getByRole('button', { name: 'Set one up' }).click()
  const secret = (await p.locator('.cc-mfa code').textContent()).trim(); check('a real QR code and key are shown', secret.length >= 16 && await p.getByAltText('QR code for your authenticator app').isVisible())
  await p.locator('#mfa-code').fill('000000'); await p.getByRole('button', { name: 'Confirm' }).click(); check('a wrong code is refused', await p.getByRole('alert').filter({ hasText: /./ }).first().waitFor({ timeout: 8000 }).then(() => true, () => false))
  await p.locator('#mfa-code').fill(totp(secret)); await p.getByRole('button', { name: 'Confirm' }).click(); await p.getByText('An authenticator app protects your account.').waitFor()
  check('the right code sets it up', sql(`select count(*) from auth.mfa_factors where user_id = '${boss.id}' and status = 'verified'`) === '1')
  const strong = await tokenOf(p), on = await post('/rest/v1/rpc/admin_do', { p_action: 'config.set', p_payload: { key: 'security.require_mfa', value: true }, p_reason: 'Everyone has one' }, strong)
  check('the second step can be made compulsory', on.body?.done === true && sql(`select value from public.app_settings where key = 'security.require_mfa'`) === 'true', JSON.stringify(on.body))
  const p2 = await enter(); await p2.getByRole('heading', { name: 'Confirm it’s you' }).waitFor(); check('a new sign-in is stopped until the code is given', true)
  const weak = await tokenOf(p2), w = await post('/rest/v1/rpc/admin_config', {}, weak); check('and the database refuses that session, whatever the screen does', w.status >= 400, `${w.status}`)
  // A code can't be used twice, so wait for the next one.
  await new Promise(r => setTimeout(r, 30000 - Date.now() % 30000 + 500)); await p2.locator('#mfa-code').fill(totp(secret)); await p2.getByRole('button', { name: 'Confirm' }).click(); await p2.getByRole('heading', { name: 'Executive overview' }).waitFor(); check('the code lets them in', true)

  const rec = await post('/functions/v1/admin-ops', { task: 'recover', user_id: ann.id, reason: 'Lost their phone' }, strong), letter = await until(() => mail.find(m => m.includes(who('ann'))))
  check('account recovery sends a real email to the owner of the account', rec.status === 200 && !!letter && /verify\?token=/.test(letter), JSON.stringify(rec.body))
  check('and never shows the administrator the address', !JSON.stringify(rec.body).includes('@'))
  check('a member can’t start a recovery', (await post('/functions/v1/admin-ops', { task: 'recover', user_id: boss.id, reason: 'x' }, ann.token)).status === 403)
  const alive = await post('/auth/v1/token?grant_type=refresh_token', { refresh_token: ann.refresh }); check('a member’s session can be renewed', alive.status === 200)
  await post('/rest/v1/rpc/admin_user_end_sessions', { p_id: ann.id, p_reason: 'Stolen phone' }, strong); const dead = await post('/auth/v1/token?grant_type=refresh_token', { refresh_token: alive.body.refresh_token }); check('until an administrator ends their sessions', dead.status === 400, `${dead.status}`)

  sql(`update public.profiles set notif_prefs = notif_prefs - 'news_email'`)   // people from an earlier run
  sql(`update public.profiles set notif_prefs = coalesce(notif_prefs, '{}') || '{"news_email": true}' where id = '${ann.id}'`)
  const c = await post('/rest/v1/rpc/admin_campaign_save', { p_id: null, p: { name: 'Launch', kind: 'news', title: 'Hello {{name}}', body: 'New things', channels: ['in_app', 'email'], audience: { kind: 'all' } } }, strong)
  const s = await post('/rest/v1/rpc/admin_campaign_send', { p_id: c.body, p_send_at: null, p_reason: 'Launch' }, strong); check('an announcement can be sent', s.body?.done === true, JSON.stringify([c.body, s.body]))
  sql('select public.campaigns_tick()'); const key = sql(`select key from vybe_private.workers where name = 'email'`), out = [], deps = { env: { ...FN, SMTP_HOST: 'x', SMTP_PORT: '465', SMTP_USERNAME: 'x', SMTP_PASSWORD: 'x', SMTP_FROM_EMAIL: 'x@x.x' }, fetch, send: async m => { out.push(m) } }
  await handleEmailSend(new Request('http://x', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' }), deps); const news = out.filter(m => /Hello/.test(m.subject))
  check('by email only to the person who asked for news by email, with how to stop', news.length === 1 && news[0].to === who('ann') && /Turn it off/.test(news[0].text), JSON.stringify(out.map(m => m.to)))
  sql(`select cron.schedule('vybe-check', '* * * * *', 'select public.metrics_tick()')`)
  const jobs = await until(() => { const r = sql(`select string_agg(distinct status, ',') from cron.job_run_details d join cron.job j using (jobid) where j.jobname in ('vybe-campaigns', 'vybe-domain-events')`); return /succeeded|failed/.test(r) && r }, 65000); check('the real scheduler runs VYBE’s jobs', jobs === 'succeeded', jobs ?? 'nothing ran in a minute')
  sql(`select cron.unschedule('vybe-check')`)
  await p2.evaluate(() => { setTimeout(() => { throw new Error('Deliberate test error for ann@example.com') }, 0) }); check('an error on a screen reaches the error list, without the address', await until(() => sql(`select message from public.app_errors where message like '%Deliberate%'`) === 'Deliberate test error for <email>'))
  await p2.goto('http://localhost:4176/admin/engineering?tab=errors'); check('and an administrator sees it', await p2.getByText('Deliberate test error for').first().waitFor({ timeout: 8000 }).then(() => true, () => false))
  check('no script errors', errs.filter(e => !/Deliberate/.test(e)).length === 0, errs.join('; '))
} catch (e) { check('finished', false, String(e.message ?? e).slice(0, 700)) } finally { await browser?.close(); kids.forEach(k => k.kill()); gate.close(); site.close(); smtp.close() }
console.log(failed ? `\n${failed} failed` : '\nAll passed'); process.exit(failed ? 1 : 0)
