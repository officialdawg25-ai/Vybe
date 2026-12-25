// Migration 122 (update 130): saved organiser details, a venue booking per event, reviewer flags, and who has a plan group.
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'


const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-130/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { admin: '', host: '', other: '', friend: '', guest: '' }
type Row = Record<string, any>
async function as(uid: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`)
  try { return (await db.query<Row>(sql, params)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string, params: unknown[] = []) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql, params)).rows }
const one = async (uid: string, sql: string, params: unknown[] = []) => (await as(uid, `select ${sql} as v`, params))[0].v
const event = async (who: string, venue = 'The Roof') =>
  (await as(who, `insert into public.events (host, title, starts_at, timezone, visibility, venue) values (auth.uid(), 'New Year', date_trunc('day', now()) + interval '5 days', 'UTC', 'public', $1) returning id`, [venue]))[0].id
const creds = (who: string, ev: string, phone = '0821111111') =>
  as(who, `select public.save_organiser_credentials($1, 'individual', 'Test Person', '', $2, $3)`, [ev, phone, `${who}/id.pdf`])
const proof = (who: string, ev: string, ref = 'BK-77', sha = 'same-file') =>
  as(who, `select public.save_venue_proof($1, 'The Roof', 'Venue Manager', '0839999999', $2, $3, $4)`, [ev, ref, `${who}/venue.pdf`, sha])
let ev = '', second = ''

beforeAll(async () => {
  db = new PGlite({ extensions: { citext, pg_trgm, pgcrypto } })
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of Object.keys(id) as (keyof typeof id)[])
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"sv${n}"}') returning id`))[0].id
  await root(`insert into public.staff (user_id, role) values ('${id.admin}', 'admin')`)
  ev = await event(id.host)
}, 180000)

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { ok: boolean }[]
    expect(rows).toHaveLength(4)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('selling tickets', () => {
  it('saves organiser details once and reuses them for the next event', async () => {
    await creds(id.host, ev); await proof(id.host, ev)
    expect(await one(id.host, `public.submit_event_for_sales_review($1)`, [ev])).toBe('submitted')
    second = await event(id.host)
    expect((await one(id.host, `public.seller_checks($1)`, [second])).credential.legal_name).toBe('Test Person')
    await expect(as(id.host, `select public.submit_event_for_sales_review($1)`, [second])).rejects.toThrow(/venue booking/)
    await expect(as(id.other, `select public.seller_checks($1)`, [ev])).rejects.toThrow(/forbidden/)
    await expect(as(id.host, `select * from public.organiser_credentials`)).rejects.toThrow(/permission denied/)
    await expect(proof(id.host, ev)).rejects.toThrow(/locked/)
  })
  it('warns only VYBE when another organiser reuses a venue document, reference or day', async () => {
    const theirs = await event(id.other)
    await creds(id.other, theirs, '0822222222'); await proof(id.other, theirs)
    expect((await one(id.other, `public.seller_checks($1)`, [theirs])).flags).toEqual([])
    const flags = (await one(id.admin, `public.seller_checks($1)`, [theirs])).flags.join(' | ')
    expect(flags).toMatch(/document/); expect(flags).toMatch(/reference/); expect(flags).toMatch(/same day/)
  })
  it('needs a verified organiser to approve, and reviews again when the venue changes', async () => {
    await expect(as(id.admin, `select public.admin_review_event_sales($1, 'approved')`, [ev])).rejects.toThrow(/Verify the organiser/)
    const c = (await one(id.admin, `public.seller_checks($1)`, [ev])).credential.id
    await as(id.admin, `select public.admin_verify_organiser($1, 'verified')`, [c])
    await as(id.admin, `select public.admin_review_event_sales($1, 'approved')`, [ev])
    await as(id.host, `update public.events set venue = 'Somewhere else' where id = $1`, [ev])
    expect((await root(`select sales_review from public.events where id = $1`, [ev]))[0].sales_review).toBe('submitted')
    expect((await one(id.host, `public.seller_checks($1)`, [ev])).venue).toBeNull()
  })
  it('checks again when a verified organiser swaps their details', async () => {
    const third = await event(id.host, 'Third venue')
    await proof(id.host, third, 'BK-99', 'other-file'); await as(id.host, `select public.submit_event_for_sales_review($1)`, [third])
    await as(id.admin, `select public.admin_review_event_sales($1, 'approved')`, [third])
    await as(id.host, `select public.save_organiser_credentials($1, 'individual', 'Someone Else', '', '0821111111', null)`, [third])
    expect((await root(`select sales_review from public.events where id = $1`, [third]))[0].sales_review).toBe('submitted')
    expect((await as(id.admin, `select 1 from public.event_evidence where event_id = $1 and note = 'Seller check: Someone Else'`, [third]))).toHaveLength(1)
  })
  it('keeps the documents from being swept as unused', async () => {
    expect((await root(`select public.media_in_use($1) as v`, [`${id.host}/id.pdf`]))[0].v).toBe(true)
  })
})

