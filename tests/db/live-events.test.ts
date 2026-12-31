import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 128 (update 136): the booking sweep on the database's own clock, and finished events out of "Live from events".
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-136/run-me.sql', import.meta.url), 'utf8')
let db: PGlite, host = '', fan = '', stream = '', ev = ''
const as = async (uid: string, sql: string) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`)
  try { return (await db.query<Record<string, any>>(sql)).rows } finally { await db.exec('reset role') }
}
const live = async () => ((await as(fan, 'select public.discover_live() as d'))[0].d as { title: string }[]).map(x => x.title)
const set = async (started: string, starts: string, ends: string) => {
  await db.exec(`update public.live_streams set status = 'live', started_at = now() - interval '${started}' where id = '${stream}';
    update public.events set starts_at = now() - interval '${starts}', ends_at = ${ends} where id = '${ev}'`)
}
beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  const user = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"${n}"}') returning id`)).rows[0].id
  host = await user('livehost'); fan = await user('livefan')
  ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Show', now() + interval '1 hour', 'UTC', 'public') returning id`))[0].id
  stream = (await as(host, `insert into public.live_streams (host, event_id, title, scheduled_for) values (auth.uid(), '${ev}', 'Show live', now() + interval '1 hour') returning id`))[0].id
  await db.exec('alter table public.events disable trigger user; alter table public.live_streams disable trigger user')
}, 120_000)

describe('migration 128', () => {
  it('a scheduled broadcast for an event to come is listed', async () => { expect(await live()).toContain('Show live') })
  it('a broadcast nobody closed leaves 12 hours after its event finished', async () => {
    await set('3 days', '3 days', 'null'); expect(await live()).toEqual([])
    await set('3 days', '3 days', `now() - interval '2 days'`); expect(await live()).toEqual([])
  })
  it('one that is really on stays: started lately, or its event is still running', async () => {
    await set('2 hours', '3 days', 'null'); expect(await live()).toEqual(['Show live'])
    await set('3 days', '3 days', `now() + interval '1 day'`); expect(await live()).toEqual(['Show live'])
  })
  it('the paste-in file is safe to run twice, and schedules the sweep when the database has pg_cron', async () => {
    const last = async () => (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect((await last()).filter(r => !r.ok).map(r => r.item)).toEqual(['the booking sweep is scheduled'])        // no pg_cron here: said, not hidden
    await db.exec(`create schema cron; create table cron.job (jobname text, active boolean); insert into cron.job values ('vybe-booking-sweep', true)`)
    expect((await last()).every(r => r.ok)).toBe(true)
    const sweep = (await db.query<{ r: { errors: number } }>('select public.sweep_bookings() as r')).rows[0].r
    expect(sweep.errors).toBe(0)
  })
})
