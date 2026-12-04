import { describe, expect, it } from 'vitest'
import { handlePayStart, handlePayfastItn } from '../../supabase/functions/_shared/handlers/pay.ts'
import { payfastSignature } from '../../supabase/functions/_shared/payments.ts'
import type { Deps, Env } from '../../supabase/functions/_shared/http.ts'

const OID = '7b1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a6b', BID = '5c1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a6b', UID = 'aaaaaaaa-0000-4000-8000-000000000001'
const ENV: Env = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key', SUPABASE_ANON_KEY: 'anon', APP_ORIGIN: 'https://vybe.test', PAYFAST_MERCHANT_ID: '10000100', PAYFAST_MERCHANT_KEY: 'mk', PAYFAST_PASSPHRASE: 'pass', PAYFAST_SANDBOX: '1' }
const FUTURE = new Date(Date.now() + 3600_000).toISOString()
const order = (o: Record<string, unknown> = {}) => ({ id: OID, buyer: UID, status: 'pending', provider: 'payfast', total_cents: 5000, expires_at: FUTURE, stream_id: BID, ...o })

function fake(o = order(), streamStatus = 'scheduled') {
  const calls: { url: string; method: string; body: string }[] = []
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), body = typeof init.body === 'string' ? init.body : '', m = init.method ?? 'GET'
    calls.push({ url, method: m, body })
    const ok = (b: unknown, s = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', ...h } })
    if (url.endsWith('/auth/v1/user')) return ok({ id: UID, email: 'a@b.co', user_metadata: { username: 'alice' } })
    if (url.includes('/rest/v1/rpc/')) return ok(null)
    if (url.includes('/rest/v1/booking_orders') && m === 'GET') return ok([])
    if (url.includes('/rest/v1/stage_orders') && m === 'GET') return url.includes('ip_hash=') ? ok([], 200, { 'content-range': '*/0' }) : ok([o])
    if (url.includes('/rest/v1/live_streams') && m === 'GET') return ok([{ status: streamStatus }])
    if (url.includes('/rest/v1/') && m === 'GET') return ok([])                 // not a ticket, badge or boost order
    if (url.includes('/rest/v1/')) return ok(null, 204)
    if (url.includes('/query/validate')) return new Response('VALID')
    return ok({}, 404)
  }) as typeof fetch
  return { calls, deps: { env: ENV, fetch: f } as Deps, rpc: (n: string) => calls.filter(c => c.url.endsWith(`/rpc/${n}`)).map(c => JSON.parse(c.body || '{}')) }
}
const post = (b: unknown) => new Request('https://fn/x', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok' }, body: JSON.stringify(b) })
const itn = (f: ReturnType<typeof fake>, over: Record<string, string> = {}) => {
  const fields: [string, string][] = Object.entries({ m_payment_id: OID, pf_payment_id: '888', payment_status: 'COMPLETE', amount_gross: '50.00', payment_method: 'cc', merchant_id: '10000100', ...over })
  fields.push(['signature', payfastSignature(fields, 'pass')])
  return handlePayfastItn(new Request('https://fn/itn', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }), f.deps)
}

describe('VYBE STAGE pass payments reuse the payment functions', () => {
  it('pay-start signs a PayFast form for the stored price that returns to the stage', async () => {
    const r = await handlePayStart(post({ order_id: OID }), fake().deps)
    const c = await r.json() as { fields: Record<string, string> }
    expect(r.status).toBe(200); expect(c.fields.item_name).toBe('VYBE STAGE pass'); expect(c.fields.amount).toBe('50.00')
    expect(c.fields.return_url).toBe(`https://vybe.test/app/stage/${BID}?order=${OID}`)
  })
  it('pay-start refuses a stage that is over, and other people’s orders', async () => {
    expect((await handlePayStart(post({ order_id: OID }), fake(order(), 'ended').deps)).status).toBe(409)
    expect((await handlePayStart(post({ order_id: OID }), fake(order({ buyer: 'bbbbbbbb-0000-4000-8000-000000000002' })).deps)).status).toBe(404)
  })
  it('only a validated, correctly priced notification fulfils the stage order', async () => {
    const f = fake(); expect((await itn(f)).status).toBe(200)
    expect(f.rpc('fulfill_stage_order')).toEqual([{ p_order: OID, p_provider: 'payfast', p_ref: '888', p_amount_cents: 5000 }])
    expect(f.rpc('fulfill_order')).toHaveLength(0)
    const bad = fake(); expect((await itn(bad, { amount_gross: '5.00' })).status).toBe(400); expect(bad.rpc('fulfill_stage_order')).toHaveLength(0)
    const c = fake(); await itn(c, { payment_status: 'FAILED' }); expect(c.rpc('close_stage_order')).toEqual([{ p_order: OID, p_status: 'failed' }])
  })
})
