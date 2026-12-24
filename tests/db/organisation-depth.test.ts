import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 114 (publications, availability, behaviour), through the packaged update that production runs.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-122/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { owner: '', editor: '', analyst: '', writer: '', buyer: '', other: '', org: '', art: '', zip: '' }
type Row = Record<string, any>
async function as(uid: string | null, sql: string, params: unknown[] = []) {
  await db.exec(`set role ${uid ? 'authenticated' : 'service_role'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try { return (await db.query<Row>(sql, params)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of ['owner', 'editor', 'analyst', 'writer', 'buyer', 'other'] as const)
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })]))[0].id
  id.org = (await as(id.owner, `insert into public.organizations (name, slug, kind, created_by) values ('Studio', 'studio', 'business', '${id.owner}') returning id`))[0].id
  for (const [who, perms] of [['editor', null], ['analyst', '{insights}'], ['writer', '{content}']] as const)
    await root(`insert into public.organization_members (organization_id, user_id, role, status, permissions) values ($1, $2, 'editor', 'active', $3)`, [id.org, id[who], perms])
}, 120000)

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(6)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

const upload = (who: string, name: string) => root(`insert into public.media_objects (path, owner, bytes, content_type, source, bucket) values ($1, $2, 10, 'image/jpeg', 'upload', 'media') returning path`, [`${who}/r2-${name}.jpg`, who])

describe('publications', () => {
  it('a writer attaches only their own pictures; the approver sees and publishes them as a gallery', async () => {
    const a = (await upload(id.writer, '11111111-1111-4111-8111-111111111111'))[0].path
    const b = (await upload(id.writer, '22222222-2222-4222-8222-222222222222'))[0].path
    const media = JSON.stringify([{ path: a, type: 'image' }, { path: b, type: 'image' }])
    await expect(as(id.editor, `insert into public.org_drafts (organization_id, author, body, media) values ('${id.org}', '${id.editor}', 'x', '${media}')`)).rejects.toThrow(/their own/)
    const d = (await as(id.writer, `insert into public.org_drafts (organization_id, author, body, media, status) values ('${id.org}', '${id.writer}', '', '${media}', 'pending') returning id`))[0].id
    expect((await as(id.owner, `select public.media_visible_many(array['${a}']) v`))).toBeTruthy()
    const post = (await as(id.owner, `select public.publish_org_draft('${d}') p`))[0].p
    expect((await root(`select author, media_path, organization_id from public.posts where id = $1`, [post]))[0]).toMatchObject({ author: id.writer, media_path: a, organization_id: id.org })
    expect(await root(`select sort from public.post_media where post_id = $1 order by sort`, [post])).toHaveLength(2)
  })
  it('scheduling needs publishing access, waits for its time, and then publishes once', async () => {
    const d = (await as(id.writer, `insert into public.org_drafts (organization_id, author, body) values ('${id.org}', '${id.writer}', 'Lineup on Friday') returning id`))[0].id
    await expect(as(id.writer, `select public.schedule_org_draft('${d}', now() + interval '1 hour')`)).rejects.toThrow()
    await as(id.owner, `select public.schedule_org_draft('${d}', now() + interval '1 hour')`)
    await as(id.writer, `update public.org_drafts set body = 'changed' where id = '${d}'`)
    await as(id.writer, `delete from public.org_drafts where id = '${d}'`)
    expect((await root(`select body from public.org_drafts where id = $1`, [d]))[0].body).toBe('Lineup on Friday')
    await as(id.owner, `update public.org_drafts set body = 'Lineup on Friday', status = 'scheduled' where id = '${d}'`)
    expect((await root(`select status, publish_at is not null as timed from public.org_drafts where id = $1`, [d]))[0]).toMatchObject({ status: 'scheduled', timed: true })
    expect((await as(id.owner, `select public.publish_due_org_drafts('${id.org}') n`))[0].n).toBe(0)
    await root(`update public.org_drafts set publish_at = now() - interval '1 minute' where id = $1`, [d])
    expect((await as(id.writer, `select public.publish_due_org_drafts('${id.org}') n`))[0].n).toBe(1)   // whoever opens the page
    await root(`select public.publish_due_drafts()`)
    expect(await root(`select id from public.posts where body = 'Lineup on Friday'`)).toHaveLength(1)
    expect((await as(id.owner, `select public.org_publications('${id.org}') r`))[0].r.length).toBeGreaterThan(1)
    await expect(as(id.buyer, `select public.org_publications('${id.org}')`)).rejects.toThrow()
  })
  it('a schedule whose owner lost publishing access goes back to drafts with the reason', async () => {
    const d = (await as(id.owner, `insert into public.org_drafts (organization_id, author, body) values ('${id.org}', '${id.owner}', 'Never sent') returning id`))[0].id
    await root(`update public.org_drafts set status = 'scheduled', publish_at = now() - interval '1 minute', scheduled_by = $1 where id = $2`, [id.analyst, d])
    await root(`select public.publish_due_drafts()`)
    expect((await root(`select status, publish_error from public.org_drafts where id = $1`, [d]))[0]).toMatchObject({ status: 'draft', publish_error: expect.stringMatching(/publish/) })
  })
})

describe('availability', () => {
  it('a time holds only as many as its places, for orders and requests alike', async () => {
    const l = (await as(id.owner, `insert into public.org_listings (organization_id, kind, title, price_cents, status, created_by) values ('${id.org}', 'reservation', 'Deck table', 0, 'published', '${id.owner}') returning id`))[0].id
    await expect(as(id.writer, `select public.add_org_slots('${l}', now() + interval '2 days', 60, 1, 1)`)).rejects.toThrow()
    expect((await as(id.owner, `select public.add_org_slots('${l}', now() + interval '2 days', 60, 1, 3) n`))[0].n).toBe(3)
    const slots = (await as(id.buyer, `select public.listing_slots('${l}') r`))[0].r
    expect(slots).toHaveLength(3)
    await expect(as(id.buyer, `select public.create_shop_order('${l}', 1, null, 'key-no-slot')`)).rejects.toThrow(/Choose a time/)
    await as(id.buyer, `select public.create_shop_order('${l}', 1, null, 'key-slot-1', '{}', '${slots[0].id}')`)
    await expect(as(id.other, `select public.create_shop_order('${l}', 1, null, 'key-slot-2', '{}', '${slots[0].id}')`)).rejects.toThrow(/full/)
    await expect(as(id.other, `select public.submit_enquiry('${id.org}', 'me too', '${l}', null, '${slots[0].id}')`)).rejects.toThrow()
    const q = (await as(id.other, `select public.submit_enquiry('${id.org}', 'Saturday', '${l}', null, '${slots[1].id}') q`))[0].q
    await as(id.owner, `select public.answer_enquiry('${q}', 'Yes', 'confirmed')`)
    const left = (await as(id.buyer, `select public.listing_slots('${l}') r`))[0].r.map((s: Row) => s.left)
    expect(left).toEqual([0, 0, 1])
    await expect(as(id.owner, `select public.remove_org_slot('${slots[0].id}')`)).rejects.toThrow(/booked/)
    await as(id.owner, `select public.remove_org_slot('${slots[2].id}')`)
    const cal = (await as(id.owner, `select public.org_calendar('${id.org}') r`))[0].r
    expect(cal.map((s: Row) => s.people.length)).toEqual([1, 1])
    await expect(as(id.buyer, `select public.org_calendar('${id.org}')`)).rejects.toThrow()
  })
})

describe('behaviour', () => {
  it('says nothing about fewer than five people, and only totals after that', async () => {
    await as(id.buyer, `select public.record_org_view('${id.org}', null, 'discover')`)
    expect((await as(id.owner, `select public.org_behaviour('${id.org}') r`))[0].r).toEqual({ visitors: 1, enough: false })
    for (const who of [id.other, id.analyst, id.writer, id.editor]) await root(`insert into public.org_views (organization_id, viewer, source) values ($1, $2, 'link') on conflict do nothing`, [id.org, who])
    await root(`update public.profiles set interests = '{Music}'`)
    const r = (await as(id.owner, `select public.org_behaviour('${id.org}', 30, 'Not/AZone') r`))[0].r
    expect(r).toMatchObject({ visitors: 5, enough: true, bought: 1, sources: { discover: 1, link: 4 } })
    expect(r.hours).toHaveLength(24)
    expect(r.weekdays).toHaveLength(7)
    expect(r.interests).toEqual([{ name: 'Music', people: 5 }])
    await expect(as(id.writer, `select public.org_behaviour('${id.org}')`)).rejects.toThrow()
  })
})
