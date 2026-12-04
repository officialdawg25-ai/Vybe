import { describe, expect, it } from 'vitest'
import { presign } from '../../supabase/functions/_shared/sigv4.ts'
import { handleR2Media, sniffAudio } from '../../supabase/functions/_shared/handlers/r2media.ts'
import type { Deps } from '../../supabase/functions/_shared/http.ts'

describe('SigV4 presigning', () => {
  it('matches the AWS documented presigned GET example', async () => {
    const url = await presign({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', expires: 86400, now: new Date('2013-05-24T00:00:00Z') })
    expect(url).toBe('https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
  })
  it('signs extra headers and caps the expiry at 7 days', async () => {
    const url = await presign({ method: 'PUT', host: 'a.r2.cloudflarestorage.com', path: '/b/music/x y.mp3', accessKeyId: 'k', secretAccessKey: 's', expires: 10 ** 9, now: new Date('2026-12-04T10:00:00Z'), headers: { 'Content-Type': 'audio/mpeg' } })
    expect(url).toContain('/b/music/x%20y.mp3?')
    expect(url).toContain('X-Amz-SignedHeaders=content-type%3Bhost')
    expect(url).toContain('X-Amz-Expires=604800')
    expect(url).toContain('%2Fauto%2Fs3%2Faws4_request')
  })
})

describe('audio sniffing', () => {
  const b = (...x: (number | string)[]) => new Uint8Array(x.flatMap(v => typeof v === 'string' ? [...v].map(c => c.charCodeAt(0)) : [v]))
  it('recognises real audio headers and rejects others', () => {
    expect(sniffAudio(b('ID3', 4, 0))).toBe('mp3')
    expect(sniffAudio(b(0xff, 0xfb, 0x90))).toBe('mp3')
    expect(sniffAudio(b('fLaC'))).toBe('flac')
    expect(sniffAudio(b('OggS'))).toBe('ogg')
    expect(sniffAudio(b('RIFF', 0, 0, 0, 0, 'WAVE'))).toBe('wav')
    expect(sniffAudio(b(0, 0, 0, 32, 'ftypM4A '))).toBe('m4a')
    expect(sniffAudio(b(0xff, 0xf1, 0x50))).toBe('aac')
    expect(sniffAudio(b(0x89, 'PNG'))).toBeNull()
    expect(sniffAudio(b('<html>'))).toBeNull()
  })
})

const UID = 'aaaaaaaa-0000-4000-8000-000000000001', TID = '11111111-2222-4333-8444-555555555555'
const SECRETS = { CLOUDFLARE_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'kid', R2_SECRET_ACCESS_KEY: 'sec', R2_BUCKET: 'vybe-media' }
function world(access: Record<string, unknown> | null, file: Uint8Array | null, opts: { env?: Record<string, string>; total?: number } = {}) {
  const calls: { url: string; method: string; auth?: string; body?: unknown }[] = []
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), h = (init.headers ?? {}) as Record<string, string>, method = init.method ?? 'GET'
    calls.push({ url, method, auth: h.authorization, body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (url.endsWith('/auth/v1/user')) return h.authorization === 'Bearer good' ? new Response(JSON.stringify({ id: UID })) : new Response('{}', { status: 401 })
    if (url.endsWith('/rpc/music_track_access')) return new Response(JSON.stringify(access))
    if (url.endsWith('/rpc/music_set_audio')) return new Response(null, { status: 204 })
    if (url.startsWith('https://acct.r2.cloudflarestorage.com/vybe-media/')) {
      if (method === 'DELETE') return new Response(null, { status: 204 })
      if (!file) return new Response('<Error/>', { status: 404 })
      return new Response(new Blob([file.slice(0, 64) as BlobPart]), { status: 206, headers: { 'content-range': `bytes 0-63/${opts.total ?? 5_000_000}` } })
    }
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  const deps: Deps = { env: { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', SUPABASE_ANON_KEY: 'anon', ...(opts.env ?? SECRETS) }, fetch: f, now: () => Date.parse('2026-12-04T10:00:00Z') }
  const call = (body: Record<string, unknown>, token = 'good') => handleR2Media(new Request('https://x/r2-media', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ track_id: TID, ...body }) }), deps)
  return { call, calls }
}
const OWNER_DRAFT = { can_play: false, can_upload: true, owner: UID, audio_key: null }
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, ...new Array(80).fill(0)])

describe('r2-media function', () => {
  it('needs a signed-in caller, and says honestly when R2 is not configured', async () => {
    expect((await world(OWNER_DRAFT, null).call({ action: 'upload-url', ext: 'mp3' }, 'bad')).status).toBe(401)
    const r = await world(OWNER_DRAFT, null, { env: {} }).call({ action: 'upload-url', ext: 'mp3' })
    expect(r.status).toBe(503); expect((await r.json()).error).toMatch(/not set up/)
  })
  it('signs an upload only for the owner of a draft, for allowed formats, and checks access as the caller', async () => {
    const w = world(OWNER_DRAFT, null)
    const r = await w.call({ action: 'upload-url', ext: 'MP3' })
    const j = await r.json()
    expect(r.status).toBe(200)
    expect(j.url).toMatch(new RegExp(`^https://acct\\.r2\\.cloudflarestorage\\.com/vybe-media/music/${UID}/${TID}\\.mp3\\?`))
    expect(j.headers).toEqual({ 'content-type': 'audio/mpeg' })
    expect(j.url).not.toContain('sec')
    expect(w.calls.find(c => c.url.endsWith('/rpc/music_track_access'))!.auth).toBe('Bearer good')
    expect((await world(OWNER_DRAFT, null).call({ action: 'upload-url', ext: 'exe' })).status).toBe(400)
    expect((await world({ ...OWNER_DRAFT, can_upload: false }, null).call({ action: 'upload-url', ext: 'mp3' })).status).toBe(403)
    expect((await world({ ...OWNER_DRAFT, owner: 'someone-else' }, null).call({ action: 'upload-url', ext: 'mp3' })).status).toBe(403)
    expect((await world(OWNER_DRAFT, null).call({ action: 'upload-url', ext: 'mp3', track_id: 'nope' })).status).toBe(400)
  })
  it('confirm records real audio with the service role, measured from R2 itself', async () => {
    const w = world(OWNER_DRAFT, MP3, { total: 7_340_032 })
    const r = await w.call({ action: 'confirm', ext: 'mp3', duration_ms: 201500 })
    expect(r.status).toBe(200)
    const set = w.calls.find(c => c.url.endsWith('/rpc/music_set_audio'))!
    expect(set.auth).toBe('Bearer svc')
    expect(set.body).toEqual({ p_track: TID, p_key: `music/${UID}/${TID}.mp3`, p_mime: 'audio/mpeg', p_bytes: 7_340_032, p_duration_ms: 201500 })
  })
  it('confirm deletes and refuses files that are not what they claim, too big or missing', async () => {
    const png = world(OWNER_DRAFT, new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(60).fill(0)]))
    expect((await png.call({ action: 'confirm', ext: 'mp3' })).status).toBe(400)
    expect(png.calls.some(c => c.method === 'DELETE')).toBe(true)
    expect(png.calls.some(c => c.url.endsWith('/rpc/music_set_audio'))).toBe(false)
    const wrong = world(OWNER_DRAFT, new Uint8Array([...'fLaC'].map(c => c.charCodeAt(0)).concat(new Array(60).fill(0))))
    expect((await (await wrong.call({ action: 'confirm', ext: 'mp3' })).json()).error).toMatch(/FLAC, not MP3/)
    const big = world(OWNER_DRAFT, MP3, { total: 300 * 1024 * 1024 })
    expect((await big.call({ action: 'confirm', ext: 'mp3' })).status).toBe(400)
    expect(big.calls.some(c => c.method === 'DELETE')).toBe(true)
    expect((await world(OWNER_DRAFT, null).call({ action: 'confirm', ext: 'mp3' })).status).toBe(400)
  })
  it('replacing a file in another format removes the old object', async () => {
    const w = world({ ...OWNER_DRAFT, audio_key: `music/${UID}/${TID}.wav` }, MP3)
    expect((await w.call({ action: 'confirm', ext: 'mp3' })).status).toBe(200)
    expect(w.calls.filter(c => c.method === 'DELETE').map(c => c.url.split('?')[0])).toEqual([`https://acct.r2.cloudflarestorage.com/vybe-media/music/${UID}/${TID}.wav`])
  })
  it('play-url only for people the release is visible to', async () => {
    const ok = await world({ can_play: true, can_upload: false, owner: 'x', audio_key: `music/x/${TID}.mp3` }, null).call({ action: 'play-url' })
    expect(ok.status).toBe(200); expect((await ok.json()).url).toContain(`/vybe-media/music/x/${TID}.mp3?`)
    expect((await world({ can_play: false, can_upload: false, owner: 'x', audio_key: null }, null).call({ action: 'play-url' })).status).toBe(404)
    expect((await world(null, null).call({ action: 'play-url' })).status).toBe(404)
  })
})
