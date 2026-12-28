// Migration 123 (update 131): stock counts, bounded suggestions, indexed search and queued notifications give the same answers
// as the slow versions they replace. Speed is measured separately (scripts/load, docs/engineering).
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-131/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { host: '', ann: '', ben: '', cat: '', dan: '', eve: '' }
let ev = '', a = '', b = ''
type Row = Record<string, any>
async function as(uid: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`)
  try { return (await db.query<Row>(sql, params)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string, params: unknown[] = []) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql, params)).rows }
const order = async (who: string, items: [string, number][]) =>
  (await as(who, `select public.create_order($1, $2::jsonb, 'payfast', $3) as o`, [ev, JSON.stringify(items.map(([t, qty]) => ({ ticket_type_id: t, qty }))), crypto.randomUUID()]))[0].o as { id: string; total_cents: number }
const pay = (o: { id: string; total_cents: number }) => root(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, `pf-${o.id}`, o.total_cents])
const taken = async (t: string) => Number((await root(`select public.ticket_units_taken($1) n`, [t]))[0].n)
/** What the previous version of ticket_units_taken computed: every order added up. */
const recount = async (t: string) => Number((await root(`select coalesce(sum(oi.qty), 0) n from public.order_items oi join public.orders o on o.id = oi.order_id
  where oi.ticket_type_id = $1 and (o.status in ('paid', 'partially_refunded') or (o.status = 'pending' and o.expires_at > now()))`, [t]))[0].n)
const both = async (wantA: number, wantB: number) => {
  expect([await taken(a), await taken(b)]).toEqual([wantA, wantB])
  expect([await recount(a), await recount(b)]).toEqual([wantA, wantB])
}
const search = async (who: string, kind: string, q: string) => (await as(who, `select public.search_ids($1, $2, 25) id`, [kind, q])).map(r => r.id)
const lapse = (o: { id: string }) => root(`update public.orders set expires_at = now() - interval '1 minute' where id = $1`, [o.id])

beforeAll(async () => {
  db = new PGlite({ extensions: { citext, pg_trgm, pgcrypto } })
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of Object.keys(id) as (keyof typeof id)[])
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"sf${n}"}') returning id`))[0].id
  ev = (await as(id.host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Rooftop Amapiano', now() + interval '10 days', 'UTC', 'public') returning id`))[0].id
  const type = async (name: string, n: number) => (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, $2, 5000, $3, 10) returning id`, [ev, name, n]))[0].id
  a = await type('GA', 10); b = await type('VIP', 5)
  await root(`update public.events set sales_review = 'approved' where id = $1`, [ev])
}, 180000)

describe('ticket stock', () => {
  it('follows an order through every state, exactly like adding up the orders', async () => {
    await both(0, 0)
    const o1 = await order(id.ann, [[b, 1], [a, 3]]); await both(3, 1)                 // held
    await pay(o1); await both(3, 1)                                                    // paid: still taken, once
    await pay(o1); await both(3, 1)                                                    // the provider notifies twice
    expect((await root(`select count(*)::int n from public.tickets where order_id = $1`, [o1.id]))[0].n).toBe(4)
    const o2 = await order(id.ben, [[a, 5]]); await both(8, 1)
    await expect(order(id.cat, [[a, 3]])).rejects.toThrow(/sold out/); await both(8, 1)
    await lapse(o2); await both(3, 1)                                                  // a lapsed hold frees its stock at once
    await root(`select public.expire_orders()`); await both(3, 1)                      // and is not given back a second time
    await pay(o2); await both(8, 1)                                                    // late payment, stock still there: honoured
    await root(`update public.orders set status = 'refunded' where id = $1`, [o2.id]); await both(3, 1)
    await root(`update public.orders set status = 'partially_refunded' where id = $1`, [o1.id]); await both(3, 1)
  })
  it('never oversells when money arrives after the stock is gone', async () => {
    const late = await order(id.ben, [[b, 4]]); await both(3, 5)
    await lapse(late)
    const winner = await order(id.cat, [[b, 4]]); await both(3, 5)
    await pay(winner); await pay(late); await both(3, 5)
    expect((await root(`select status from public.orders where id = $1`, [late.id]))[0].status).toBe('failed')
    expect((await root(`select kind from public.refunds where order_id = $1`, [late.id]))[0].kind).toBe('oversold')
  })
  it('follows changed and deleted lines and orders, and repairs a wrong count', async () => {
    const o = await order(id.dan, [[a, 2]]); await both(5, 5)
    await root(`update public.order_items set qty = 4 where order_id = $1`, [o.id]); await both(7, 5)
    await root(`delete from public.orders where id = $1`, [o.id]); await both(3, 5)
    expect((await root(`select public.ticket_units_reconcile() n`))[0].n).toBe(0)
    await root(`update public.ticket_type_units set open_units = 9 where ticket_type_id = $1`, [a])
    expect((await root(`select public.ticket_units_reconcile() n`))[0].n).toBe(1)
    await both(3, 5)
    expect((await root(`select count(*)::int n from public.audit_log where action = 'ticket_units.corrected'`))[0].n).toBe(1)
  })
  it('locks types and writes lines in one fixed order, without blocking payments', async () => {
    const src = (await root(`select prosrc s from pg_proc where oid = 'public.create_order(uuid, jsonb, text, text, text)'::regprocedure`))[0].s as string
    expect(src.match(/order by e->>'ticket_type_id' loop/g)).toHaveLength(2)
    expect(src).toMatch(/for no key update/); expect(src).not.toMatch(/p_event for update/)
  })
})

describe('search', () => {
  const post = async (who: string, body: string, visibility: string) => (await as(who, `insert into public.posts (author, body, visibility) values (auth.uid(), $1, $2) returning id`, [body, visibility]))[0].id
  it('finds people, but never across a block', async () => {
    expect(await search(id.ann, 'person', 'sfben')).toEqual([id.ben])
    await root(`update public.profiles set display_name = 'Benedict 100% Real' where id = $1`, [id.ben])
    expect(await search(id.ann, 'person', 'edict')).toEqual([id.ben])
    expect(await search(id.ann, 'person', '0% re')).toEqual([id.ben])                 // % is an ordinary character
    expect(await search(id.ann, 'person', 's_b')).toEqual([])                          // and so is _
    await root(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [id.ben, id.dan])
    expect(await search(id.dan, 'person', 'sfben')).toEqual([])
    expect((await as(id.dan, `select * from public.search_all('sfben')`))).toEqual([])
    expect(await search(id.ben, 'person', 'sfdan')).toEqual([])
  })
  it('shows a post only to people who may read it', async () => {
    await root(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [id.ann, id.ben])
    const pub = await post(id.ben, 'Marabastad sunset session', 'public'), friends = await post(id.ben, 'Marabastad after party', 'friends')
    expect((await search(id.ann, 'post', 'marabastad')).sort()).toEqual([pub, friends].sort())
    expect(await search(id.cat, 'post', 'marabastad')).toEqual([pub])
    expect(await search(id.dan, 'post', 'marabastad')).toEqual([])                     // blocked
    await db.exec(`set session_replication_role = replica; update public.posts set moderation_state = 'removed' where id = '${pub}'; reset session_replication_role`)   // as a moderator's decision would
    expect(await search(id.cat, 'post', 'marabastad')).toEqual([])
  })
  it('shows a private plan only to its host, friends and invited people', async () => {
    const make = async (title: string, visibility: string) => (await as(id.ben, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), $1, now() + interval '3 days', 'UTC', $2) returning id`, [title, visibility]))[0].id
    const f = await make('Kasi braai friends', 'friends')
    const inv = (await root(`insert into public.events (host, title, starts_at, timezone, visibility) values ($1, 'Kasi braai invited', now() + interval '4 days', 'UTC', 'invite') returning id`, [id.ben]))[0].id
    await root(`insert into public.event_rsvps (event_id, user_id, status) values ($1, $2, 'invited')`, [inv, id.cat])
    expect(await search(id.ben, 'plan', 'kasi braai')).toEqual([f, inv])
    expect(await search(id.ann, 'plan', 'kasi braai')).toEqual([f])
    expect(await search(id.cat, 'plan', 'kasi braai')).toEqual([inv])
    expect(await search(id.eve, 'plan', 'kasi braai')).toEqual([])
    expect((await as(id.eve, `select * from public.search_all('kasi braai')`))).toEqual([])
    expect((await as(id.ann, `select id from public.search_all('kasi braai') where kind = 'plan'`)).map(r => r.id)).toEqual([f])
  })
  it('needs a signed-in member and a known kind', async () => {
    await expect(root(`select public.search_ids('person', 'sfben')`)).rejects.toThrow(/Sign in/)
    await expect(as(id.ann, `select public.search_ids('order', 'sfben')`)).rejects.toThrow(/Unknown search/)
    expect(await search(id.ann, 'person', 's')).toEqual([])
  })
})

describe('suggestions', () => {
  it('puts people who follow you and friends of friends first, and leaves out blocked and already-followed people', async () => {
    await root(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [id.ben, id.cat])
    await root(`insert into public.follows (follower, target_type, target_id) values ($1, 'profile', $2)`, [id.eve, id.ann])
    const list = (await as(id.ann, `select public.people_suggestions(40) r`))[0].r as Row[]
    expect(list[0]).toMatchObject({ id: id.eve, follows_me: true })
    expect(list[1]).toMatchObject({ id: id.cat, mutual: 1 })
    expect(list.map(p => p.id)).not.toContain(id.ann)
    expect(((await as(id.dan, `select public.people_suggestions(40) r`))[0].r as Row[]).map(p => p.id)).not.toContain(id.ben)
    await root(`insert into public.follows (follower, target_type, target_id) values ($1, 'profile', $2)`, [id.ann, id.eve])
    expect(((await as(id.ann, `select public.people_suggestions(40) r`))[0].r as Row[]).map(p => p.id)).not.toContain(id.eve)
  })
})

describe('Discover', () => {
  it('pages through public discussions without repeating or skipping one, and searches them', async () => {
    const ids: string[] = []
    for (let i = 0; i < 5; i++) {
      const p = (await as(id.host, `insert into public.posts (author, body, visibility) values (auth.uid(), $1, 'public') returning id`, [i === 3 ? 'Lineup thoughts' : `Topic ${i}`]))[0].id
      ids.push(p)
      for (const who of [id.ann, id.cat]) await as(who, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'Agreed')`, [p])
    }
    const page = async (n: number, o: number, q: string | null = null) => (await as(id.eve, `select post_id, people, comments, snippet from public.public_discussions($1, $2, $3, 7)`, [n, o, q])).map(r => ({ ...r }))
    const all = await page(20, 0)
    expect(all).toHaveLength(5); expect(all[0]).toMatchObject({ people: 2, comments: 2, snippet: 'Agreed' })
    expect([...await page(2, 0), ...await page(2, 2), ...await page(2, 4)]).toEqual(all)
    expect((await page(20, 0, 'lineup')).map(r => r.post_id)).toEqual([ids[3]])
  })
  it('surprises a member with popular posts by people they do not know, never across a block', async () => {
    const pop = async (who: string) => {
      const p = (await as(who, `insert into public.posts (author, body, visibility) values (auth.uid(), 'Popular', 'public') returning id`))[0].id
      for (const u of [id.ann, id.host, id.eve, id.cat].filter(x => x !== who).slice(0, 3)) await root(`insert into public.reactions (post_id, user_id) values ($1, $2)`, [p, u])
      return p
    }
    const known = await pop(id.ben), unknown = await pop(id.eve)
    const got = (await as(id.dan, `select public.discovery_surprise(8) id`)).map(r => r.id)
    expect(got).toContain(unknown); expect(got).not.toContain(known)                   // ben has blocked dan
  })
})

describe('Trending near you', () => {
  it('finds a nearby plan however many sooner ones are listed far away, and one that started days ago and still runs', async () => {
    await root(`insert into public.events (host, title, starts_at, timezone, visibility, lat, lng) select $1, 'Far ' || i, now() + i * interval '1 minute', 'UTC', 'public', -26.2, 28.0 from generate_series(1, 450) i`, [id.host])
    const near = (await root(`insert into public.events (host, title, starts_at, timezone, visibility, lat, lng) values ($1, 'Near', now() + interval '20 days', 'UTC', 'public', -33.92, 18.42) returning id`, [id.host]))[0].id
    const expo = (await root(`insert into public.events (host, title, starts_at, ends_at, timezone, visibility, lat, lng) values ($1, 'Expo', now() - interval '40 days', now() + interval '10 days', 'UTC', 'public', -33.92, 18.42) returning id`, [id.host]))[0].id
    await root(`insert into public.events (host, title, starts_at, ends_at, timezone, visibility, lat, lng) values ($1, 'Over', now() - interval '40 days', now() - interval '10 days', 'UTC', 'public', -33.92, 18.42)`, [id.host])
    await root(`insert into public.event_rsvps (event_id, user_id, status) values ($1, $2, 'going'), ($1, $3, 'going'), ($1, $4, 'maybe')`, [near, id.ben, id.cat, id.eve])
    const list = async (who: string) => (await as(who, `select public.trending_events(-33.9, 18.4, 100, 20) r`))[0].r as Row[]
    const got = await list(id.ann)
    expect(got.map(e => e.id).sort()).toEqual([near, expo].sort())
    expect(got.find(e => e.id === near)).toMatchObject({ going: 2, why: expect.arrayContaining([{ code: 'friends_going', n: 1 }]) })
    await root(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [id.eve, id.host])
    expect(await list(id.eve)).toEqual([])                                               // never across a block
    await root(`delete from public.blocks where blocker = $1 and blocked = $2`, [id.eve, id.host])
  })
})

describe('notifications to a large audience', () => {
  it('reaches everyone past the first 5,000, once each', async () => {
    const real = [id.ann, id.cat, id.eve]
    // 12,003 recipients: unknown ids fill the list so that the three real people can land in any group.
    await db.exec(`select set_config('request.jwt.claim.sub', '', false)`)
    await db.query(`select public.notify_many((select array_agg(gen_random_uuid()) from generate_series(1, 12000)) || $1::uuid[], 'event_update', 'events', $2, 'event', $3, 'big:1')`, [real, id.host, ev])
    expect((await root(`select count(*)::int n from public.notify_backlog`))[0].n).toBe(2)
    expect((await root(`select public.notify_backlog_process() n`))[0].n).toBe(2)
    const got = await root(`select user_id from public.notifications where dedupe_key = 'big:1'`)
    expect(got.map(r => r.user_id).sort()).toEqual([...real].sort())
    expect((await root(`select count(*)::int n from public.notify_backlog`))[0].n).toBe(0)
  })
  it('keeps a failing group with its error instead of losing it', async () => {
    await root(`insert into public.notify_backlog (recipients, type, pref, entity_type, dedupe_key) values (array[$1::uuid], 'no_such_type', 'events', 'event', 'bad:1')`, [id.ann])
    expect((await root(`select public.notify_backlog_process() n`))[0].n).toBe(0)
    expect((await root(`select attempts, last_error is not null err from public.notify_backlog`))[0]).toEqual({ attempts: 1, err: true })
  })
})

describe('the packaged update', () => {
  it('runs again safely on live data, keeps the counts and passes every check', async () => {
    const before = [await taken(a), await taken(b)]
    const rows = (await db.exec(update)).at(-1)!.rows as { ok: boolean }[]
    expect(rows).toHaveLength(5)
    expect(rows.filter(r => !r.ok)).toEqual([])
    expect([await taken(a), await taken(b)]).toEqual(before)
  })
  it('keeps members out of the internal tables and jobs', async () => {
    for (const sql of [`select * from public.ticket_type_units`, `select * from public.notify_backlog`, `select public.notify_backlog_process()`, `select public.ticket_units_reconcile()`, `select * from public.people_candidates('${id.ben}')`])
      await expect(as(id.ann, sql)).rejects.toThrow(/permission denied/)
  })
})
