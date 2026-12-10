import { describe, expect, it } from 'vitest'
import { handlePayStart, handlePayfastItn } from '../../supabase/functions/_shared/handlers/pay.ts'
import { payfastSignature } from '../../supabase/functions/_shared/payments.ts'
import type { Deps, Env } from '../../supabase/functions/_shared/http.ts'

const BID = '9a1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a6b', UID = 'aaaaaaaa-0000-4000-8000-000000000001'
const ENV: Env = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key', SUPABASE_ANON_KEY: 'anon', APP_ORIGIN: 'https://vybe.test', PAYFAST_MERCHANT_ID: '10000100', PAYFAST_MERCHANT_KEY: 'mk', PAYFAST_PASSPHRASE: 'pass', PAYFAST_SANDBOX: '1', OZOW_SITE_CODE: 'TST', OZOW_PRIVATE_KEY: 'priv', OZOW_IS_TEST: '1' }
const FUTURE = new Date(Date.now() + 3600_000).toISOString()
const bookingOrder = (o: Record<string, unknown> = {}) => ({ id: BID, buyer: UID, status: 'pending', provider: 'payfast', total_cents: 549945, expires_at: FUTURE, ...o })

function fake(order = bookingOrder()) {
  const calls: { url: string; method: string; body: string }[] = []
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), body = typeof init.body === 'string' ? init.body : ''
    calls.push({ url, method: init.method ?? 'GET', body })
    const ok = (b: unknown, s = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', ...h } })
    if (url.endsWith('/auth/v1/user')) return ok({ id: UID, email: 'a@b.co', user_metadata: { username: 'alice' } })
    if (url.includes('/rest/v1/rpc/')) return ok(null)
    if ((url.includes('/rest/v1/orders') || url.includes('/rest/v1/badge_orders') || url.includes('/rest/v1/sponsor_orders')) && (init.method ?? 'GET') === 'GET') return ok([])      // not a ticket, badge or boost order
    if (url.includes('/rest/v1/artist_booking_orders') && (init.method ?? 'GET') === 'GET') return url.includes('ip_hash=') ? ok([], 200, { 'content-range': '*/0' }) : ok([order])
    if (url.includes('/rest/v1/')) return ok([])
    if (url.includes('/query/validate')) return new Response('VALID')
    return ok({}, 404)
  }) as typeof fetch
  return { calls, deps: { env: ENV, fetch: f } as Deps, rpc: (n: string) => calls.filter(c => c.url.endsWith(`/rpc/${n}`)).map(c => JSON.parse(c.body || '{}')) }
}
const post = (b: unknown, h: Record<string, string> = {}) => new Request('https://fn/x', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) })
const itn = (f: ReturnType<typeof fake>, over: Record<string, string> = {}) => {
  const fields: [string, string][] = Object.entries({ m_payment_id: BID, pf_payment_id: '777', payment_status: 'COMPLETE', amount_gross: '5499.45', payment_method: 'cc', merchant_id: '10000100', ...over })
  fields.push(['signature', payfastSignature(fields, 'pass')])
  return handlePayfastItn(new Request('https://fn/itn', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }), f.deps)
}

describe('artist booking payments reuse the PayFast functions', () => {
  it('pay-start signs a PayFast form titled "VYBE artist booking" for the stored amount (deposit + its 10 % share) and returns to Bookings', async () => {
    const r = await handlePayStart(post({ order_id: BID }, { authorization: 'Bearer tok' }), fake().deps)
    const c = await r.json() as { fields: Record<string, string> }
    expect(r.status).toBe(200); expect(c.fields.item_name).toBe('VYBE artist booking'); expect(c.fields.amount).toBe('5499.45')
    expect(c.fields.return_url).toBe(`https://vybe.test/app/artist-bookings?order=${BID}`); expect(c.fields.cancel_url).toContain('cancelled=1')
  })
  it('pay-start refuses someone else’s booking order and never touches ticket-only checks', async () => {
    const f = fake(bookingOrder({ buyer: 'bbbbbbbb-0000-4000-8000-000000000002' }))
    expect((await handlePayStart(post({ order_id: BID }, { authorization: 'Bearer tok' }), f.deps)).status).toBe(404)
    const ok = fake(); await handlePayStart(post({ order_id: BID }, { authorization: 'Bearer tok' }), ok.deps)
    expect(ok.calls.some(c => c.url.includes('/rest/v1/events'))).toBe(false)
  })
  it('the per-network attempt limit counts booking orders in their own table', async () => {
    const f = fake(); await handlePayStart(post({ order_id: BID }, { authorization: 'Bearer tok', 'x-forwarded-for': '1.2.3.4' }), f.deps)
    expect(f.calls.some(c => c.url.includes('/rest/v1/artist_booking_orders?ip_hash='))).toBe(true)
  })
  it('a validated, correctly priced PayFast notification fulfils the booking order only', async () => {
    const f = fake(); const r = await itn(f)
    expect(r.status).toBe(200)
    expect(f.rpc('fulfill_artist_booking_order')).toEqual([{ p_order: BID, p_provider: 'payfast', p_ref: '777', p_amount_cents: 549945 }])
    for (const n of ['fulfill_order', 'fulfill_badge_order', 'fulfill_sponsor_order']) expect(f.rpc(n)).toHaveLength(0)
    expect(f.rpc('record_processing_fee')).toHaveLength(0)                         // processing fees are booked for tickets only
  })
  it('a wrong amount never secures a booking payment', async () => {
    const f = fake(); const r = await itn(f, { amount_gross: '5000.00' })
    expect(r.status).toBe(400); expect(f.rpc('fulfill_artist_booking_order')).toHaveLength(0)
  })
  it('a cancelled or failed PayFast payment closes the booking order', async () => {
    const f = fake(); await itn(f, { payment_status: 'CANCELLED' })
    expect(f.rpc('close_artist_booking_order')).toEqual([{ p_order: BID, p_status: 'cancelled' }])
  })
})
