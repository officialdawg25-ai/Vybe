import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 113 (organisation workspace and storefront), through the packaged update that production runs.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-121/run-me.sql', import.meta.url), 'utf8')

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
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql') && f < '20270209').sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of ['owner', 'editor', 'analyst', 'writer', 'buyer', 'other'] as const)
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })]))[0].id
  id.org = (await as(id.owner, `insert into public.organizations (name, slug, kind, created_by) values ('Studio', 'studio', 'business', '${id.owner}') returning id`))[0].id
  for (const [who, perms] of [['editor', null], ['analyst', '{insights}'], ['writer', '{content}']] as const)
    await root(`insert into public.organization_members (organization_id, user_id, role, status, permissions) values ($1, $2, 'editor', 'active', $3)`, [id.org, id[who], perms])
}, 120000)

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const out = await db.exec(update)
    const rows = out.at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(6)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('team access is enforced by the database', () => {
  const post = (who: string) => as(who, `insert into public.posts (author, body, visibility, organization_id) values ('${who}', 'hi', 'public', '${id.org}')`)
  it('a legacy editor still publishes; an analyst and a writer cannot', async () => {
    await post(id.editor)
    await expect(post(id.analyst)).rejects.toThrow()
    await expect(post(id.writer)).rejects.toThrow()
  })
  it('a writer drafts, and someone with publishing access approves', async () => {
    const d = (await as(id.writer, `insert into public.org_drafts (organization_id, author, body, status) values ('${id.org}', '${id.writer}', 'Launch', 'pending') returning id`))[0].id
    await expect(as(id.writer, `select public.publish_org_draft('${d}')`)).rejects.toThrow()
    await as(id.owner, `select public.publish_org_draft('${d}')`)
    expect(await root(`select body from public.posts where organization_id = $1 and body = 'Launch'`, [id.org])).toHaveLength(1)
  })
  it('nobody widens their own access, and only owners or admins change others', async () => {
    await expect(as(id.writer, `update public.organization_members set permissions = '{finance}' where user_id = '${id.writer}'`)).rejects.toThrow()
    await expect(as(id.writer, `select public.set_org_member_permissions('${id.org}', '${id.analyst}', '{publish}')`)).rejects.toThrow()
    await as(id.owner, `select public.set_org_member_permissions('${id.org}', '${id.analyst}', '{insights}')`)
  })
})

describe('listings, orders and money', () => {
  const file = (who: string) => `${who}/r2-11111111-1111-4111-8111-111111111111.zip`
  it('drafts are private, publishing makes them visible, and pictures must be your own', async () => {
    id.art = (await as(id.owner, `insert into public.org_listings (organization_id, kind, title, price_cents, stock, images, created_by) values ('${id.org}', 'artwork', 'Blue study', 10000, 1, array['${id.owner}/a.jpg'], '${id.owner}') returning id`))[0].id
    expect(await as(id.buyer, `select id from public.org_listings`)).toHaveLength(0)
    await expect(as(id.owner, `update public.org_listings set images = array['${id.buyer}/private.jpg'] where id = '${id.art}'`)).rejects.toThrow()
    await as(id.owner, `update public.org_listings set status = 'published' where id = '${id.art}'`)
    expect(await as(id.buyer, `select id from public.org_listings`)).toHaveLength(1)
    expect(await as(id.buyer, `select public.media_visible_many(array['${id.owner}/a.jpg']) p`)).toHaveLength(1)
    await expect(as(id.analyst, `insert into public.org_listings (organization_id, kind, title, created_by) values ('${id.org}', 'service', 'Nope', '${id.analyst}')`)).rejects.toThrow()
  })
  it('paid checkout is closed until staff switch it on', async () => {
    await expect(as(id.buyer, `select public.create_shop_order('${id.art}', 1, 'payfast', 'idem-0001', '{"name":"B","address":"1 Road"}')`)).rejects.toThrow(/isn’t open/)
  })
  it('a sale is ledgered once, holds stock, and is payable only after it is received', async () => {
    await root(`update public.platform_config set shop_checkout_enabled = true, settlement_hold_days = 0`)
    const o = (await as(id.buyer, `select public.create_shop_order('${id.art}', 1, 'payfast', 'idem-0002', '{"name":"B","address":"1 Road"}') r`))[0].r
    expect(o.total_cents).toBeGreaterThan(10000)
    await expect(as(id.other, `select public.create_shop_order('${id.art}', 1, 'payfast', 'idem-0003', '{"name":"C","address":"2 Road"}')`)).rejects.toThrow(/Sold out/)
    await expect(as(id.buyer, `select public.fulfill_shop_order('${o.id}', 'payfast', 'x', ${o.total_cents})`)).rejects.toThrow()
    await expect(as(null, `select public.fulfill_shop_order('${o.id}', 'payfast', 'x', 1)`)).rejects.toThrow(/amount/)
    await as(null, `select public.fulfill_shop_order('${o.id}', 'payfast', 'x', ${o.total_cents})`)
    await as(null, `select public.fulfill_shop_order('${o.id}', 'payfast', 'x', ${o.total_cents})`)
    expect(await root(`select amount_cents from public.ledger_entries where shop_order_id = $1`, [o.id])).toEqual([{ amount_cents: 10000 }])
    const bal = async () => (await as(id.owner, `select public.payout_balance('${id.org}') b`))[0].b
    expect((await bal()).available_cents).toBe(0)
    await expect(as(id.other, `select public.shop_confirm_received('${o.id}')`)).rejects.toThrow()
    await as(id.owner, `select public.shop_set_fulfilment('${o.id}', 'shipped')`)
    await as(id.buyer, `select public.shop_confirm_received('${o.id}')`)
    expect((await bal()).available_cents).toBe(10000)
    expect(await as(id.other, `select id from public.shop_orders`)).toHaveLength(0)
  })
  it('a sold file opens for its buyer and the seller only, and nobody can sell someone else’s file', async () => {
    id.zip = (await as(id.owner, `insert into public.org_listings (organization_id, kind, title, price_cents, status, created_by) values ('${id.org}', 'digital', 'Pack', 0, 'published', '${id.owner}') returning id`))[0].id
    await expect(as(id.owner, `insert into public.org_listing_files (listing_id, path, name) values ('${id.zip}', '${file(id.other)}', 'theirs.zip')`)).rejects.toThrow()
    await as(id.owner, `insert into public.org_listing_files (listing_id, path, name) values ('${id.zip}', '${file(id.owner)}', 'pack.zip')`)
    const can = async (who: string) => (await as(who, `select public.attachment_visible('${file(id.owner)}') v`))[0].v
    expect(await can(id.buyer)).toBe(false)
    await as(id.buyer, `select public.create_shop_order('${id.zip}', 1, null, 'idem-0004')`)
    expect(await can(id.buyer)).toBe(true)
    expect(await can(id.other)).toBe(false)
  })
})

describe('customers and insights', () => {
  it('an enquiry reaches the team, gets one answer and is private', async () => {
    const e = (await as(id.other, `select public.submit_enquiry('${id.org}', 'Do you take commissions?') id`))[0].id
    await expect(as(id.buyer, `select public.answer_enquiry('${e}', 'no', 'answered')`)).rejects.toThrow()
    await as(id.owner, `select public.answer_enquiry('${e}', 'Yes', 'answered')`)
    expect(await as(id.other, `select reply from public.org_enquiries`)).toEqual([{ reply: 'Yes' }])
    expect(await as(id.buyer, `select id from public.org_enquiries`)).toHaveLength(0)
  })
  it('views count once a day; money is shown only with finance access', async () => {
    await as(id.other, `select public.record_org_view('${id.org}')`)
    await as(id.other, `select public.record_org_view('${id.org}')`)
    const a = (await as(id.analyst, `select public.org_insights('${id.org}') r`))[0].r
    expect(a.page_views).toBe(1)
    expect(a.sales_cents).toBeUndefined()
    expect((await as(id.owner, `select public.org_insights('${id.org}') r`))[0].r.sales_cents).toBe(10000)
    await expect(as(id.writer, `select public.org_insights('${id.org}')`)).rejects.toThrow()
    expect((await as(id.owner, `select public.org_attention('${id.org}') r`))[0].r.enquiries_open).toBe(0)
    expect((await as(id.owner, `select public.org_recent('${id.org}') r`))[0].r.length).toBeGreaterThan(0)
  })
  it('a member can switch order and enquiry notices off', async () => {
    await as(id.owner, `select public.set_org_notif_prefs('${id.org}', '{"orders": false, "enquiries": false}')`)
  })
  it('a reported listing can be taken down by staff and the team cannot put it back', async () => {
    const l = (await as(id.owner, `select id from public.org_listings where status = 'published' limit 1`))[0].id
    await as(id.other, `insert into public.reports (reporter, entity_type, entity_id, reason) values ('${id.other}', 'listing', '${l}', 'Spam or scam')`)
    const rid = (await root(`select id from public.reports where entity_id = $1`, [l]))[0].id
    await expect(as(id.other, `select public.staff_remove_content('${rid}')`)).rejects.toThrow()
    await root(`insert into public.staff (user_id, role) values ($1, 'moderator')`, [id.analyst])
    await as(id.analyst, `select public.staff_remove_content('${rid}')`)
    await expect(as(id.owner, `update public.org_listings set removed_at = null where id = '${l}'`)).rejects.toThrow()
    expect(await as(id.other, `select id from public.org_listings where id = '${l}'`)).toHaveLength(0)
  })
})
