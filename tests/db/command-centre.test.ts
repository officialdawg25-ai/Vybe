import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migrations 123 to 126 (the administration): who may do what, two-person approval, settings, switches, the audit record, figures, spend, alerts, support, announcements.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const PEOPLE = ['boss', 'second', 'money', 'infra', 'helper', 'mod', 'ops', 'auditor', 'analyst', 'ann', 'bob', 'cleo'] as const
const id = {} as Record<(typeof PEOPLE)[number], string>
type Row = Record<string, any>
let db: PGlite
async function as(uid: string | null, sql: string) {
  await db.exec(`set role ${uid ? 'authenticated' : 'service_role'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try { return (await db.query<Row>(sql)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql)).rows }
const one = async (uid: string | null, call: string) => (await as(uid, `select to_json(public.${call}) r`))[0].r
const lit = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
const act = (who: string, action: string, p: unknown, reason = 'Because') => one(who, `admin_do('${action}', ${lit(p)}, '${reason}')`)
const NO = /permission/
const D = `date '${new Date(Date.now() + 2 * 36e5).toISOString().slice(0, 10)}'`   // today in South Africa

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of PEOPLE) id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"${n}"}') returning id`))[0].id
  await root(`insert into public.staff (user_id, role) values ('${id.boss}', 'admin'), ('${id.second}', 'admin'), ('${id.mod}', 'moderator')`)
  for (const [n, r] of [['money', 'finance'], ['infra', 'infrastructure'], ['helper', 'support'], ['ops', 'operations'], ['auditor', 'auditor'], ['analyst', 'analyst']] as const)
    await root(`insert into public.admin_role_grants (user_id, role_key, reason, granted_by) values ('${id[n]}', '${r}', 'test', '${id.boss}')`)
}, 120000)

describe('the packaged updates', () => {
  it.each([131, 132, 133, 134])('update %i runs again and every check is true', async n => {
    const rows = (await db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows.length).toBeGreaterThan(1); expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('permissions are decided in the database', () => {
  it('a member has none, whatever they call', async () => {
    expect((await one(id.ann, 'admin_me()')).roles).toEqual([]); expect(await one(id.ann, 'has_admin_access()')).toBe(false); expect(await one(id.helper, 'has_admin_access()')).toBe(true)
    const calls = (await root(`select p.oid::regprocedure::text sig, p.proname n, (select string_agg('null::' || format_type(t, null), ', ') from unnest(p.proargtypes) t) a from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\\_%' and has_function_privilege('authenticated', p.oid, 'execute') order by 1`)) as { n: string; a: string }[]
    expect(calls.length).toBeGreaterThan(80)
    const open: string[] = []
    for (const c of calls) try { const r = (await as(id.ann, `select * from public.${c.n}(${c.a ?? ''}) x`)); if (r.length && !['false', '[]', '{}', 'null', '""'].includes(JSON.stringify(Object.values(r[0])[0]))) open.push(c.n) } catch { /* refused */ }
    expect(open).toEqual(['admin_me', 'admin_session_ok'])   // each only about the caller
  })
  it('nobody signed in can read the administration’s tables directly', async () => {
    for (const t of ['admin_role_grants', 'admin_approvals', 'config_versions', 'support_cases', 'support_messages', 'workforce_people', 'message_campaigns', 'credential_register', 'providers', 'provider_costs', 'member_activity_days', 'alerts'])
      await expect(as(id.boss, `select * from public.${t}`), t).rejects.toThrow(/permission denied/)
  })
  it.each([
    ['helper', 'admin_spend(1)', false], ['money', 'admin_spend(1)', true], ['money', 'admin_config()', false], ['infra', 'admin_config()', true], ['analyst', 'admin_users(null, \'all\', null, null)', false],
    ['auditor', 'admin_config()', true], ['auditor', 'admin_audit_search()', true], ['mod', 'admin_audit_search()', false], ['helper', 'admin_list(\'orders\')', false], ['money', 'admin_list(\'orders\')', true], ['helper', 'admin_workforce()', false], ['mod', 'admin_list(\'reports\')', true],
  ] as const)('%s calling %s: %s', async (who, call, ok) => { if (ok) expect(await one(id[who], call)).toBeTruthy(); else await expect(one(id[who], call)).rejects.toThrow(NO) })
  it('an auditor can read but change nothing', async () => {
    await expect(act(id.auditor, 'config.set', { key: 'limits.posts', value: 5 })).rejects.toThrow(NO)
    await expect(one(id.auditor, `admin_flag_set('posting', false, 100, '{}', 'x')`)).rejects.toThrow(NO)
    await expect(one(id.auditor, `admin_user_restrict('${id.ann}', 'suspend', null, 'spam', 'because of it')`)).rejects.toThrow(NO)
  })
  it('a role ends on its date', async () => {
    await root(`update public.admin_role_grants set expires_at = now() - interval '1 minute' where user_id = '${id.analyst}'`)
    expect((await one(id.analyst, 'admin_me()')).roles).toEqual([])
  })
})

describe('two people for access', () => {
  it('asking changes nothing until someone else agrees', async () => {
    const r = await act(id.boss, 'role.grant', { user_id: id.bob, role: 'analyst' }); expect(r.done).toBe(false)
    expect(await one(id.bob, 'has_admin_access()')).toBe(false)
    await expect(one(id.boss, `admin_approval_decide('${r.approval}', true, '')`)).rejects.toThrow()
    await expect(one(id.auditor, `admin_approval_decide('${r.approval}', true, '')`)).rejects.toThrow()
    await one(id.second, `admin_approval_decide('${r.approval}', true, 'ok')`)
    expect(await one(id.bob, 'has_admin_access()')).toBe(true)
    await expect(one(id.second, `admin_approval_decide('${r.approval}', true, 'again')`)).rejects.toThrow()
  })
})

describe('settings', () => {
  it('change without a release, are checked, kept, and put back', async () => {
    const get = async () => (await one(id.infra, 'admin_config()')).find((c: Row) => c.key === 'limits.posts').value
    const was = await get()
    expect((await act(id.infra, 'config.set', { key: 'limits.posts', value: 2 }, 'Test')).done).toBe(true); expect(await get()).toBe(2)
    await expect(act(id.infra, 'config.set', { key: 'limits.posts', value: 0 })).rejects.toThrow(); await expect(act(id.infra, 'config.set', { key: 'limits.posts', value: 'many' })).rejects.toThrow(); await expect(act(id.infra, 'config.set', { key: 'no.such', value: 1 })).rejects.toThrow()
    const post = () => as(id.cleo, `insert into public.posts (author, body, visibility) values ('${id.cleo}', 'hi', 'public')`)
    await post(); await post(); await expect(post()).rejects.toThrow(/rate limit/)   // the running app obeys it
    const h = await one(id.infra, `admin_config_history('limits.posts')`), first = h.at(-1)
    expect(h[0]).toMatchObject({ value: 2, prev: was, reason: 'Test', by: 'infra' })
    await act(id.infra, 'config.restore', { key: 'limits.posts', version_id: first.id }, 'Back'); expect(await get()).toBe(was); await post()
  })
})

describe('feature switches', () => {
  it('a share takes in the same people each time, and grows without dropping anyone', async () => {
    const off = async (pct: number) => { await one(id.boss, `admin_flag_set('posting', true, ${pct}, '{}', 'Trial')`); const s = new Set<string>(); for (const n of PEOPLE) if ((await one(id[n], 'my_features_off()')).includes('posting')) s.add(n); return s }
    expect((await off(0)).size).toBe(PEOPLE.length); expect((await off(100)).size).toBe(0)
    const a = await off(50), b = await off(50), c = await off(80); expect([...a]).toEqual([...b]); for (const n of c) expect(a.has(n)).toBe(true)
  })
  it('is enforced on the server, for the people it is off for', async () => {
    await one(id.boss, `admin_flag_set('posting', true, 0, '{beta}', 'Beta first')`); await one(id.boss, `admin_beta_set('bob', true)`)
    const post = (n: 'ann' | 'bob') => as(id[n], `insert into public.posts (author, body, visibility) values ('${id[n]}', 'x', 'public')`)
    await expect(post('ann')).rejects.toThrow(/switched off/); await post('bob')
    await one(id.boss, `admin_flag_set('posting', false, 100, '{}', 'Stop')`); await expect(post('bob')).rejects.toThrow(/switched off/)
    await one(id.boss, `admin_flag_set('posting', true, 100, '{}', 'Back')`); await post('ann')
  })
})

describe('the audit record', () => {
  it('holds who, what, before, after and why', async () => {
    const r = (await one(id.auditor, `admin_audit_search('flag.set')`))[0]
    expect(r).toMatchObject({ actor_name: 'boss', actor_role: 'super_admin', action: 'flag.set', reason: 'Back', prev: { enabled: false }, next: { enabled: true } })
  })
  it('can’t be changed or deleted, not even by the server', async () => {
    for (const w of [id.boss, null]) for (const s of [`update public.audit_log set reason = 'x'`, 'delete from public.audit_log', 'truncate public.audit_log']) await expect(as(w, s)).rejects.toThrow()
    await expect(root(`delete from public.audit_log`)).rejects.toThrow()
  })
})

describe('people', () => {
  it('contact details are masked until opened with a reason, which is recorded', async () => {
    expect((await one(id.helper, `admin_user('${id.ann}')`)).email_masked).not.toContain('ann@'); await expect(one(id.helper, `admin_user_private('${id.ann}', 'why')`)).rejects.toThrow(NO)
  })
  it('suspending and lifting work, and staff are protected', async () => {
    await one(id.ops, `admin_user_restrict('${id.cleo}', 'suspend', null, 'scam', 'Sold false tickets')`); expect((await root(`select public.restriction_now('${id.cleo}') r`))[0].r).toBe('suspend')
    const r = (await one(id.ops, `admin_user('${id.cleo}')`)).restrictions[0]; await one(id.ops, `admin_user_reinstate('${r.id}', 'Cleared')`); expect((await root(`select public.restriction_now('${id.cleo}') r`))[0].r).toBeNull()
    await expect(one(id.ops, `admin_user_restrict('${id.boss}', 'suspend', null, 'spam', 'take over')`)).rejects.toThrow(/staff/)
  })
})

describe('figures', () => {
  it('active people per day, week and month match the visits recorded', async () => {
    await root(`delete from public.member_activity_days`)
    await root(`insert into public.member_activity_days (user_id, day, first_at, last_at, platform, os) select u::uuid, public.sa_day() - d, now(), now(), 'web', 'linux' from (values ('${id.ann}', 0), ('${id.ann}', 3), ('${id.bob}', 6), ('${id.cleo}', 20), ('${id.helper}', 29), ('${id.money}', 30)) x(u, d)`)
    await root(`select public.metrics_compute(public.sa_day())`)
    const m = Object.fromEntries((await one(id.boss, `admin_metrics(${D}, ${D})`)).metrics.map((x: Row) => [x.key, x]))
    expect([m.dau.value, m.wau.value, m.mau.value]).toEqual([1, 2, 4]); expect(m.users_total.value).toBe(PEOPLE.length)
    for (const x of Object.values(m) as Row[]) { expect(x.source, x.key).toBeTruthy(); expect(x.definition, x.key).toBeTruthy(); expect(x.method, x.key).toBeTruthy(); expect(x.error, x.key).toBeNull() }
  })
  it('a day nobody measured is no data, not zero', async () => {
    const m = (await one(id.boss, `admin_metrics(date '2025-01-01', date '2025-01-05')`)).metrics; expect(m.filter((x: Row) => x.value === 0)).toEqual([])
  })
  it('money figures are only for people who may see money', async () => {
    expect((await one(id.ops, `admin_metrics(${D}, ${D})`)).metrics.some((x: Row) => x.area === 'finance')).toBe(false)
  })
})

describe('providers and spend', () => {
  it('minutes are counted per person, once, whatever order the messages come in', async () => {
    const ev = (r: string, k: string, s: string, t: string) => root(`select public.live_participant_event('${r}', '${k}', '${s}', 'p', now() - interval '${t}')`)
    await ev('call-1', 'participant_joined', 'S1', '50 minutes'); await ev('call-1', 'participant_joined', 'S1', '50 minutes'); await ev('call-1', 'participant_left', 'S1', '20 minutes'); await ev('call-1', 'participant_left', 'S1', '20 minutes')
    expect(Number((await one(id.infra, `admin_live_usage(${D} - 1, ${D})`)).minutes)).toBeCloseTo(30, 0)
  })
  it('a bill is billed, an estimate stays an estimate, and nothing measured has neither', async () => {
    const month = `date_trunc('month', ${D})::date`
    await one(id.money, `admin_cost_add(jsonb_build_object('provider', 'supabase', 'amount', 25, 'from', ${month}, 'to', ${D}, 'reference', 'INV-1'))`)
    const p = Object.fromEntries((await one(id.money, 'admin_providers()')).map((x: Row) => [x.key, x])); expect(Number(p.supabase.money.actual)).toBe(25)
    expect(p.google_maps.money).toMatchObject({ actual: null, estimate: null }); expect(p.livekit.money.actual).toBeNull()
    expect(JSON.stringify(p)).not.toMatch(/eyJ|sk_|service_role_key"/)
  })
  it('a budget alert opens once, is taken, resolved, and is in the record', async () => {
    await one(id.money, `admin_budget_set('supabase', 30, 'USD', '{50,75,90,100}')`); await root('select public.alerts_tick()'); await root('select public.alerts_tick()')
    const mine = async () => (await one(id.infra, `admin_alerts('live')`)).alerts.filter((a: Row) => /supabase/i.test(a.title + a.detail)); const a = await mine(); expect(a).toHaveLength(1); expect(a[0].title + a[0].detail).toMatch(/75|83/)
    expect((await root(`select count(*)::int n from public.notifications where type = 'admin_alert'`))[0].n).toBeGreaterThan(0)
    await one(id.infra, `admin_alert_act('${a[0].id}', 'acknowledge', '')`); expect((await mine())[0].status).toBe('acknowledged'); await one(id.infra, `admin_alert_act('${a[0].id}', 'resolve', 'Expected')`); expect(await mine()).toHaveLength(0)
  })
  it('AI use is counted per feature, model and member, and its price is an estimate', async () => {
    const [f, g] = await root(`select key, model from public.ai_features where model is not null order by key limit 2`)
    const req = (u: string, x: Row, n: number, k: string) => root(`insert into public.ai_requests (user_id, feature, model, idem_key, status, held, neurons, tokens_in, tokens_out, settled_at) values ('${u}', '${x.key}', '${x.model}', 'test-key-${k}', 'settled', ${n}, ${n}, 10, 5, now())`)
    await req(id.ann, f, 100, '1'); await req(id.ann, f, 50, '2'); await req(id.bob, g, 30, '3')
    const u = await one(id.boss, `admin_ai_usage(${D} - 1, ${D})`), of = (l: Row[], k: string, v: string) => l.find(x => x[k] === v)
    expect(of(u.features, 'key', f.key)).toMatchObject({ requests: 2, neurons: 150, tokens_in: 20 }); expect(of(u.features, 'key', g.key)).toMatchObject({ requests: 1, neurons: 30 })
    expect(of(u.people, 'username', 'ann')).toMatchObject({ requests: 2, neurons: 150 }); expect(u.models.reduce((n: number, m: Row) => n + m.neurons, 0)).toBe(180); expect(u.usd_per_neuron).toBeGreaterThan(0)
    await root('select public.usage_collect()'); expect((await one(id.money, 'admin_providers()')).find((x: Row) => x.key === 'cloudflare_ai').money.actual).toBeNull()
  })
  it('every alert rule can be run', async () => {
    await root('select public.alerts_tick()'); expect(await root('select key, last_error from public.alert_rules where last_error is not null')).toEqual([]); expect((await root('select count(*)::int n from public.alert_rules where last_run_at is null and enabled'))[0].n).toBe(0)
  })
  it('a failing provider is remembered and slows down, without losing what was known', async () => {
    for (let i = 0; i < 6; i++) await root(`select public.provider_sync_store('cloudflare_workers', false, 'timeout')`)
    expect((await one(id.infra, 'admin_providers()')).find((x: Row) => x.key === 'cloudflare_workers')).toMatchObject({ last_error: 'timeout', failures: 6 }); expect((await root('select public.provider_sync_due() d'))[0].d).not.toContain('cloudflare_workers')
  })
})

describe('support', () => {
  it('from report to answer, with internal notes kept inside', async () => {
    await as(id.ann, `insert into public.app_problem_reports (kind, body) values ('problem', 'My ticket is missing')`)
    const c = (await one(id.helper, `admin_list('support')`))[0]; await one(id.helper, `admin_case_act('${c.id}', ${lit({ body: 'Checking the ledger', internal: true })})`); await one(id.helper, `admin_case_act('${c.id}', ${lit({ body: 'Found it' })})`)
    const mine = await one(id.ann, 'my_support_cases()'); expect(mine).toHaveLength(1); expect(mine[0].messages.map((m: Row) => m.body)).toEqual(['My ticket is missing', 'Found it']); expect(await one(id.bob, 'my_support_cases()')).toEqual([])
    await expect(one(id.bob, `my_support_reply('${c.id}', 'hello')`)).rejects.toThrow(/No such/); await one(id.ann, `my_support_reply('${c.id}', 'Thank you')`); expect((await one(id.helper, `admin_case('${c.id}')`)).status).toBe('open')
  })
})

describe('announcements', () => {
  it('need a second person, respect opting out, and reach each person once', async () => {
    await root(`update public.profiles set notif_prefs = '{"announcement": false}' where id = '${id.bob}'`)
    const c = await one(id.boss, `admin_campaign_save(null, ${lit({ name: 'Launch', kind: 'news', title: 'Hello {{name}}', body: 'New things', channels: ['in_app'], audience: { kind: 'all' } })})`)
    const r = await one(id.boss, `admin_campaign_send('${c}', null, 'Launch day')`); expect(r.done).toBe(false); await root('select public.campaigns_tick()')
    const n = async () => (await root(`select user_id from public.notifications where type = 'announcement' and entity_id = '${c}'`)).map(x => x.user_id); expect(await n()).toEqual([])
    await one(id.second, `admin_approval_decide('${r.approval}', true, '')`); for (let i = 0; i < 3; i++) await root('select public.campaigns_tick()')
    const got = await n(); expect(got).toContain(id.ann); expect(got).not.toContain(id.bob); expect(new Set(got).size).toBe(got.length); expect((await one(id.ann, 'my_announcements()'))[0].title).toBe('Hello ann')
  })
})

describe('reports, keys and emergencies', () => {
  it('every report runs for the administrator, and exporting is recorded', async () => {
    for (const r of await one(id.boss, 'admin_reports()')) expect((await one(id.boss, `admin_report('${r.key}', ${D} - 6, ${D}, false)`)).rows, r.key).toBeInstanceOf(Array)
    await one(id.money, `admin_report('financial', ${D} - 6, ${D}, true)`); await expect(one(id.ops, `admin_report('growth', ${D} - 6, ${D}, true)`)).rejects.toThrow(NO)
    expect((await one(id.auditor, `admin_audit_search('report')`)).length).toBeGreaterThan(0)
  })
  it('the key register has names and dates only', async () => {
    const k = await one(id.boss, 'admin_credentials()'); expect(k.length).toBeGreaterThan(3); expect(k.every((x: Row) => x.state === 'unknown')).toBe(true)
    await one(id.boss, `admin_credential_set('${k[0].name}', ${D} - 400, 90, 'late')`); expect((await one(id.boss, 'admin_credentials()')).find((x: Row) => x.name === k[0].name).state).toBe('overdue')
    await expect(one(id.auditor, `admin_credential_set('${k[0].name}', ${D}, 90, '')`)).rejects.toThrow(NO)
  })
  it('emergency access is short, loud, and can’t hand out roles', async () => {
    await expect(one(id.helper, `admin_emergency_start('The site is down for all')`)).rejects.toThrow(); await one(id.infra, `admin_emergency_start('The site is down and nobody answers')`)
    const me = await one(id.infra, 'admin_me()'); expect(me.permissions).toContain('users.restrict'); expect(me.permissions).not.toContain('security.manage')
    expect((await root(`select count(*)::int n from public.notifications where user_id = '${id.boss}' and dedupe_key like 'emergency:%'`))[0].n).toBe(1)
    await one(id.infra, 'admin_emergency_end()'); expect((await one(id.infra, 'admin_me()')).permissions).not.toContain('users.restrict')
  })
})

describe('sign-in rules', () => {
  it('requiring a second factor shuts out sessions without one, everywhere', async () => {
    await root(`update public.app_settings set value = 'true' where key = 'security.require_mfa'`)
    try { expect((await one(id.boss, 'admin_me()')).session_ok).toBe(false); await expect(one(id.boss, 'admin_config()')).rejects.toThrow(); expect(await one(id.boss, 'is_admin()')).toBe(false) } finally { await root(`update public.app_settings set value = 'false' where key = 'security.require_mfa'`) }
    expect(await one(id.boss, 'is_admin()')).toBe(true)
  })
})
