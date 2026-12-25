import { describe, expect, it } from 'vitest'
import { handleBroadcast, inputState, outputUrl } from '../../supabase/functions/_shared/handlers/broadcast.ts'
import type { Deps } from '../../supabase/functions/_shared/http.ts'

const BID = '11111111-1111-4111-8111-111111111111', EID = '22222222-2222-4222-8222-222222222222', OUT = '33333333-3333-4333-8333-333333333333'
const INPUT = 'a'.repeat(32), INPUT2 = 'c'.repeat(32), VID = 'b'.repeat(32), CFOUT = 'd'.repeat(32)
const NOW = Date.parse('2026-12-25T18:00:00Z')
const ENV = { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_STREAM_API_TOKEN: 'cf-secret-token' }
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const JWK = btoa(JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey)))
const ORIGIN = 'https://customer-abc123.cloudflarestream.com'

interface W { manager?: boolean; status?: string; input?: string | null; connected?: boolean; claim?: boolean; play?: unknown; playErr?: string; record?: boolean; scheduledEnd?: string; cfDown?: boolean; outputs?: number }
function world(w: W = {}) {
  const calls: { url: string; method: string; auth?: string; body?: any }[] = []
  let input = w.input === undefined ? INPUT : w.input
  const f = (async (u: RequestInfo | URL, init: RequestInit = {}) => {
    const url = decodeURIComponent(String(u)), h = (init.headers ?? {}) as Record<string, string>, method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, auth: h.authorization, body })
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.endsWith('/auth/v1/user')) return h.authorization === 'Bearer good' ? j({ id: 'u1' }) : j({}, 401)
    if (url.includes('/rest/v1/event_broadcasts?select=')) return j([{ id: BID, event_id: EID, title: 'Main stage', status: w.status ?? 'ready', record: w.record ?? true, replay_days: 7, scheduled_end: w.scheduledEnd ?? null, went_live_at: null }])
    if (url.includes('/rest/v1/event_broadcasts?id=eq.') && method === 'PATCH') return j(w.claim === false ? [] : [{ id: BID }])
    if (url.includes('/rpc/can_manage_event')) return j(Boolean(w.manager))
    if (url.includes('/rpc/broadcast_input_of')) return j(input)
    if (url.includes('/rpc/broadcast_attach_input')) { input = body.p_input; return j(null) }
    if (url.includes('/rpc/broadcast_set_state')) return j(body.p_end ? 'ended' : body.p_connected ? 'live' : 'interrupted')
    if (url.includes('/rpc/broadcast_add_recording')) return j(null)
    if (url.includes('/rpc/broadcast_play_start')) return w.playErr ? j({ message: w.playErr }, 403) : j(w.play)
    if (url.includes('/rest/v1/stream_signing_key')) return j([{ key_id: 'kid-1', jwk: JWK }])
    if (url.includes('/rest/v1/stream_videos')) return j([{ hls_url: `${ORIGIN}/x/manifest/video.m3u8` }])
    if (url.includes('/rest/v1/broadcast_outputs')) {
      if (method === 'POST') return j([{ id: OUT, label: body.label, url_host: body.url_host, enabled: true }], 201)
      if (method === 'GET' && url.includes('select=id&')) return j(Array.from({ length: w.outputs ?? 0 }, () => ({ id: OUT })))
      if (method === 'GET' && url.includes('cf_output_id')) return j([{ id: OUT, cf_output_id: CFOUT }])
      return j([])
    }
    if (url.startsWith('https://api.cloudflare.com/')) {
      if (h.authorization !== `Bearer ${ENV.CLOUDFLARE_STREAM_API_TOKEN}`) return j({ success: false }, 401)
      if (w.cfDown) return j({ success: false, errors: [{ message: 'down' }] }, 500)
      if (url.endsWith('/live_inputs') && method === 'POST') return j({ success: true, result: { uid: INPUT2, rtmps: { url: 'rtmps://live.cloudflare.com:443/live/', streamKey: 'KEY-NEW' }, srt: { url: 'srt://live.cloudflare.com:778', streamId: 'SID', passphrase: 'PASS' } } })
      if (url.endsWith('/videos')) return j({ success: true, result: [{ uid: VID, duration: 3600.4, readyToStream: true }] })
      if (url.endsWith('/outputs') && method === 'POST') return j({ success: true, result: { uid: CFOUT } })
      if (/\/live_inputs\/[0-9a-f]{32}$/.test(url) && method === 'GET') return j({ success: true, result: { uid: input, rtmps: { url: 'rtmps://live.cloudflare.com:443/live/', streamKey: 'KEY-1' }, srt: { url: 'srt://live.cloudflare.com:778', streamId: 'SID1', passphrase: 'P1' }, status: w.connected ? { current: { state: 'connected' } } : null } })
      return j({ success: true, result: {} })
    }
    return j({}, 404)
  }) as typeof fetch
  return { calls, deps: { env: ENV, fetch: f, now: () => NOW } as Deps, cfCalls: () => calls.filter(c => c.url.startsWith('https://api.cloudflare.com/')) }
}
const req = (body: unknown, token = 'good') => new Request('https://fn/broadcast', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const call = async (w: ReturnType<typeof world>, body: unknown, token?: string) => { const r = await handleBroadcast(req(body, token), w.deps); return { status: r.status, body: (await r.json()) as any } }

describe('broadcast function: basics', () => {
  it('needs a signed-in member, a known operation and a broadcast', async () => {
    expect((await call(world(), { op: 'state', broadcast: BID }, 'bad')).status).toBe(401)
    expect((await call(world(), { op: 'drop' })).status).toBe(400)
    expect((await call(world(), { op: 'state', broadcast: 'not-a-uuid' })).status).toBe(400)
    expect((await call(world(), { op: 'status' })).body).toEqual({ configured: true })
  })
  it('says honestly when Cloudflare is not configured and calls nothing', async () => {
    const w = world(); w.deps.env = { ...ENV, CLOUDFLARE_STREAM_API_TOKEN: undefined }
    expect((await call(w, { op: 'status' })).body).toEqual({ configured: false })
    const r = await call(w, { op: 'setup', broadcast: BID })
    expect(r.status).toBe(503); expect(w.cfCalls()).toHaveLength(0)
  })
  it('reads connection state from either shape Cloudflare uses', () => {
    expect(inputState({ status: { current: { state: 'connected' } } })).toBe('connected')
    expect(inputState({ status: { state: 'reconnecting' } })).toBe('reconnecting')
    expect(inputState({ status: null })).toBeNull()
  })
  it('accepts only RTMP(S)/SRT destinations on public host names', () => {
    expect(outputUrl('rtmps://a.rtmps.youtube.com/live2')?.hostname).toBe('a.rtmps.youtube.com')
    expect(outputUrl('rtmp://live-api-s.facebook.com:80/rtmp/')).not.toBeNull()
    for (const bad of ['https://youtube.com', 'rtmp://localhost/x', 'rtmp://10.0.0.1/live', 'rtmp://[::1]/x', 'rtmp://intranet/x', 'javascript:alert(1)', 42])
      expect(outputUrl(bad)).toBeNull()
  })
})

describe('organisers', () => {
  it('only managers get ingest details; the stream key is read from Cloudflare, never stored', async () => {
    const no = world({ manager: false })
    expect((await call(no, { op: 'ingest', broadcast: BID })).status).toBe(403)
    expect(no.cfCalls()).toHaveLength(0)
    const w = world({ manager: true })
    const r = await call(w, { op: 'ingest', broadcast: BID })
    expect(r.body.ingest).toEqual({ rtmps: { url: 'rtmps://live.cloudflare.com:443/live/', key: 'KEY-1' }, srt: { url: 'srt://live.cloudflare.com:778', stream_id: 'SID1', passphrase: 'P1' } })
    expect(w.calls.filter(c => c.url.includes('/rest/v1/') && JSON.stringify(c.body ?? '').includes('KEY-1'))).toEqual([])   // never written anywhere
  })
  it('setup creates the input once, recorded with signed playback, and saves only its id', async () => {
    const w = world({ manager: true, input: null, status: 'setup' })
    const r = await call(w, { op: 'setup', broadcast: BID })
    expect(r.body.ingest.rtmps.key).toBe('KEY-NEW')
    const create = w.cfCalls().find(c => c.url.endsWith('/live_inputs') && c.method === 'POST')!
    expect(create.body.recording).toEqual({ mode: 'automatic', requireSignedURLs: true })
    expect(create.body.deleteRecordingAfterDays).toBe(30)
    const attach = w.calls.find(c => c.url.includes('broadcast_attach_input'))!
    expect(attach.body).toEqual({ p_broadcast: BID, p_input: INPUT2 }); expect(attach.auth).toBe('Bearer svc')
  })
  it('a new key replaces the input, but never while live', async () => {
    expect((await call(world({ manager: true, status: 'live' }), { op: 'rotate', broadcast: BID })).status).toBe(409)
    const w = world({ manager: true })
    expect((await call(w, { op: 'rotate', broadcast: BID })).body).toMatchObject({ rotated: true, ingest: { rtmps: { key: 'KEY-NEW' } } })
    expect(w.cfCalls().some(c => c.method === 'DELETE' && c.url.endsWith(`/live_inputs/${INPUT}`))).toBe(true)
  })
  it('ending refuses the encoder, ends viewing and keeps recordings, or deletes them when recording is off', async () => {
    const w = world({ manager: true, status: 'live' })
    expect((await call(w, { op: 'end', broadcast: BID })).body).toEqual({ status: 'ended' })
    expect(w.cfCalls().find(c => c.method === 'PUT')!.body).toEqual({ enabled: false })
    expect(w.calls.find(c => c.url.includes('broadcast_add_recording'))!.body).toMatchObject({ p_video: VID, p_duration: 3600, p_ready: true })
    const off = world({ manager: true, status: 'live', record: false })
    await call(off, { op: 'end', broadcast: BID })
    expect(off.cfCalls().some(c => c.method === 'DELETE' && c.url.endsWith(`/stream/${VID}`))).toBe(true)
    expect(off.calls.some(c => c.url.includes('broadcast_add_recording'))).toBe(false)
  })
  it('restreams to a platform with the key going only to Cloudflare, up to five destinations', async () => {
    const w = world({ manager: true })
    expect((await call(w, { op: 'output_add', broadcast: BID, url: 'https://youtube.com', key: 'k' })).status).toBe(400)
    const r = await call(w, { op: 'output_add', broadcast: BID, label: 'YouTube', url: 'rtmps://a.rtmps.youtube.com/live2', key: 'yt-key-123' })
    expect(r.body.output).toEqual({ id: OUT, label: 'YouTube', url_host: 'a.rtmps.youtube.com', enabled: true })
    expect(w.cfCalls().find(c => c.url.endsWith('/outputs'))!.body).toMatchObject({ streamKey: 'yt-key-123' })
    expect(JSON.stringify(w.calls.filter(c => c.url.includes('/rest/v1/')).map(c => c.body))).not.toContain('yt-key-123')
    expect((await call(world({ manager: true, outputs: 5 }), { op: 'output_add', broadcast: BID, url: 'rtmp://x.example.com/live', key: 'abcd' })).status).toBe(409)
    expect((await call(w, { op: 'output_set', broadcast: BID, output: OUT, enabled: false })).body).toEqual({ enabled: false })
    expect((await call(w, { op: 'output_remove', broadcast: BID, output: OUT })).body).toEqual({ removed: true })
  })
})

describe('viewers', () => {
  it('state asks Cloudflare at most once per 15 s for everyone, and reports live when the encoder connects', async () => {
    const w = world({ connected: true })
    expect((await call(w, { op: 'state', broadcast: BID })).body).toEqual({ status: 'live' })
    const busy = world({ connected: true, claim: false })                 // someone else checked a moment ago
    expect((await call(busy, { op: 'state', broadcast: BID })).body).toEqual({ status: 'ready' })
    expect(busy.cfCalls()).toHaveLength(0)
  })
  it('a silent input long after the scheduled end is ended automatically', async () => {
    const w = world({ connected: false, status: 'interrupted', scheduledEnd: '2026-12-25T13:00:00Z' })
    expect((await call(w, { op: 'state', broadcast: BID })).body).toEqual({ status: 'ended' })
  })
  it('play signs a 45-minute live URL only after the database allowed the viewer', async () => {
    const refused = world({ playErr: 'You need a ticket that includes the broadcast to watch' })
    const r0 = await call(refused, { op: 'play', broadcast: BID, device: 'device-abc-123' })
    expect(r0.status).toBe(403); expect(r0.body.error).toMatch(/ticket that includes/)
    const w = world({ play: { session: 's1', entitlement: 'paid', input: INPUT, recordings: null, status: 'live', title: 'Main stage', replay_until: null } })
    const r = await call(w, { op: 'play', broadcast: BID, device: 'device-abc-123' })
    expect(r.body.sources).toHaveLength(1)
    const src = r.body.sources[0]
    expect(src.kind).toBe('live'); expect(src.hls).toMatch(new RegExp(`^${ORIGIN}/[\\w-]+\\.[\\w-]+\\.[\\w-]+/manifest/video\\.m3u8$`))
    const claims = JSON.parse(atob(src.hls.split('/')[3].split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    expect(claims).toMatchObject({ sub: INPUT, kid: 'kid-1', exp: NOW / 1000 + 45 * 60 })
    expect(r.body.expires_at).toBe(new Date(NOW + 45 * 60_000).toISOString())
    expect(JSON.stringify(r.body)).not.toContain(ENV.CLOUDFLARE_STREAM_API_TOKEN)
    expect(w.calls.find(c => c.url.includes('broadcast_play_start'))!.auth).toBe('Bearer good')   // decided as the viewer, with their rules
    expect((await call(w, { op: 'play', broadcast: BID, device: 'x' })).status).toBe(400)
  })
  it('replay signs each recording part', async () => {
    const w = world({ status: 'ended', play: { session: 's2', entitlement: 'paid', input: null, recordings: [{ uid: VID, duration_s: 3600 }], status: 'ended', title: 'Main stage', replay_until: '2027-01-01T00:00:00Z' } })
    const r = await call(w, { op: 'play', broadcast: BID, device: 'device-abc-123', replay: true })
    expect(r.body.sources).toEqual([expect.objectContaining({ kind: 'replay', duration_s: 3600 })])
  })
})

describe('delivery estimate', () => {
  it('is viewers × hours of minutes at the list price', async () => {
    const { estimateDelivery } = await import('../../src/lib/broadcast')
    expect(estimateDelivery(500, 2)).toEqual({ minutes: 60000, rand: 1110 })
    expect(estimateDelivery(NaN, 2).minutes).toBe(0)
  })
})
