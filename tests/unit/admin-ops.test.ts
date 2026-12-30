import { describe, expect, it } from 'vitest'
import { handleAdminOps, runHealth, runProviders } from '../../supabase/functions/_shared/handlers/adminOps'

const ENV: Record<string, string> = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-secret', SUPABASE_ANON_KEY: 'anon', APP_ORIGIN: 'https://app.test', CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_BILLING_TOKEN: 'cf-token' }
type Call = { url: string; body: any; auth: string }
/** A pretend network. `on` answers by address; everything sent is kept. */
function net(on: (c: Call) => Response | Promise<Response> | undefined, env: Partial<typeof ENV> = {}, drop: string[] = []) {
  const calls: Call[] = []
  const e = { ...ENV, ...env } as Record<string, string>; for (const k of drop) delete e[k]
  const fetch = (async (u: any, i: any = {}) => {
    const c = { url: String(u), body: i.body ? JSON.parse(i.body) : null, auth: new Headers(i.headers).get('authorization') ?? '' }
    calls.push(c); return (await on(c)) ?? Response.json(null)
  }) as typeof globalThis.fetch
  return { calls, deps: { env: e, fetch, now: () => Date.parse('2026-12-15T10:00:00Z') } as any }
}
const rpcs = (calls: Call[], n: string) => calls.filter(c => c.url.endsWith(`/rpc/${n}`)).map(c => c.body)
const post = (body: unknown, auth = '') => new Request('https://f.test', { method: 'POST', headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: JSON.stringify(body) })
const svc = (deps: any) => ({ rpc: (n: string, a: unknown) => deps.fetch(`https://db.test/rest/v1/rpc/${n}`, { method: 'POST', body: JSON.stringify(a) }) }) as any

describe('health checks', () => {
  it('one provider failing never hides the others, and nothing set up is unknown, not down', async () => {
    const { calls, deps } = net(c => { if (c.url.includes('/storage/')) throw new Error('connection refused'); if (c.url.includes('/auth/v1/health')) return new Response('ok'); if (c.url.startsWith('https://app.test')) return new Response('no', { status: 503 }) })
    expect(await runHealth(deps, svc(deps))).toEqual({ auth: 'up', storage: 'down', app: 'down', livekit: 'unknown' })
    expect(rpcs(calls, 'health_put')).toHaveLength(4)
  })
})

describe('providers', () => {
  const billing = (rows: unknown[]) => (c: Call) => {
    if (c.url.endsWith('/provider_sync_due')) return Response.json(['cloudflare_workers', 'cloudflare_r2', 'cloudflare_ai'])
    if (c.url.includes('/billable-usage')) return Response.json({ result: rows })
    if (c.url.endsWith('/graphql')) return Response.json(c.body.query.includes('workersInvocations') ? { data: { viewer: { accounts: [{ w: [{ sum: { requests: 40, errors: 1 } }, { sum: { requests: 2, errors: 0 } }] }] } } } : { data: null, errors: [{ message: 'R2 is not readable with this token' }] })
  }
  it('without a token nothing is asked and nothing is stored, so no false zero', async () => {
    const { calls, deps } = net(billing([]), {}, ['CLOUDFLARE_BILLING_TOKEN'])
    expect(await runProviders(deps, svc(deps))).toEqual({ cloudflare_workers: 'not connected', cloudflare_r2: 'not connected', cloudflare_ai: 'not connected' })
    expect(rpcs(calls, 'provider_sync_store')).toEqual([]); expect(calls.some(c => c.url.includes('cloudflare.com'))).toBe(false)
  })
  it('puts each charge on its own provider, adds up use, and keeps one failure apart', async () => {
    const { calls, deps } = net(billing([{ ServiceName: 'Workers AI', BilledCost: 1.2, BillingCurrency: 'USD' }, { ServiceName: 'Workers AI', BilledCost: 0.3, BillingCurrency: 'USD' }, { ServiceName: 'Workers Paid', BilledCost: 5, BillingCurrency: 'USD' }, { ServiceName: 'Broken', BilledCost: 'x' }]))
    const out = await runProviders(deps, svc(deps)), stored = Object.fromEntries(rpcs(calls, 'provider_sync_store').map(b => [b.p_provider, b]))
    expect(out).toMatchObject({ cloudflare_workers: 'ok', cloudflare_ai: 'ok', cloudflare_r2: 'R2 is not readable with this token' })
    expect(stored.cloudflare_ai.p_costs).toEqual([{ service: 'Workers AI', from: '2026-12-01', to: '2026-12-15', amount: 1.5, currency: 'USD' }])
    expect(stored.cloudflare_workers.p_costs[0].amount).toBe(5)
    expect(stored.cloudflare_workers.p_usage).toContainEqual({ metric: 'requests', day: '2026-12-15', qty: 42, unit: 'requests' })
    expect(stored.cloudflare_r2).toMatchObject({ p_ok: false }); expect(stored.cloudflare_r2.p_usage).toBeUndefined()
  })
})

describe('who may call it', () => {
  const as = (can: boolean) => (c: Call) => c.url.includes('/auth/v1/user') ? Response.json({ id: 'u1', email: 'x@y.co' }) : c.url.endsWith('/admin_can') ? Response.json(can) : c.url.endsWith('/ops_worker_ok') ? Response.json(false) : c.url.endsWith('/provider_sync_due') ? Response.json([]) : undefined
  it('the scheduler needs its key', async () => {
    const { deps } = net(as(true)); expect((await handleAdminOps(post({ task: 'health' }, 'x'.repeat(40)), deps)).status).toBe(403); expect((await handleAdminOps(post({ task: 'providers' }), deps)).status).toBe(403)
  })
  it('an administrator needs the permission, which the database decides', async () => {
    const no = net(as(false)); expect((await handleAdminOps(post({ task: 'run', what: 'health' }, 'jwt'), no.deps)).status).toBe(403)
    expect(rpcs(no.calls, 'admin_can')).toEqual([{ p_permission: 'infra.manage' }]); expect(rpcs(no.calls, 'health_put')).toEqual([])
    expect(no.calls.find(c => c.url.endsWith('/admin_can'))!.auth).toBe('Bearer jwt')
    const yes = net(as(true)); expect((await handleAdminOps(post({ task: 'run', what: 'providers' }, 'jwt'), yes.deps)).status).toBe(200); expect(rpcs(yes.calls, 'admin_can')).toEqual([{ p_permission: 'costs.manage' }])
  })
  it('a recovery link is refused by the database first, and never shows the address', async () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const no = net(c => c.url.endsWith('/admin_recovery_begin') ? Response.json({ message: 'You don’t have permission for this.' }, { status: 403 }) : as(false)(c))
    expect((await handleAdminOps(post({ task: 'recover', user_id: id, reason: 'x' }, 'jwt'), no.deps)).status).toBe(403); expect(no.calls.some(c => c.url.includes('/recover?'))).toBe(false)
    const yes = net(c => c.url.endsWith('/recovery_address') ? Response.json('secret@person.co') : c.url.includes('/recover?') ? new Response('{}') : as(true)(c))
    const r = await handleAdminOps(post({ task: 'recover', user_id: id, reason: 'Lost phone' }, 'jwt'), yes.deps)
    expect(r.status).toBe(200); expect(await r.text()).not.toContain('secret@person.co'); expect(yes.calls.find(c => c.url.includes('/recover?'))!.url).toContain(encodeURIComponent('https://app.test/reset'))
  })
})
