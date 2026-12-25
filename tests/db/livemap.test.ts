import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 118 (update 126): maps daily ceiling, trusted circle, meeting points, presence and temporary location sharing.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-126/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { admin: '', ana: '', ben: '', cat: '', dan: '', host: '' }
let ev = ''
type Row = Record<string, any>
async function as(uid: string | null, sql: string, params: unknown[] = []) {
  await db.exec(`set role ${uid ? 'authenticated' : 'service_role'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try { return (await db.query<Row>(sql, params)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string, params: unknown[] = []) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql, params)).rows }
const one = async (uid: string, sql: string, params: unknown[] = []) => (await as(uid, `select ${sql} as v`, params))[0].v
const friends = (a: string, b: string) => root(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [a, b])
const going = (u: string) => as(u, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going') on conflict (event_id, user_id) do update set status = 'going'`, [ev])
const share = (u: string, to: string[], mode = 'live', minutes = 60) =>
  one(u, `public.location_share_start($1, $2::uuid[], $3, -33.92, 18.42, 15, $4)`, [mode, `{${to.join(',')}}`, minutes, ev])

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of Object.keys(id) as (keyof typeof id)[])
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"lm${n}"}') returning id`))[0].id
  await root(`insert into public.staff (user_id, role) values ('${id.admin}', 'admin')`)
  ev = (await as(id.host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Festival', now() + interval '1 day', 'UTC', 'public') returning id`))[0].id
  await friends(id.ana, id.ben); await friends(id.ana, id.cat)        // dan is nobody's friend
}, 180000)

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(5)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('maps daily ceiling', () => {
  it('stops map calls for everyone once the day’s limit is reached, and only admins see or change it', async () => {
    await as(id.admin, `select public.maps_set_caps('{"route": 2}'::jsonb)`)
    await as(id.ana, `select public.maps_gate('route')`)
    await as(id.ben, `select public.maps_gate('route')`)
    await expect(as(id.cat, `select public.maps_gate('route')`)).rejects.toThrow(/today's limit/)
    await as(id.cat, `select public.maps_gate('place')`)                                  // other operations keep their own limit
    const u = await one(id.admin, `public.maps_usage_today()`)
    expect(u.used.route).toBe(2); expect(u.caps.route).toBe(2); expect(u.caps.place).toBe(322)
    await expect(as(id.ana, `select public.maps_usage_today()`)).rejects.toThrow(/forbidden/)
    await expect(as(id.ana, `select public.maps_set_caps('{"route": 99999}'::jsonb)`)).rejects.toThrow(/forbidden/)
    await expect(as(id.admin, `select public.maps_set_caps('{"geocode": 5}'::jsonb)`)).rejects.toThrow(/Unknown/)
    await expect(as(id.admin, `select public.maps_set_caps('{"route": -1}'::jsonb)`)).rejects.toThrow(/whole number/)
  })
})

describe('trusted circle', () => {
  it('is mutual: a friend has to accept, and only friends can be invited', async () => {
    expect(await one(id.ana, `public.circle_invite($1)`, [id.ben])).toBe('pending')
    expect(await one(id.ana, `public.in_circle($1, $2)`, [id.ana, id.ben]).catch(() => 'no access')).toBe('no access')   // not callable by members
    expect((await one(id.ben, `public.my_circle()`))[0]).toMatchObject({ id: id.ana, state: 'received' })
    expect((await one(id.ana, `public.my_circle()`))[0]).toMatchObject({ id: id.ben, state: 'sent' })
    await expect(as(id.ana, `select public.location_share_start('once', $1::uuid[], 30, 1, 1)`, [`{${id.ben}}`])).rejects.toThrow(/trusted circle/)
    await expect(as(id.ana, `select public.circle_invite($1)`, [id.dan])).rejects.toThrow(/only add friends/)
    await expect(as(id.ana, `select public.circle_respond($1, true)`, [id.ben])).rejects.toThrow(/no invitation/)   // can't accept your own
    expect(await one(id.ben, `public.circle_respond($1, true)`, [id.ana])).toBe('accepted')
    expect((await one(id.ana, `public.my_circle()`))[0].state).toBe('member')
    const n = await root(`select type from public.notifications where user_id in ($1, $2) and type like 'circle_%' order by type`, [id.ana, id.ben])
    expect(n.map(r => r.type)).toEqual(['circle_accepted', 'circle_invite'])
  })
  it('inviting back accepts an invitation; declining removes it', async () => {
    expect(await one(id.cat, `public.circle_invite($1)`, [id.ana])).toBe('pending')
    expect(await one(id.ana, `public.circle_respond($1, false)`, [id.cat])).toBe('declined')
    expect(await one(id.cat, `public.my_circle()`)).toEqual([])
    expect(await one(id.cat, `public.circle_invite($1)`, [id.ana])).toBe('pending')
    expect(await one(id.ana, `public.circle_invite($1)`, [id.cat])).toBe('accepted')
  })
  it('nobody can write circle rows directly', async () => {
    await expect(as(id.dan, `insert into public.trusted_circle (a, b, invited_by, status) values (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid), $1, 'accepted')`, [id.dan, id.ana])).rejects.toThrow()
  })
})

describe('meeting points and presence', () => {
  let mp = ''
  it('organisers set meeting points; guests see them but cannot add any', async () => {
    mp = (await as(id.host, `insert into public.event_meeting_points (event_id, name, kind, details) values ($1, 'Main stage', 'main_stage', 'Left of the sound desk') returning id`, [ev]))[0].id
    expect(await as(id.ana, `select name from public.event_meeting_points where event_id = $1`, [ev])).toEqual([{ name: 'Main stage' }])
    await expect(as(id.ana, `insert into public.event_meeting_points (event_id, name) values ($1, 'Mine')`, [ev])).rejects.toThrow()
  })
  it('presence needs your own RSVP and is shown only to circle members who are going too', async () => {
    await expect(as(id.ana, `select public.presence_set($1, 'arrived', $2)`, [ev, mp])).rejects.toThrow(/going first/)
    await going(id.ana)
    await as(id.ana, `select public.presence_set($1, 'arrived', $2, 'By the flag')`, [ev, mp])
    const notGoing = await one(id.ben, `public.event_circle($1)`, [ev])
    expect(notGoing.attending).toBe(false); expect(notGoing.people).toEqual([])   // ben hasn't said he's going: sees nobody
    await going(id.ben)
    const c = await one(id.ben, `public.event_circle($1)`, [ev])
    expect(c.attending).toBe(true)
    expect(c.people).toHaveLength(1)
    expect(c.people[0]).toMatchObject({ id: id.ana, rsvp: 'going', status: 'arrived', note: 'By the flag', share: null })
    expect(c.people[0].meeting_point).toMatchObject({ name: 'Main stage', kind: 'main_stage' })
    await going(id.dan)
    expect((await one(id.dan, `public.event_circle($1)`, [ev])).people).toEqual([])   // going, but in nobody's circle
    expect(await as(id.ben, `select * from public.event_presence where user_id = $1`, [id.ana])).toEqual([])   // no direct reads
  })
  it('the host gets no presence or coordinates through the circle', async () => {
    expect((await one(id.host, `public.event_circle($1)`, [ev])).people).toEqual([])
  })
})

describe('location sharing', () => {
  let s = ''
  it('starts only on request, goes only to chosen circle members, and notifies them', async () => {
    s = await share(id.ana, [id.ben])
    const seen = await one(id.ben, `public.location_shared_with_me()`)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ id: s, mode: 'live', lat: -33.92, lng: 18.42, accuracy_m: 15 })
    expect(await one(id.cat, `public.location_shared_with_me()`)).toEqual([])   // in ana's circle, but not chosen
    expect((await one(id.ben, `public.event_circle($1)`, [ev])).people[0].share).toMatchObject({ id: s, lat: -33.92 })
    expect(await root(`select count(*)::int n from public.notifications where user_id = $1 and type = 'location_shared'`, [id.ben])).toEqual([{ n: 1 }])
    expect(await as(id.ben, `select * from public.location_shares`)).toEqual([])   // recipients never read the table
    await expect(as(id.ben, `update public.location_shares set lat = 0 where id = $1`, [s])).rejects.toThrow(/permission denied/)
    expect((await root(`select lat from public.location_shares where id = $1`, [s]))[0].lat).toBe(-33.92)
  })
  it('rejects bad input and long shares', async () => {
    await expect(as(id.ana, `select public.location_share_start('live', $1::uuid[], 600, 1, 1)`, [`{${id.ben}}`])).rejects.toThrow(/8 hours/)
    await expect(as(id.ana, `select public.location_share_start('live', $1::uuid[], 30, 200, 1)`, [`{${id.ben}}`])).rejects.toThrow(/could not be read/)
    await expect(as(id.ana, `select public.location_share_start('live', '{}'::uuid[], 30, 1, 1)`)).rejects.toThrow(/Choose who/)
  })
  it('live updates only reach an active share', async () => {
    await root(`update public.location_shares set captured_at = now() - interval '1 minute' where id = $1`, [s])
    expect(await one(id.ana, `public.location_share_update($1, -33.93, 18.43, 10)`, [s])).toBe(true)
    expect((await one(id.ben, `public.location_shared_with_me()`))[0]).toMatchObject({ lat: -33.93, lng: 18.43 })
    expect(await one(id.ben, `public.location_share_update($1, 0, 0)`, [s])).toBe(false)   // not the owner: nothing changes
  })
  it('stops at once and wipes the coordinates', async () => {
    expect(await one(id.ana, `public.location_share_stop($1)`, [s])).toBe(1)
    expect(await one(id.ben, `public.location_shared_with_me()`)).toEqual([])
    expect(await root(`select lat, lng, accuracy_m from public.location_shares where id = $1`, [s])).toEqual([{ lat: null, lng: null, accuracy_m: null }])
    expect(await one(id.ana, `public.location_share_update($1, 1, 1)`, [s])).toBe(false)
  })
  it('expires on time, and the purge wipes expired coordinates', async () => {
    const s2 = await share(id.ana, [id.ben], 'once', 5)
    await root(`update public.location_shares set expires_at = now() - interval '1 second' where id = $1`, [s2])
    expect(await one(id.ben, `public.location_shared_with_me()`)).toEqual([])
    expect((await root(`select public.location_purge() n`))[0].n).toBeGreaterThanOrEqual(1)
    expect((await root(`select lat from public.location_shares where id = $1`, [s2]))[0].lat).toBeNull()
  })
  it('a block or leaving the circle cuts access immediately', async () => {
    const s3 = await share(id.ana, [id.ben, id.cat])
    await root(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [id.ben, id.ana])
    expect(await one(id.ben, `public.location_shared_with_me()`)).toEqual([])
    expect((await one(id.ben, `public.event_circle($1)`, [ev])).people).toEqual([])
    await root(`delete from public.blocks where blocker = $1`, [id.ben])
    expect(await one(id.cat, `public.location_shared_with_me()`)).toHaveLength(1)
    await as(id.cat, `select public.circle_leave($1)`, [id.ana])
    expect(await one(id.cat, `public.location_shared_with_me()`)).toEqual([])
    expect(await root(`select user_id from public.location_share_recipients where share_id = $1`, [s3])).toEqual([{ user_id: id.ben }])
    await expect(as(id.ana, `select public.location_share_start('once', $1::uuid[], 30, 1, 1)`, [`{${id.cat}}`])).rejects.toThrow(/trusted circle/)
  })
  it('the owner sees their running shares; a recipient can hide one', async () => {
    const mine = await one(id.ana, `public.location_shares_mine()`)
    expect(mine.length).toBeGreaterThanOrEqual(1)
    expect(mine[0].recipients.map((r: Row) => r.id)).toContain(id.ben)
    const s4 = mine[0].id
    await as(id.ben, `select public.location_share_hide($1)`, [s4])
    expect((await one(id.ben, `public.location_shared_with_me()`)).map((x: Row) => x.id)).not.toContain(s4)
    expect(await one(id.ana, `public.location_share_stop()`)).toBeGreaterThanOrEqual(1)
  })
  it('signed-out visitors can call none of it', async () => {
    await expect(as(null, `set role anon; select public.location_shared_with_me()`)).rejects.toThrow()
    await expect(as(null, `set role anon; select public.event_circle('${ev}')`)).rejects.toThrow()
  })
})
