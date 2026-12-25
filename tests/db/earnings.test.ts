import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 116 (update 124): sellers see what was sold, VYBE's fee and their share; admins see VYBE's revenue by product.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-124/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { admin: '', host: '', buyer: '', other: '' }
let ev = '', tt = ''
type Row = Record<string, any>
async function as(uid: string | null, sql: string, params: unknown[] = []) {
  await db.exec(`set role ${uid ? 'authenticated' : 'service_role'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try { return (await db.query<Row>(sql, params)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string, params: unknown[] = []) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql, params)).rows }
const buy = async (qty: number) => {
  const o = (await as(id.buyer, `select public.create_order($1, $2::jsonb, 'payfast', $3) as o`, [ev, JSON.stringify([{ ticket_type_id: tt, qty }]), crypto.randomUUID()]))[0].o
  await root(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, 'pf-' + crypto.randomUUID(), o.total_cents])
  return o
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of ['admin', 'host', 'buyer', 'other'] as const)
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"e${n}"}') returning id`))[0].id
  await root(`insert into public.staff (user_id, role) values ('${id.admin}', 'admin')`)
  ev = (await as(id.host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Earnings gig', now() + interval '10 days', 'UTC', 'public') returning id`))[0].id
  tt = (await as(id.host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 5000, 100, 10) returning id`, [ev]))[0].id
  await root(`update public.events set sales_review = 'approved' where id = $1`, [ev])   // VYBE reviewed the event
}, 180000)

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(3)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('seller earnings', () => {
  it('shows what buyers paid, VYBE’s fee and the seller’s share, which is what the balance pays out', async () => {
    await buy(3); await buy(2)                                     // 5 tickets × R50 = R250
    const e = (await as(id.host, `select public.payout_earnings() e`))[0].e
    const b = (await as(id.host, `select public.payout_balance() b`))[0].b
    expect(e.gross_cents).toBe(25000)
    expect(e.fee_cents).toBe(1250)                                 // the platform's 5 % organiser commission
    expect(e.net_cents).toBe(23750)
    expect(e.net_cents).toBe(Number(b.gross_sales_cents))          // the old "Total sales" card was already after the fee
    expect(e.tickets_sold).toBe(5)
    expect(e.by_event).toHaveLength(1)
    expect(e.by_event[0]).toMatchObject({ title: 'Earnings gig', orders: 2, tickets: 5, gross_cents: 25000, fee_cents: 1250, net_cents: 23750, min_bps: 500, max_bps: 500 })
    expect(e.by_source).toEqual([{ source: 'tickets', sales: 2, gross_cents: 25000, fee_cents: 1250, net_cents: 23750 }])
  })
  it('nobody else can read a seller’s earnings', async () => {
    expect((await as(id.other, `select public.payout_earnings() e`))[0].e.gross_cents).toBe(0)   // their own, which is empty
    await expect(as(null, `set role anon; select public.payout_earnings()`)).rejects.toThrow()
  })
})

describe('VYBE revenue by product', () => {
  it('admins see the commission VYBE kept, and it matches the seller’s view', async () => {
    const r = (await as(id.admin, `select public.admin_revenue_by_source(now() - interval '1 day', now() + interval '1 minute') r`))[0].r
    const t = r.find((x: Row) => x.source === 'tickets')
    expect(t).toMatchObject({ sales: 2, collected_cents: 25000, to_sellers_cents: 23750 })
    expect(Number(t.commission_cents) + 0).toBeLessThanOrEqual(1250)   // ex VAT when VYBE is VAT registered
    expect(Number(t.kept_cents)).toBe(Number(t.commission_cents) + Number(t.buyer_fee_cents))
  })
  it('is refused to everyone else', async () => {
    await expect(as(id.host, `select public.admin_revenue_by_source()`)).rejects.toThrow(/forbidden/)
  })
})
