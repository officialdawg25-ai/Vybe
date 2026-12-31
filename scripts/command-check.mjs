// Browser check for the administration (/admin). The answers come from the real database functions: every migration is applied to an
// in-memory Postgres, example records are made, and each request from the page runs there as the signed-in person.
// Build the mock app, serve it on 4174, then: CHROMIUM_PATH=... [SHOTS=dir] [DUMP=file to reuse the database] node scripts/command-check.mjs
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL ?? 'http://localhost:4174', SHOTS = process.env.SHOTS, DUMP = process.env.DUMP
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }

/* ---- the database ---- */
let db
const mig = new URL('../supabase/migrations/', import.meta.url)
if (DUMP && existsSync(DUMP)) db = await PGlite.create({ loadDataDir: new Blob([readFileSync(DUMP)]) })
else {
  db = new PGlite()
  await db.exec(readFileSync(new URL('../tests/db/rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)[1])
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  // the parts of Supabase Auth the administration reads
  await db.exec(`alter table auth.users add created_at timestamptz default now(), add phone text, add email_confirmed_at timestamptz default now(), add last_sign_in_at timestamptz default now(), add raw_app_meta_data jsonb default '{"providers":["email"]}';
    create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid, created_at timestamptz default now(), updated_at timestamptz default now(), refreshed_at timestamp default now(), not_after timestamptz, user_agent text, ip inet, aal text);
    create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid, status text, factor_type text);`)
  for (const f of readdirSync(mig).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, mig), 'utf8'))
  if (DUMP) writeFileSync(DUMP, Buffer.from(await (await db.dumpDataDir('none')).arrayBuffer()))
}
process.on('uncaughtException', e => { console.log('stopped:', e.message, e.query ?? '', String(e.stack).split('\n').filter(l => l.includes('command-check')).join('')); process.exit(1) })
let lock = Promise.resolve()
const root = (sql, v) => { const j = lock.then(() => rootNow(sql, v)); lock = j.catch(() => {}); return j }
const rootNow = async (sql, v) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, v)).rows }
const ID = {}
for (const n of ['boss', 'second', 'money', 'helper', 'auditor', 'ann', 'bob', 'cleo'])
  ID[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"${n}"}') returning id`))[0].id
await root(`insert into public.staff (user_id, role) values ('${ID.boss}', 'admin'), ('${ID.second}', 'admin')`)
for (const [n, r] of [['money', 'finance'], ['helper', 'support'], ['auditor', 'auditor']]) await root(`insert into public.admin_role_grants (user_id, role_key, reason, granted_by) values ('${ID[n]}', '${r}', 'Test', '${ID.boss}')`)
await root(`update public.profiles set country = 'ZA', display_name = initcap(username), onboarded_at = now()`)
// thirty days of visits, and the daily measurements made from them
await root(`insert into public.member_activity_days (user_id, day, first_at, last_at, platform, os) select u.id, d::date, d, d, case when random() < .6 then 'android' else 'web' end, 'android' from (select id, row_number() over () n from public.profiles) u, generate_series(now() - interval '29 days', now(), interval '1 day') d where (extract(day from d)::int + u.n) % 3 <> 0 on conflict do nothing`)
await root(`update public.profiles set created_at = now() - interval '29 days' * random()`)
await root(`insert into public.posts (author, body, visibility) select '${ID.ann}', 'Doors open at six', 'public' from generate_series(1, 6)`)
await root(`insert into public.app_problem_reports (author, kind, body) values ('${ID.ann}', 'problem', 'My ticket will not open at the gate')`)
const ev = (await root(`insert into public.events (host, title, starts_at, ends_at, city, venue, visibility) values ('${ID.bob}', 'Rooftop Sessions', now() + interval '3 days', now() + interval '3 days 5 hours', 'Cape Town', 'The Deck', 'public') returning id`))[0].id
for (const s of [`select public.live_participant_event('call-1', 'participant_joined', 'S1', '${ID.ann}', now() - interval '95 minutes')`, `select public.live_participant_event('call-1', 'participant_left', 'S1', '${ID.ann}', now() - interval '20 minutes')`, 'select public.usage_collect()', `select public.metrics_compute(d::date) from generate_series(now() - interval '29 days', now(), interval '1 day') d`, 'select public.ops_tick()']) await root(s).catch(e => console.log('  seed:', s.slice(0, 60), e.message))

const sigs = new Map()
for (const r of (await db.query(`select p.proname n, p.proargnames a, (select array_agg(format_type(t, null) order by o) from unnest(p.proargtypes) with ordinality x(t, o)) t, p.proretset s, format_type(p.prorettype, null) r from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`)).rows) sigs.set(r.n, [...(sigs.get(r.n) ?? []), r])
const called = []
/** What PostgREST does: the named arguments, as this person. */
function call(uid, name, args, refused = []) {
  const job = lock.then(async () => {
    const f = (sigs.get(name) ?? []).find(x => Object.keys(args).every(k => x.a?.includes(k)))
    if (!f) return { status: 404, body: { code: 'PGRST202', message: `Could not find the function public.${name}` } }
    const ks = Object.keys(args), v = ks.map(k => { const t = f.t[f.a.indexOf(k)]; return args[k] == null ? null : /json/.test(t) ? JSON.stringify(args[k]) : args[k] })
    const sql = `public.${name}(${ks.map((k, i) => `${k} => $${i + 1}::${f.t[f.a.indexOf(k)]}`).join(', ')})`
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid}', false); set role authenticated`)
    try { const r = await db.query(f.s ? `select coalesce(json_agg(x), '[]') j from ${sql} x` : `select to_json(${sql}) j`, v); return { status: 200, body: r.rows[0].j ?? null } }
    catch (e) { refused.push([name, e.message]); return { status: 400, body: { code: e.code, message: e.message } } } finally { await db.exec('reset role') }
  })
  lock = job.catch(() => {}); called.push([name, args]); return job
}

/* ---- the browser ---- */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), exp = Math.floor(Date.now() / 1000) + 3600
async function open(who, url, { width = 1440, height = 900, theme = 'light', old = false, down = [] } = {}) {
  const uid = ID[who], user = { id: uid, aud: 'authenticated', email: `${who}@example.com`, app_metadata: {}, user_metadata: {}, factors: [] }
  const session = { access_token: `${b64({ alg: 'none' })}.${b64({ sub: uid, aud: 'authenticated', aal: 'aal1', exp })}.sig`, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, serviceWorkers: 'block', acceptDownloads: true })
  await ctx.addInitScript(s => { try { sessionStorage.setItem('vybe:splash:v1', '1'); localStorage.setItem('sb-mock-auth-token', s) } catch {} }, JSON.stringify(session))
  const page = await ctx.newPage(), errors = [], refused = []
  let busy = 0, quiet = Date.now()
  page.settle = async () => { await page.locator('.cc-page, .cc-gate, .cc-legacy, .portal-main').first().waitFor({ timeout: 10000 }).catch(() => {}); await page.waitForTimeout(60); while (busy || Date.now() - quiet < 60 || await page.locator('.cc-main .spinner').count()) await page.waitForTimeout(20) }
  await ctx.route('https://mock.supabase.test/**', async route => {
    busy++; try {
    const r = route.request(), u = new URL(r.url()), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const json = (b, status = 200) => route.fulfill({ status, headers: h, contentType: 'application/json', body: JSON.stringify(b) })
    if (u.pathname.startsWith('/auth/v1/user')) return json(user)
    if (u.pathname.includes('/functions/v1/')) return json({ error: 'The provider did not answer' }, 502)
    if (u.pathname.includes('/rpc/')) {
      const name = u.pathname.split('/').pop()
      if (old && /^(admin_me|has_admin_access)$/.test(name)) return json({ code: 'PGRST202', message: `Could not find the function public.${name}` }, 404)
      if (down.includes(name)) return json({ code: '57014', message: 'canceling statement due to statement timeout' }, 500)
      const x = await call(uid, name, JSON.parse(r.postData() || '{}'), refused); return json(x.body, x.status)
    }
    const one = (r.headers().accept ?? '').includes('vnd.pgrst.object')
    if (u.pathname.endsWith('/profiles')) { const p = { id: uid, username: who, display_name: who, bio: '', avatar_path: null, interests: [], notif_prefs: {}, onboarded_at: new Date().toISOString() }; return json(one ? p : [p]) }
    return json(one ? null : [])
    } finally { busy--; quiet = Date.now() }
  })
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(BASE + url)
  await page.locator('.cc-page, .cc-gate, .portal-main, h1').first().waitFor()
  return { ctx, page, errors, refused }
}
const settle = p => p.settle()
const wide = p => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true }) }
const a11y = async p => { await p.evaluate(axe); return p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map(v => `${v.id}: ${v.nodes.slice(0, 2).map(n => n.target.join(' ')).join(', ')}`)) }

const PAGES = [['/admin', 'Executive overview'], ['/admin/people', 'Users and identity'], [`/admin/people/${ID.ann}`, 'Ann'], ['/admin/analytics', 'Platform intelligence'], ['/admin/money', 'Financial operations'], ['/admin/money?tab=spend', 'Financial operations'], ['/admin/money?tab=bills', 'Financial operations'], ['/admin/providers', 'Infrastructure and providers'], ['/admin/providers?tab=map', 'Infrastructure and providers'], ['/admin/providers/livekit', 'LiveKit'], ['/admin/providers/cloudflare_workers', (await root(`select name from public.providers where key = 'cloudflare_workers'`))[0].name],
  ['/admin/ai', 'AI and automation'], ['/admin/events', 'Events and ticketing'], [`/admin/events/${ev}`, 'Rooftop Sessions'], ['/admin/content', 'Content and community'], ['/admin/partners', 'Artists and organisations'], ['/admin/market', 'Marketplace and commerce'], ['/admin/comms', 'Communication'], ['/admin/support', 'Support and trust'], ['/admin/security', 'Security and access'], ['/admin/security?tab=keys', 'Security and access'], ['/admin/config', 'Configuration and features'], ['/admin/config?tab=features', 'Configuration and features'],
  ['/admin/engineering', 'Engineering and system health'], ['/admin/engineering?tab=rules', 'Engineering and system health'], ['/admin/engineering?tab=errors', 'Engineering and system health'], ['/admin?p=24h', 'Executive overview'], ['/admin/workforce', 'Workforce'], ['/admin/reports', 'Reports'], ['/admin/audit', 'Audit and compliance']]
const TABS = { '/admin/analytics': ['platform', 'use', 'retention'], '/admin/money': ['orders', 'refunds', 'payouts'], '/admin/providers': ['live'], '/admin/ai': ['use', 'runs', 'safe'], '/admin/events': ['scans', 'scanners', 'complaints'], '/admin/content': ['reports', 'appeals', 'decisions', 'communities', 'live'], '/admin/partners': ['artists', 'claims', 'bookings', 'opportunities'], '/admin/market': ['orders', 'bookings'], '/admin/comms': ['templates', 'delivery'], '/admin/support': ['complaints'], '/admin/security': ['roles', 'approvals', 'mine'], '/admin/config': ['beta'], '/admin/engineering': ['alerts', 'incidents', 'jobs', 'database', 'releases'], [`/admin/people/${ID.ann}`]: ['timeline', 'safety', 'orders', 'private'] }

const jobs = [], bad = [], broad = [], acc = [], thrown = []
const ALL = [...PAGES, ...Object.entries(TABS).flatMap(([u, ts]) => ts.map(x => [`${u}?tab=${x}`, null]))]
const share = (list, n) => Array.from({ length: n }, (_, i) => list.filter((_, j) => j % n === i))
const crawl = (list, how, tag) => async () => { // open each screen: real answers, no overflow, no accessibility problems
  const t = await open('boss', '/admin', how), p = t.page
  for (const [url, title] of list) {
    t.refused.length = 0; await p.goto(BASE + url); await p.locator('.cc-page').waitFor({ timeout: 8000 }).catch(() => {}); await settle(p)
    const err = await p.locator('.cc-main [role=alert], .cc-main .err').allTextContents(), h = await p.locator('h1').first().textContent()
    if ((title && h !== title) || err.length || t.refused.length || !await p.locator('.cc-page').count()) bad.push(`${tag} ${url} ${h} ${err.join(' ').slice(0, 120)} ${JSON.stringify(t.refused).slice(0, 300)}`)
    if (await wide(p)) broad.push(tag + url)
    if (title) { const v = await a11y(p); if (v.length) acc.push(`${tag} ${url} ${v.join(' | ')}`); await shot(p, tag + url.replace(/\W+/g, '-').slice(0, 40)) }
  }
  thrown.push(...t.errors); await t.ctx.close()
}
const phone = { width: 390, height: 844, theme: 'dark' }
await Promise.all([...share(ALL, 3).map(l => crawl(l, {}, 'w')()), ...share(PAGES, 2).map(l => crawl(l, phone, 'n')())])
check(`every screen and view loads from the real functions (${ALL.length} wide, ${PAGES.length} on a phone)`, !bad.length, bad.join('\n   ')); check('nothing wider than the window', !broad.length, broad.join(', ')); check('no accessibility problems, light on a computer and dark on a phone (WCAG A and AA)', !acc.length, acc.join('\n   ')); check('no script errors', !thrown.length, thrown.join('; '))
jobs.push(async () => {
  const t = await open('boss', '/admin'); await settle(t.page); const c = await t.page.locator('.cc-side li').count(); check('18 departments in the main navigation', c === 18, String(c)); await t.ctx.close()
  const n = await open('boss', '/admin', phone), q = n.page; await settle(q)
  await q.getByRole('button', { name: 'Open menu' }).click(); check('the menu opens on a phone', await q.getByRole('link', { name: 'Audit & compliance' }).isVisible()); await shot(q, 'n-menu')
  await q.keyboard.press('Escape'); await q.getByRole('link', { name: 'Audit & compliance' }).waitFor({ state: 'hidden' }); check('Escape closes it', true); await n.ctx.close()
})
jobs.push(async () => { // figures say where they come from, and match the database
  const t = await open('boss', '/admin'), p = t.page; await settle(p)
  const n = (await root('select count(*)::int n from public.profiles'))[0].n
  await p.locator('.cc-fig', { hasText: /^Registered/ }).first().click().catch(() => {}); const s = p.getByRole('dialog')
  check('the registered-user figure is the real count', (await s.locator('.cc-big').textContent()) === String(n), `${await s.locator('.cc-big').textContent()} of ${n}`)
  check('it shows meaning, source, method and time', (await s.locator('dt').allTextContents()).join() .includes('Means,Read from,How,Last measured')); await shot(p, 'figure'); await p.keyboard.press('Escape')
  await p.keyboard.press('Control+k'); await p.keyboard.type('rooft'); await p.getByRole('option', { name: /Rooftop/ }).waitFor(); await shot(p, 'finder'); await p.keyboard.press('Enter'); await p.getByRole('heading', { name: 'Rooftop Sessions' }).waitFor(); check('search finds an event and opens it', true)
  await t.ctx.close()
})
jobs.push(async () => { // acting on an account
  const t = await open('boss', `/admin/people/${ID.cleo}`), p = t.page; await settle(p)
  await p.getByRole('button', { name: 'Restrict' }).click(); await p.getByLabel('What', { exact: true }).selectOption('suspend'); await p.getByLabel('What happened').fill('Selling tickets that do not exist'); await p.getByRole('button', { name: 'Apply' }).click(); await p.getByText('This account is suspended.').waitFor()
  check('suspending works', (await root(`select public.restriction_now('${ID.cleo}') r`))[0].r === 'suspend')
  await p.getByRole('button', { name: 'Safety' }).click(); await p.getByRole('button', { name: 'Lift' }).click(); await p.getByLabel('Reason').fill('Checked with the organiser'); await p.getByRole('button', { name: 'Lift it' }).click(); await p.getByText('This account is suspended.').waitFor({ state: 'detached' })
  check('and lifting it', (await root(`select public.restriction_now('${ID.cleo}') r`))[0].r == null)
  check('both are in the audit record', (await root(`select count(*)::int n from public.audit_log where entity_id = '${ID.cleo}' and actor = '${ID.boss}'`))[0].n >= 2)
  await p.getByRole('button', { name: 'Recovery link' }).click(); await p.getByLabel('Reason').fill('Lost phone'); await p.getByRole('button', { name: 'Send link' }).click(); await p.locator('[role=alert]').waitFor(); check('a provider failure is shown, nothing pretends to have worked', /did not answer|try again|wrong/i.test(await p.locator('[role=alert]').textContent()), await p.locator('[role=alert]').textContent())
  await t.ctx.close()
})
jobs.push(async () => { // a setting: change, use, put back
  const t = await open('boss', '/admin/config'), p = t.page; await settle(p)
  const c = (await root(`select key, label from public.config_registry where key = 'limits.posts'`))[0]
  const row = p.locator('tr', { hasText: c.label }).first(), was = await row.locator('td b').textContent()
  await row.getByRole('button', { name: 'Change' }).click(); const box = p.getByRole('dialog').locator('input[type=number]'), next = String(Number(await box.inputValue()) + 1); await box.fill(next); await p.getByLabel('Reason').fill('Busy weekend'); await p.getByRole('dialog').locator('button.primary').click(); await p.getByRole('dialog').waitFor({ state: 'detached' }); await settle(p)
  check('a setting changes without a release', (await row.locator('td b').textContent()).includes(next), c.key)
  await row.getByRole('button', { name: 'History' }).click(); await p.locator('.sheet .cc-tl li').first().waitFor(); await shot(p, 'history'); const back = p.getByRole('dialog').getByRole('button', { name: 'Put back' })
  if (await back.count()) { await back.first().click(); await p.getByRole('dialog').locator('textarea').fill('Weekend is over'); await p.getByRole('dialog').locator('button.primary').click(); await p.getByRole('dialog').waitFor({ state: 'detached' }); await settle(p); check('and is put back from its history', (await row.locator('td b').textContent()) === was) } else check('and is put back from its history', false, 'no earlier version offered')
  await t.ctx.close()
})
jobs.push(async () => { // two people for access
  const t = await open('boss', '/admin/security'), p = t.page; await settle(p)
  await p.getByRole('button', { name: 'Give access' }).click(); await p.getByLabel('Username').fill('ann'); await p.getByLabel('Role').selectOption('analyst'); await p.getByLabel('Reason').fill('Weekly numbers'); await p.getByRole('dialog').getByRole('button', { name: 'Ask for approval' }).click(); await p.getByRole('dialog').waitFor({ state: 'detached' })
  check('giving access waits for a second person', (await root(`select count(*)::int n from public.admin_role_grants where user_id = '${ID.ann}'`))[0].n === 0)
  await p.getByRole('button', { name: 'Approvals' }).click(); await settle(p); check('the person who asked can’t approve', !await p.getByRole('button', { name: 'Approve' }).count() && await p.getByRole('button', { name: 'Withdraw' }).isVisible()); await t.ctx.close()
  const u = await open('second', '/admin/security?tab=approvals'), q = u.page; await settle(q); await q.getByRole('button', { name: 'Approve' }).click(); await shot(q, 'approve'); await q.getByRole('button', { name: 'Approve and do it' }).click(); await q.getByRole('dialog').waitFor({ state: 'detached' })
  check('another administrator can', (await root(`select count(*)::int n from public.admin_role_grants where user_id = '${ID.ann}' and role_key = 'analyst'`))[0].n === 1); await u.ctx.close()
})
jobs.push(async () => { // support, from the member's report to the answer
  const t = await open('helper', '/admin'), p = t.page; await settle(p)
  const nav = await p.locator('.cc-side a').allTextContents(); check('a support agent sees only their departments', nav.includes('Support & trust') && !nav.includes('Financial operations') && !nav.includes('Configuration & features'), nav.join(', '))
  await p.goto(`${BASE}/admin/config`); await settle(p); check('and is turned away from the others', !p.url().endsWith('/config'))
  await p.goto(`${BASE}/admin/support`); await settle(p); await p.getByRole('link', { name: /CS-/ }).first().click(); await p.getByLabel('Reply').fill('Please update the app, then open the ticket again.'); await shot(p, 'case'); await p.getByRole('button', { name: 'Send reply' }).click(); await p.locator('.cc-thread li.us').waitFor()
  check('a reply reaches the member', (await root(`select count(*)::int n from public.notifications where user_id = '${ID.ann}' and type = 'support_reply'`))[0].n === 1); await t.ctx.close()
  const m = await open('ann', '/download?requests=1'), q = m.page; await q.getByRole('button', { name: /My ticket will not open/ }).click(); await q.getByText('open the ticket again').waitFor(); check('and they can read it in the app', true); await shot(q, 'member-request'); await m.ctx.close()
})
jobs.push(async () => { // money: a bill, a budget; reports
  const t = await open('money', '/admin/money?tab=bills'), p = t.page; await settle(p)
  await p.getByRole('button', { name: 'Enter a bill' }).click(); await p.getByLabel('Provider').selectOption('supabase'); await p.getByLabel('Amount billed').fill('25'); await p.getByLabel('Invoice number').fill('INV-77'); await p.getByRole('button', { name: 'Save bill' }).click(); await p.getByText('Bill INV-77').waitFor()
  await p.getByRole('button', { name: 'Spend and budgets' }).click(); await settle(p); check('a bill shows as billed, apart from estimates', /25[.,]00/.test(await p.locator('tr', { hasText: 'Supabase' }).first().textContent())); await shot(p, 'spend')
  await p.goto(`${BASE}/admin/reports`); await settle(p); const ex = p.getByRole('button', { name: 'Export CSV' })
  if (await ex.count()) { const [d] = await Promise.all([p.waitForEvent('download'), ex.click()]); check('a report exports as CSV', d.suggestedFilename().endsWith('.csv')) } else check('a report exports as CSV', false, 'finance has no export')
  await t.ctx.close()
})
jobs.push(async () => { // only-readers, strangers, faults, and the database before the update
  const a = await open('auditor', '/admin/config'); await settle(a.page); check('an auditor can look but not change', !await a.page.getByRole('button', { name: 'Change' }).count()); check('and the database refuses them too', (await call(ID.auditor, 'admin_do', { p_action: 'config.set', p_payload: { key: 'limits.posts', value: 1 }, p_reason: 'x' })).status !== 200); await a.ctx.close()
  const s = await open('bob', '/admin'); await settle(s.page); check('a member sees nothing', await s.page.getByText('The admin portal is for VYBE staff.').isVisible()); await s.ctx.close()
  const f = await open('boss', '/admin', { down: ['admin_health', 'admin_spend'] }); await settle(f.page); check('one failing part leaves the rest working', await f.page.locator('.cc-fig').count() > 10 && await f.page.getByRole('button', { name: /try again|retry/i }).count() > 0); await shot(f.page, 'fault'); await f.ctx.close()
  const o = await open('boss', '/admin', { old: true }); await settle(o.page); check('before update 131 the earlier screens stay', await o.page.getByRole('heading', { name: /moderation/i }).first().isVisible() && await o.page.getByText('needs database updates 131 to 134').isVisible()); await shot(o.page, 'legacy'); await o.ctx.close()
})
jobs.push(async () => {
  await root(`select public.error_put('app', '/app/messages', 'TypeError: made up for this check', 'at a.js:1:2', 'b1')`); await root('select public.metrics_rolling()')
  const t = await open('boss', '/admin?p=24h'), p = t.page; await settle(p); check('the overview can show the last 24 hours', await p.getByRole('button', { name: '24 hours' }).getAttribute('aria-pressed') === 'true' && await p.locator('.cc-fig').count() > 10)
  check('and says what is still to be set up', await p.getByRole('heading', { name: 'Still to set up' }).isVisible()); await shot(p, 'overview-24h')
  await p.goto(`${BASE}/admin/engineering?tab=errors`); await p.getByText('made up for this check').click(); await p.getByRole('button', { name: 'Mark as fixed' }).click(); await p.getByRole('dialog').getByRole('button', { name: 'Save' }).click(); await p.getByText('No open errors.').waitFor()
  check('an error can be marked as fixed', (await root(`select status from public.app_errors where message like '%made up%'`))[0].status === 'resolved'); await t.ctx.close()
})
const done = await Promise.allSettled(jobs.map(j => j())); for (const d of done) if (d.status === 'rejected') check('a part of this check stopped', false, String(d.reason?.stack ?? d.reason).slice(0, 700))
await browser.close()
console.log(failures ? `\n${failures} failed` : '\nAll passed'); process.exit(failures ? 1 : 0)
