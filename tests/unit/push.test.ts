import { beforeEach, describe, expect, it } from 'vitest'
import { generateKeyPairSync, createVerify } from 'node:crypto'
import { compose, handlePushSend, type Outgoing } from '../../supabase/functions/_shared/handlers/push.ts'
import { parseServiceAccount, resetTokenCache, signJwt } from '../../supabase/functions/_shared/fcm.ts'

// A throwaway key made for this test run; no real credential is used or stored.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const SA = JSON.stringify({ type: 'service_account', project_id: 'vybe-test', client_email: 'push@vybe-test.iam.gserviceaccount.com', private_key: PEM })
const KEY = 'k'.repeat(64)
const ENV = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', FCM_SERVICE_ACCOUNT_JSON: SA }
const row = (o: Partial<Outgoing> = {}): Outgoing => ({ id: 1, type: 'friend_request', entity_type: 'profile', entity_id: 'p1', actor: 'Thandi', tokens: ['tok-a'], ...o })

function world(batch: Outgoing[], fcm: (token: string) => Response = () => new Response('{"name":"m"}')) {
  const done: any[] = [], sends: any[] = [], tokenCalls: string[] = []
  const fetchFake = (async (u: RequestInfo | URL, i: RequestInit = {}) => {
    const url = String(u)
    if (url.endsWith('/rpc/push_worker_claim')) return new Response(JSON.stringify(batch))
    if (url.endsWith('/rpc/push_worker_done')) { done.push(JSON.parse(String(i.body))); return new Response('null') }
    if (url === 'https://oauth2.googleapis.com/token') { tokenCalls.push(String(i.body)); return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 })) }
    if (url.startsWith('https://fcm.googleapis.com/v1/projects/vybe-test/messages:send')) {
      const b = JSON.parse(String(i.body)); sends.push({ auth: (i.headers as any).authorization, ...b.message }); return fcm(b.message.token)
    }
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  return { done, sends, tokenCalls, deps: (env: Record<string, string> = ENV) => ({ env, fetch: fetchFake }) }
}
const req = (key = KEY) => new Request('https://fn/push-send', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' })

beforeEach(() => resetTokenCache())

describe('push messages', () => {
  it('who + what, no content, opens Notifications', () => {
    expect(compose(row())).toEqual({ title: 'VYBE', body: 'Thandi sent you a friend request', route: '/app/notifications' })
    expect(compose(row({ type: 'event_cancelled', actor: null })).body).toBe('An event you are going to was cancelled')
    expect(compose(row({ type: 'something_new' })).body).toBe('You have a new notification')
    expect(compose(row({ actor: 'A\nB' + 'x'.repeat(80) })).body.length).toBeLessThanOrEqual(120)
  })
})

describe('service account and token', () => {
  it('parses only a real service-account shape', () => {
    expect(parseServiceAccount(undefined)).toBeNull()
    expect(parseServiceAccount('{"project_id":"x"}')).toBeNull()
    expect(parseServiceAccount('not json')).toBeNull()
    expect(parseServiceAccount(SA)?.project_id).toBe('vybe-test')
  })
  it('signs an RS256 JWT for the FCM scope that verifies with the public key', async () => {
    const jwt = await signJwt(parseServiceAccount(SA)!, 1_800_000_000)
    const [h, c, s] = jwt.split('.')
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString())
    expect(claims).toMatchObject({ iss: 'push@vybe-test.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', exp: 1_800_003_600 })
    expect(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s, 'base64url'))).toBe(true)
  })
})

describe('push-send', () => {
  it('rejects a missing key and reports when not configured', async () => {
    const w = world([row()])
    expect((await handlePushSend(req('short'), w.deps())).status).toBe(403)
    const r = await handlePushSend(req(), w.deps({ SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 'svc' }))
    expect(r.status).toBe(503); expect(w.done).toEqual([])
  })

  it('sends to every phone with one cached Google token and marks it sent', async () => {
    const w = world([row({ tokens: ['tok-a', 'tok-b', 'tok-a'] }), row({ id: 2, type: 'comment' })])
    const r = await (await handlePushSend(req(), w.deps())).json()
    expect(r).toEqual({ claimed: 2, sent: 2, skipped: 0, retry: 0, failed: 0 })
    expect(w.sends.map(s => s.token)).toEqual(['tok-a', 'tok-b', 'tok-a'])
    expect(w.sends[0]).toMatchObject({ auth: 'Bearer ya29.test', notification: { title: 'VYBE', body: 'Thandi sent you a friend request' }, data: { route: '/app/notifications' } })
    expect(w.tokenCalls).toHaveLength(1)
    expect(w.done.map(d => [d.p_id, d.p_status])).toEqual([[1, 'sent'], [2, 'sent']])
  })

  it('switches off dead tokens, retries on quota/server errors, skips rows with no phone', async () => {
    const w = world([row({ tokens: ['dead', 'ok'] }), row({ id: 2, tokens: ['busy'] }), row({ id: 3, tokens: [] }), row({ id: 4, tokens: ['dead'] })], t =>
      t === 'dead' ? new Response(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), { status: 404 })
      : t === 'busy' ? new Response('{}', { status: 503 }) : new Response('{}'))
    const r = await (await handlePushSend(req(), w.deps())).json()
    expect(r).toEqual({ claimed: 4, sent: 1, skipped: 1, retry: 1, failed: 1 })
    expect(w.done).toEqual([
      { p_key: KEY, p_id: 1, p_status: 'sent', p_error: 'UNREGISTERED', p_dead_tokens: ['dead'] },
      { p_key: KEY, p_id: 2, p_status: 'pending', p_error: 'HTTP_503', p_dead_tokens: [] },
      { p_key: KEY, p_id: 3, p_status: 'skipped', p_error: 'no active device', p_dead_tokens: [] },
      { p_key: KEY, p_id: 4, p_status: 'skipped', p_error: 'UNREGISTERED', p_dead_tokens: ['dead'] },
    ])
    expect(JSON.stringify(w.done)).not.toContain('PRIVATE KEY')
  })
})

describe('signed-out phones and messages', () => {
  it('a message opens its conversation; a signed-out phone gets a line with no names', () => {
    const conv = '11111111-2222-4333-8444-555555555555'
    expect(compose(row({ type: 'message', entity_type: 'message', entity_id: conv }))).toEqual({ title: 'VYBE', body: 'Thandi sent you a message', route: `/app/messages/${conv}` })
    expect(compose(row({ type: 'message', entity_type: 'message', entity_id: conv }), true)).toEqual({ title: 'VYBE', body: 'You have a new message on VYBE. Sign in to read it.', route: `/app/messages/${conv}` })
    expect(compose(row({ type: 'live_started' }), true).body).toBe('Someone you follow is live on VYBE now.')
    expect(compose(row({ type: 'comment' }), true).body).not.toContain('Thandi')
  })

  it('sends the full line to signed-in phones and the private line to signed-out ones', async () => {
    const w = world([row({ type: 'message', tokens: ['in'], private_tokens: ['out'] }), row({ id: 2, tokens: [], private_tokens: ['out'] })])
    const r = await (await handlePushSend(req(), w.deps())).json()
    expect(r).toMatchObject({ claimed: 2, sent: 2 })
    expect(w.sends.map(x => [x.token, x.notification.body])).toEqual([
      ['in', 'Thandi sent you a message'], ['out', 'You have a new message on VYBE. Sign in to read it.'], ['out', 'You have new activity on VYBE. Sign in to see it.']])
  })
})

describe('push-send drains the queue', () => {
  it('keeps claiming while batches come back full', async () => {
    const full = Array.from({ length: 50 }, (_, i) => row({ id: i + 1 }))
    const batches = [full, [row({ id: 99 })]]
    let calls = 0
    const fetchFake = (async (u: RequestInfo | URL) => {
      const url = String(u)
      if (url.endsWith('/rpc/push_worker_claim')) { calls++; return new Response(JSON.stringify(batches.shift() ?? [])) }
      if (url.endsWith('/rpc/push_worker_done')) return new Response('null')
      if (url === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }))
      return new Response('{}')
    }) as typeof fetch
    const r = await (await handlePushSend(req(), { env: ENV, fetch: fetchFake })).json()
    expect(calls).toBe(2); expect(r.claimed).toBe(51); expect(r.sent).toBe(51)
  })
})
