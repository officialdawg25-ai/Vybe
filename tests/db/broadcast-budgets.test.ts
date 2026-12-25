import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 120 (update 128): monthly free-viewing budgets, the replay limit and alerts.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-128/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { admin: '', host: '', hyb: '', ven: '', str: '', free: '', nobody: '', blocked: '' }
let ev = '', bc = ''
const tt = { hybrid: '', venue: '', stream: '', free: '' }
type Row = Record<string, any>
async function as(uid: string | null, sql: string, params: unknown[] = []) {
  await db.exec(`set role ${uid ? 'authenticated' : 'service_role'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try { return (await db.query<Row>(sql, params)).rows } finally { await db.exec('reset role') }
}
const anon = async (sql: string) => { await db.exec(`set role anon; select set_config('request.jwt.claim.sub', '', false);`); try { return (await db.query<Row>(sql)).rows } finally { await db.exec('reset role') } }
const root = async (sql: string, params: unknown[] = []) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql, params)).rows }
const one = async (uid: string | null, sql: string, params: unknown[] = []) => (await as(uid, `select ${sql} as v`, params))[0].v
const buy = async (who: string, type: string, qty = 1) => {
  const o = await one(who, `public.create_order($1, $2::jsonb, 'payfast', $3)`, [ev, JSON.stringify([{ ticket_type_id: type, qty }]), crypto.randomUUID()])
  if (o.total_cents > 0) await root(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, 'pf-' + crypto.randomUUID(), o.total_cents])
  return (await root(`select * from public.orders where id = $1`, [o.id]))[0]
}
const codeOf = async (who: string, type: string) => (await root(`select code from public.tickets where owner = $1 and ticket_type_id = $2 limit 1`, [who, type]))[0].code
const agree = (u: string) => as(u, `select public.accept_legal(array['broadcasts'], array['2026-12-25'], 'test')`)
const play = (u: string, device = 'device-' + u.slice(0, 8), replay = false) => one(u, `public.broadcast_play_start($1, $2, $3)`, [bc, device, replay])

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of Object.keys(id) as (keyof typeof id)[])
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"bc${n}"}') returning id`))[0].id
  await root(`insert into public.staff (user_id, role) values ('${id.admin}', 'admin')`)
  ev = (await as(id.host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Hybrid festival', now() + interval '2 days', 'UTC', 'public') returning id`))[0].id
  await root(`update public.events set sales_review = 'approved' where id = $1`, [ev])
  await root(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [id.host, id.blocked])
}, 180000)

const settings = (p: object) => as(id.admin, `select public.broadcast_settings_set($1::jsonb)`, [JSON.stringify(p)])

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(3)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('free viewing has limits', () => {
  beforeAll(async () => {
    await agree(id.host)
    bc = await one(id.host, `public.broadcast_create($1, 'Main stage', 'public')`, [ev])
    tt.stream = (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, access_mode) values ($1, 'Watch online', 8000, 100, 'stream') returning id`, [ev]))[0].id
    await buy(id.str, tt.stream)
    await root(`update public.event_broadcasts set cf_input_id = $2, status = 'live' where id = $1`, [bc, 'a'.repeat(32)])
  })
  const watched = (uid: string, seconds: number) => root(`update public.broadcast_sessions set watched_s = $2 where user_id = $1`, [uid, seconds])

  it('lets free viewers in until the organiser’s monthly minutes are used, then only paying ones', async () => {
    await settings({ free_minutes_organiser: 10 })
    expect((await play(id.nobody)).entitlement).toBe('free')
    await watched(id.nobody, 600)
    await expect(play(id.free)).rejects.toThrow(/used up for this month/)
    expect((await play(id.str)).entitlement).toBe('paid')
    expect(await one(id.host, `public.broadcast_free_budget($1)`, [ev])).toMatchObject({ used: 10, limit: 10, platform_out: false })
    await expect(as(id.nobody, `select public.broadcast_free_budget($1)`, [ev])).rejects.toThrow(/organisers/)
    await expect(as(id.host, `select public.broadcast_free_budget()`)).rejects.toThrow(/Admins only/)
  })
  it('alerts the organiser and the admins once', async () => {
    await settings({ free_minutes_platform: 12 })
    await root(`select public.broadcast_budget_alerts()`); await root(`select public.broadcast_budget_alerts()`)
    const n = await root(`select user_id, type from public.notifications where type like 'broadcast_budget%' order by type`)
    expect(n).toEqual([{ user_id: id.host, type: 'broadcast_budget' }, { user_id: id.admin, type: 'broadcast_budget_platform' }])
  })
  it('limits free replays at once too', async () => {
    await settings({ free_minutes_organiser: 1000, free_minutes_platform: 1000, free_viewer_cap: 1 })
    await root(`update public.broadcast_sessions set ended_at = now()`)
    await root(`update public.event_broadcasts set status = 'ended', ended_at = now() where id = $1`, [bc])
    await root(`insert into public.broadcast_recordings (broadcast_id, video_uid, ready) values ($1, $2, true)`, [bc, 'b'.repeat(32)])
    await play(id.nobody, 'device-replay-1', true)
    await expect(play(id.free, 'device-replay-2', true)).rejects.toThrow(/full right now/)
    expect((await play(id.str, 'device-replay-3', true)).entitlement).toBe('paid')
  })
})
