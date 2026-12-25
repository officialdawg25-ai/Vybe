import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 119 (update 127): hybrid ticket types and event broadcasting.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-127/run-me.sql', import.meta.url), 'utf8')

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
/** Sets a type to 'hybrid' as one sold before migration 121 would be (the trigger now refuses it). */
const legacyHybrid = (ids: string[]) => db.exec(`alter table public.ticket_types disable trigger ticket_access_mode; update public.ticket_types set access_mode = 'hybrid' where id in (${ids.map(i => `'${i}'`).join(',')}); alter table public.ticket_types enable trigger ticket_access_mode`)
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

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(5)
    expect(rows.filter(r => !r.ok)).toEqual([])
    // re-running 127 restores its versions of functions later updates replaced; bring those back as production has them
    for (const n of [128, 129]) await db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))
  })
})

describe('setting up a broadcast', () => {
  it('needs the organiser, and the Event Broadcast Terms accepted first', async () => {
    await expect(as(id.hyb, `select public.broadcast_create($1, 'Main stage')`, [ev])).rejects.toThrow(/organisers/)
    await expect(as(id.host, `select public.broadcast_create($1, 'Main stage')`, [ev])).rejects.toThrow(/Event Broadcast Terms/)
    await agree(id.host)
    await expect(as(id.host, `select public.broadcast_create($1, 'Main stage', 'tickets', null, null, true, 45)`, [ev])).rejects.toThrow(/0 to 30 days/)
    bc = await one(id.host, `public.broadcast_create($1, 'Main stage')`, [ev])
    const b = (await root(`select * from public.event_broadcasts where id = $1`, [bc]))[0]
    expect(b).toMatchObject({ status: 'setup', access: 'tickets', replay_days: 7, terms_version: '2026-12-25', cf_input_id: null })
  })
  it('an organiser can add stream-only tickets only once a broadcast exists', async () => {
    const ev2 = (await as(id.host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'No broadcast', now() + interval '2 days', 'UTC', 'public') returning id`))[0].id
    await expect(as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, access_mode) values ($1, 'Online', 5000, 10, 'stream')`, [ev2])).rejects.toThrow(/broadcast first/)
    const mk = async (name: string, price: number, mode: string) =>
      (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order, access_mode) values ($1, $2, $3, 100, 10, $4) returning id`, [ev, name, price, mode]))[0].id
    // Hybrid can't be chosen any more (migration 121); this one stands for a type sold before then, kept as it was sold.
    await expect(mk('Venue + stream', 20000, 'hybrid')).rejects.toThrow(/either a venue ticket or an online ticket/)
    tt.hybrid = await mk('Venue + stream', 20000, 'venue')
    await legacyHybrid([tt.hybrid])
    tt.venue = await mk('Venue only', 15000, 'venue')
    tt.stream = await mk('Watch online', 8000, 'stream'); tt.free = await mk('Free stream', 0, 'stream')
    await expect(as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, access_mode) values ($1, 'Bad', 5000, 10, 'everything')`, [ev])).rejects.toThrow()
  })
  it('nobody but the Edge Function reads the input id or touches the state', async () => {
    await expect(as(id.host, `select cf_input_id from public.event_broadcasts where id = $1`, [bc])).rejects.toThrow(/permission denied/)
    await expect(as(id.host, `select public.broadcast_attach_input($1, $2)`, [bc, 'a'.repeat(32)])).rejects.toThrow(/permission denied/)
    await expect(as(id.host, `select public.broadcast_set_state($1, true)`, [bc])).rejects.toThrow(/permission denied/)
    await expect(as(id.host, `update public.event_broadcasts set status = 'live' where id = $1`, [bc])).rejects.toThrow(/permission denied/)
    await expect(as(id.hyb, `select * from public.broadcast_sessions`)).rejects.toThrow(/permission denied/)
    await as(null, `select public.broadcast_attach_input($1, $2)`, [bc, 'a'.repeat(32)])           // service role
    expect((await root(`select status from public.event_broadcasts where id = $1`, [bc]))[0].status).toBe('ready')
    expect((await as(id.hyb, `select title, status from public.event_broadcasts where id = $1`, [bc]))[0]).toEqual({ title: 'Main stage', status: 'ready' })
  })
})

describe('buying hybrid, venue-only and stream-only tickets', () => {
  it('buyers pay the ticket price; each paid stream-only ticket adds the delivery charge to VYBE’s commission', async () => {
    const h = await buy(id.hyb, tt.hybrid)
    expect(h.total_cents).toBe(20000); expect(h.commission_cents).toBe(1000)                       // 5 % as before
    expect(h.pricing.broadcast_delivery_cents).toBeUndefined()
    const s = await buy(id.str, tt.stream, 2)
    expect(s.total_cents).toBe(16000)                                                              // the buyer pays the price only
    expect(s.commission_cents).toBe(800 + 2 * 500)                                                 // 5 % + R5 per stream-only ticket
    expect(s.organizer_net_cents).toBe(16000 - 1800)
    expect(s.pricing).toMatchObject({ stream_units: 2, broadcast_delivery_cents: 1000 })
    await buy(id.ven, tt.venue)
    await buy(id.free, tt.free)                                                                   // free: no charge at all
  })
  it('a gate never admits a stream-only ticket; venue-only and hybrid tickets get in', async () => {
    await root(`update public.events set starts_at = now() + interval '20 minutes' where id = $1`, [ev])      // doors are open
    await expect(as(id.host, `select public.check_in_ticket($1)`, [await codeOf(id.str, tt.stream)])).rejects.toThrow(/STREAM-ONLY/)
    expect((await one(id.host, `public.check_in_ticket($1)`, [await codeOf(id.ven, tt.venue)])).result).toBe('ok')
    expect((await one(id.host, `public.check_in_ticket($1)`, [await codeOf(id.hyb, tt.hybrid)])).result).toBe('ok')
  })
  it('what a ticket type includes is fixed once it has sold', async () => {
    await expect(as(id.host, `update public.ticket_types set access_mode = 'hybrid' where id = $1`, [tt.venue])).rejects.toThrow(/either a venue ticket or an online ticket/)
    await expect(as(id.host, `update public.ticket_types set access_mode = 'stream' where id = $1`, [tt.venue])).rejects.toThrow(/already sold/)
  })
})

describe('watching', () => {
  it('the broadcast is not playable until the encoder connects; then holders of hybrid and stream tickets get in', async () => {
    await expect(play(id.hyb)).rejects.toThrow(/hasn’t started/)
    expect(await one(id.host, `public.broadcast_play_start($1, 'host-device-1', false)`, [bc])).toMatchObject({ entitlement: 'manager' })  // the control room preview
    expect(await one(null, `public.broadcast_set_state($1, true)`, [bc])).toBe('live')
    const n = await root(`select user_id from public.notifications where type = 'broadcast_live'`)
    expect(n.map(r => r.user_id).sort()).toEqual([id.hyb, id.str, id.free].sort())                // never venue-only or the host
    expect(await play(id.hyb)).toMatchObject({ entitlement: 'paid', input: 'a'.repeat(32), status: 'live' })
    expect(await play(id.str)).toMatchObject({ entitlement: 'paid' })
    expect(await play(id.free)).toMatchObject({ entitlement: 'free' })
  })
  it('venue-only tickets, strangers, blocked people and signed-out visitors are refused', async () => {
    await expect(play(id.ven)).rejects.toThrow(/ticket that includes the broadcast/)
    await expect(play(id.nobody)).rejects.toThrow(/ticket that includes the broadcast/)
    await expect(play(id.blocked)).rejects.toThrow(/ticket that includes the broadcast/)
    await expect(anon(`select public.broadcast_play_start('${bc}', 'device-anon-1', false)`)).rejects.toThrow(/permission denied/)
    await expect(anon(`select public.event_broadcasts_for('${ev}')`)).rejects.toThrow(/permission denied/)
  })
  it('one account watches on as many devices as it has stream tickets', async () => {
    const a = (await play(id.hyb, 'phone-hyb-1')).session
    const b = (await play(id.hyb, 'tv-hyb-0002')).session                                         // one ticket: the phone stops
    expect(await one(id.hyb, `public.broadcast_heartbeat($1, 30)`, [a])).toBe('replaced')
    expect(await one(id.hyb, `public.broadcast_heartbeat($1, 30)`, [b])).toBe('ok')
    const c = (await play(id.str, 'phone-str-1')).session, d = (await play(id.str, 'tv-str-00002')).session   // two tickets: both play
    expect(await one(id.str, `public.broadcast_heartbeat($1, 30)`, [c])).toBe('ok')
    expect(await one(id.str, `public.broadcast_heartbeat($1, 30)`, [d])).toBe('ok')
    expect(await one(id.ven, `public.broadcast_heartbeat($1, 30)`, [d])).toBe('revoked')         // someone else's session
  })
  it('free viewers share a cap; paying viewers are never turned away', async () => {
    await as(id.admin, `select public.broadcast_settings_set('{"free_viewer_cap": 1}'::jsonb)`)
    const f = await play(id.free, 'free-device-1')
    await one(id.free, `public.broadcast_heartbeat($1, 30)`, [f.session])
    await as(id.host, `select public.broadcast_update($1, '{"access": "public"}'::jsonb)`, [bc])  // now any member may watch, free
    await expect(play(id.nobody)).rejects.toThrow(/full right now/)
    expect(await play(id.hyb, 'paid-device-9')).toMatchObject({ entitlement: 'paid' })
    await as(id.admin, `select public.broadcast_settings_set('{"free_viewer_cap": 100}'::jsonb)`)
    expect(await play(id.nobody)).toMatchObject({ entitlement: 'free' })
    await expect(play(id.blocked)).rejects.toThrow(/ticket that includes/)                          // public never includes the blocked
    await as(id.host, `select public.broadcast_update($1, '{"access": "tickets"}'::jsonb)`, [bc])
  })
  it('the control room counts viewers and watch time; settings are admin-only and validated', async () => {
    const d = await one(id.host, `public.broadcast_dashboard($1)`, [bc])
    expect(d.watching).toBeGreaterThanOrEqual(2); expect(d.peak).toBeGreaterThanOrEqual(2)
    expect(d.tickets).toMatchObject({ hybrid: 1, venue: 1, stream: 3 })
    await expect(as(id.hyb, `select public.broadcast_dashboard($1)`, [bc])).rejects.toThrow(/not found/)
    await expect(as(id.host, `select public.broadcast_settings_set('{"free_viewer_cap": 5}'::jsonb)`)).rejects.toThrow(/Admins only/)
    await expect(as(id.admin, `select public.broadcast_settings_set('{"delivery_fee_cents": -1}'::jsonb)`)).rejects.toThrow(/whole number/)
    await expect(as(id.admin, `select public.broadcast_settings_set('{"wildcard": 1}'::jsonb)`)).rejects.toThrow(/Unknown setting/)
    const u = await one(id.admin, `public.broadcast_usage_admin()`)
    expect(u.delivery_charges[0]).toMatchObject({ cents: 1000, tickets: 2 })
  })
  it('an encoder dropping marks it interrupted, not over; cancelling is refused with stream-only tickets sold', async () => {
    expect(await one(null, `public.broadcast_set_state($1, false)`, [bc])).toBe('interrupted')
    expect(await play(id.str, 'phone-str-1')).toMatchObject({ status: 'interrupted' })            // the player waits for the encoder
    await expect(as(id.host, `select public.broadcast_cancel($1)`, [bc])).rejects.toThrow(/End the broadcast first/)
    expect(await one(null, `public.broadcast_set_state($1, true)`, [bc])).toBe('live')
    expect((await root(`select count(*)::int n from public.notifications where type = 'broadcast_live'`))[0].n).toBe(3)   // told once only
  })
})

describe('after the broadcast', () => {
  it('ending stops live viewing; replay is for the same people once a recording is ready, until it expires', async () => {
    const s = (await play(id.str, 'phone-str-1')).session
    expect(await one(null, `public.broadcast_set_state($1, false, true)`, [bc])).toBe('ended')
    expect(await one(id.str, `public.broadcast_heartbeat($1, 30)`, [s])).toBe('replaced')       // the live session was closed
    await expect(play(id.str)).rejects.toThrow(/over/)
    await expect(play(id.str, 'replay-device', true)).rejects.toThrow(/being prepared/)
    await as(null, `select public.broadcast_add_recording($1, $2, 5400, true)`, [bc, 'b'.repeat(32)])
    expect((await play(id.str, 'replay-device', true)).recordings).toEqual([{ uid: 'b'.repeat(32), duration_s: 5400 }])
    await expect(play(id.ven, 'replay-device', true)).rejects.toThrow(/ticket that includes/)
    const list = await one(id.str, `public.event_broadcasts_for($1)`, [ev])
    expect(list[0]).toMatchObject({ status: 'ended', replay: true, entitlement: 'paid' })
    await root(`update public.event_broadcasts set ended_at = now() - interval '8 days' where id = $1`, [bc])
    await expect(play(id.str, 'replay-device', true)).rejects.toThrow(/no replay/)
  })
  it('the older VYBE Live streams for plan ticket holders open for any ticket to the plan (migration 121)', async () => {
    const sid = (await as(id.host, `insert into public.live_streams (host, title, event_id, access, visibility) values (auth.uid(), 'Backstage', $1, 'ticket', 'public') returning id`, [ev]))[0].id
    expect(await one(id.hyb, `public.can_watch_stream($1)`, [sid])).toBe(true)
    expect(await one(id.str, `public.can_watch_stream($1)`, [sid])).toBe(true)
    expect(await one(id.ven, `public.can_watch_stream($1)`, [sid])).toBe(true)
    expect(await one(id.nobody, `public.can_watch_stream($1)`, [sid])).toBe(false)
  })
  it('a broadcast with stream-only tickets sold can’t be cancelled by the organiser before it happens', async () => {
    const ev3 = (await as(id.host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Online gig', now() + interval '3 days', 'UTC', 'public') returning id`))[0].id
    await root(`update public.events set sales_review = 'approved' where id = $1`, [ev3])
    const b3 = await one(id.host, `public.broadcast_create($1, 'Stage')`, [ev3])
    const t3 = (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, access_mode) values ($1, 'Online', 5000, 10, 'stream') returning id`, [ev3]))[0].id
    const o = await one(id.str, `public.create_order($1, $2::jsonb, 'payfast', $3)`, [ev3, JSON.stringify([{ ticket_type_id: t3, qty: 1 }]), crypto.randomUUID()])
    await root(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, 'pf-' + crypto.randomUUID(), o.total_cents])
    await expect(as(id.host, `select public.broadcast_cancel($1)`, [b3])).rejects.toThrow(/Contact VYBE support/)
  })
})

// Migration 121 (update 129): venue and online tickets are separate; hybrid stays only where it was sold for a broadcast.
describe('venue tickets and online tickets, kept separate', () => {
  const upd129 = readFileSync(new URL('../../supabase/manual/update-129/run-me.sql', import.meta.url), 'utf8')
  it('a new ticket type is a venue ticket unless the organiser makes an online one', async () => {
    const t = (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Default', 5000, 10) returning access_mode`, [ev]))[0]
    expect(t.access_mode).toBe('venue')
  })
  it('a venue ticket never plays the broadcast, and an online ticket never opens a gate', async () => {
    expect(await one(id.ven, `public.broadcast_entitlement($1)`, [bc])).toBeNull()
    const r = await one(id.host, `public.check_in_ticket($1)`, [await codeOf(id.str, tt.stream)]).catch(e => ({ result: String(e.message) }))
    expect(r.result).not.toBe('ok')
  })
  it('the update converts unsold and no-broadcast hybrid types, keeps sold ones for a broadcast, and runs again safely', async () => {
    const ev3 = (await as(id.host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Old event', now() + interval '3 days', 'UTC', 'public') returning id`))[0].id
    const old = (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Old GA', 0, 10) returning id`, [ev3]))[0].id
    const unsold = (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Unsold', 9000, 10) returning id`, [ev]))[0].id
    await legacyHybrid([old, unsold])
    const rows = (await db.exec(upd129)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(4); expect(rows.filter(r => !r.ok)).toEqual([])
    const modes = Object.fromEntries((await root(`select id, access_mode from public.ticket_types where id in ($1, $2, $3)`, [old, unsold, tt.hybrid])).map(r => [r.id, r.access_mode]))
    expect(modes).toEqual({ [old]: 'venue', [unsold]: 'venue', [tt.hybrid]: 'hybrid' })
    expect(await one(id.hyb, `public.broadcast_entitlement($1)`, [bc])).toBe('paid')       // what was sold is honoured
  })
  it('VYBE Live streams for plan ticket holders open for any ticket to the plan', async () => {
    const def = (await root(`select pg_get_functiondef('public.can_watch_stream(uuid)'::regprocedure) as d`))[0].d as string
    expect(def).not.toMatch(/access_mode/)
  })
})

