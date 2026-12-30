import { describe, expect, it, vi } from 'vitest'
import { guard, json } from '../../supabase/functions/_shared/http'
const { rpc, auth } = vi.hoisted(() => ({ rpc: vi.fn(() => Promise.resolve({})), auth: { session: {} as object | null } }))
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc, auth: { getSession: () => Promise.resolve({ data: { session: auth.session } }) } } }))
import { placeOf, reportError } from '../../src/lib/errorReport'

const deps = (f: any) => ({ env: { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }, fetch: f }) as any
describe('server functions', () => {
  it('a crash is recorded and still answered, without its details', async () => {
    const sent: any[] = [], r = await guard('maps', deps(async (u: string, i: any) => { sent.push([u, JSON.parse(i.body)]); return new Response('') }), async () => { throw new Error('secret detail') })
    expect(r.status).toBe(500); expect(await r.text()).not.toContain('secret detail'); expect(sent[0][0]).toContain('/rpc/report_function_error'); expect(sent[0][1]).toMatchObject({ p_name: 'maps', p_message: 'secret detail' })
  })
  it('a normal answer passes through untouched, and a failing report never hides the answer', async () => {
    const f = vi.fn(); expect((await guard('x', deps(f), async () => json({ ok: 1 }, 409))).status).toBe(409); expect(f).not.toHaveBeenCalled()
    expect((await guard('x', deps(async () => { throw new Error('down') }), async () => { throw new Error('a') })).status).toBe(500)
  })
})
describe('the app', () => {
  const flush = () => new Promise(r => setTimeout(r, 5))
  it('leaves names and ids out of the screen', () => { expect(placeOf('/app/u/ann')).toBe('/app/-'); expect(placeOf('/app/messages/123-abc')).toBe('/app/messages'); expect(placeOf('/')).toBe('/') })
  it('sends each error once, skips lost connections, and nothing when signed out', async () => {
    vi.stubGlobal('__BUILD_ID__', 'b1'); vi.stubGlobal('location', { pathname: '/app/reels' })
    reportError(new TypeError('x is undefined')); reportError(new TypeError('x is undefined')); reportError(new TypeError('Failed to fetch')); await flush()
    expect(rpc).toHaveBeenCalledTimes(1); expect(rpc).toHaveBeenCalledWith('report_app_error', expect.objectContaining({ p_place: '/app/reels', p_message: 'TypeError: x is undefined' }))
    auth.session = null; reportError(new Error('another')); await flush(); expect(rpc).toHaveBeenCalledTimes(1); vi.unstubAllGlobals()
  })
})
