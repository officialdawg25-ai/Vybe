import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { handleMediaUrl } from '../../supabase/functions/_shared/handlers/mediaurl.ts'
import type { Deps } from '../../supabase/functions/_shared/http.ts'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const UIDV = '0123456789abcdef0123456789abcdef'
const NOW = Date.parse('2026-12-04T10:20:00Z')
const ENV = { CLOUDFLARE_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'secret', R2_BUCKET: 'vybe', CLOUDFLARE_STREAM_API_TOKEN: 'tok', APP_ORIGIN: 'https://vybe.example' }
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(200).fill(7)])
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const JWK = btoa(JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey)))
const HLS = `https://customer-abc.cloudflarestream.com/${UIDV}/manifest/video.m3u8`

type W = { visible?: string[]; objects?: { path: string }[]; streams?: any[]; r2?: Record<string, Uint8Array>; stored?: Record<string, Uint8Array>; admin?: boolean; cors?: string | null; candidates?: any[]; videoCandidates?: any[]; orphans?: string[]; inUse?: string[]; env?: Record<string, string> }
function world(o: W = {}) {
  const calls: { url: string; method: string; auth?: string; body?: any; headers: Record<string, string> }[] = []
  const objects = [...(o.objects ?? [])] as any[], r2 = { ...(o.r2 ?? {}) }, failures: any[] = []
  let cors = o.cors ?? null
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = String(input), url = decodeURIComponent(raw), h = (init.headers ?? {}) as Record<string, string>, method = init.method ?? 'GET'
    let body: any = init.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { /* xml */ } }
    calls.push({ url, method, auth: h.authorization, body, headers: h })
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.endsWith('/auth/v1/user')) return h.authorization === 'Bearer good' ? j({ id: ME }) : j({}, 401)
    if (url.includes('/rest/v1/rpc/media_visible_many')) return h.authorization === 'Bearer good' ? j((body.p_paths as string[]).filter(p => (o.visible ?? []).includes(p) || p.startsWith(`${ME}/`))) : j({}, 403)
    if (url.includes('/rest/v1/rpc/is_admin')) return j(Boolean(o.admin))
    if (url.includes('/rest/v1/rpc/r2_copy_candidates')) return j(o.candidates ?? [])
    if (url.includes('/rest/v1/rpc/stream_backfill_candidates')) return j(o.videoCandidates ?? [])
    if (url.includes('/rest/v1/rpc/r2_orphans')) return j((o.orphans ?? []).map(path => ({ path })))
    if (url.includes('/rest/v1/rpc/media_in_use')) return j((o.inUse ?? []).includes(body.x))
    if (url.includes('/rest/v1/rpc/media_move_progress')) return j([{ kind: 'pictures', moved: 1, remaining: 2, failed: 0 }])
    if (url.includes('/rest/v1/media_objects')) {
      if (h.authorization !== 'Bearer svc') return j({}, 403)
      if (method === 'POST') { objects.push(body); return new Response(null, { status: 201 }) }
      if (method === 'DELETE') return new Response(null, { status: 204 })
      const m = /path=in\.\((.*)\)$/.exec(url), eq = /path=eq\.(.*)$/.exec(url)
      const asked = m ? m[1].split(',').map(s => s.replace(/"/g, '')) : [eq![1]]
      return j(objects.filter(x => asked.includes(x.path)).map(x => ({ path: x.path })))
    }
    if (url.includes('/rest/v1/media_copy_failures')) { failures.push(body); return new Response(null, { status: 201 }) }
    if (url.includes('/rest/v1/stream_videos')) {
      if (method === 'GET') { const asked = /media_path=in\.\((.*)\)$/.exec(url)![1].split(',').map(s => s.replace(/"/g, '')); return j((o.streams ?? []).filter(r => asked.includes(r.media_path))) }
      return new Response(null, { status: 201 })
    }
    if (url.includes('/rest/v1/stream_signing_key')) return j([{ key_id: 'kid-1', jwk: JWK }])
    if (url.endsWith('/storage/v1/object/sign/media') && method === 'POST') return h.authorization === 'Bearer svc' ? j((body.paths as string[]).map(p => ({ path: p, signedURL: `/object/sign/media/${p}?token=s`, error: null }))) : j({}, 403)
    if (url.includes('/storage/v1/object/sign/media/')) return j({ signedURL: `/object/sign/media/${url.split('/sign/media/')[1]}?token=t` })
    if (url.includes('/storage/v1/object/authenticated/media/')) { const p = url.split('/authenticated/media/')[1]; const b = (o.stored ?? {})[p]; return b ? new Response(b as unknown as BodyInit, { status: 200 }) : j({}, 404) }
    if (url.startsWith('https://acct.r2.cloudflarestorage.com/vybe')) {
      const u = new URL(raw)
      if (u.searchParams.has('cors')) { if (method === 'PUT') { cors = String(init.body); return new Response('', { status: 200 }) } return cors ? new Response(cors, { status: 200 }) : new Response('<Error><Code>NoSuchCORSConfiguration</Code></Error>', { status: 404 }) }
      const key = decodeURIComponent(u.pathname.slice('/vybe/'.length))
      if (method === 'PUT') { r2[key] = new Uint8Array(init.body as ArrayBuffer); return new Response('', { status: 200 }) }
      if (method === 'DELETE') { delete r2[key]; return new Response(null, { status: 204 }) }
      const b = r2[key]; if (!b) return new Response('', { status: 404 })
      if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(b.length) } })
      return new Response(b.slice(0, 64) as unknown as BodyInit, { status: 206, headers: { 'content-range': `bytes 0-63/${b.length}` } })
    }
    if (url.startsWith('https://api.cloudflare.com/client/v4/accounts/acct/stream')) {
      if (url.endsWith('/copy')) return j({ success: true, result: { uid: UIDV } })
      return j({ success: false }, 404)
    }
    return j({}, 404)
  }) as typeof fetch
  const deps: Deps = { env: { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', SUPABASE_ANON_KEY: 'anon', ...(o.env ?? ENV) }, fetch: f, now: () => NOW }
  const call = async (body: Record<string, unknown>, token = 'good') => { const r = await handleMediaUrl(new Request('https://x/media-url', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), deps); return { status: r.status, body: await r.json() } }
  return { call, calls, objects, r2, failures, cors: () => cors }
}
const sr = (p: string, o: any = {}) => ({ media_path: p, uid: UIDV, owner: OTHER, status: 'ready', hls_url: HLS, mp4_ready: true, checked_at: new Date(NOW).toISOString(), ...o })

describe('media-url sign', () => {
  it('needs a signed-in caller', async () => expect((await world().call({ action: 'sign', paths: [] }, 'bad')).status).toBe(401))

  it('serves each file from where it is: R2 copy, Stream MP4 and poster, or Supabase Storage; nothing the caller may not see', async () => {
    const pic = `${OTHER}/a.webp`, copied = `${OTHER}/b.jpg`, old = `${OTHER}/c.mp4`, oldOnStream = `${OTHER}/d.mp4`, direct = `${OTHER}/stream-${UIDV}`, hidden = `${OTHER}/secret.jpg`
    const pending = `${OTHER}/r2-11111111-2222-4333-8444-555555555555.png`
    const w = world({ visible: [pic, copied, old, oldOnStream, direct, `${direct}.jpg`, pending], objects: [{ path: copied }], streams: [sr(oldOnStream), sr(direct)] })
    const r = await w.call({ action: 'sign', paths: [pic, copied, old, oldOnStream, direct, `${direct}.jpg`, hidden, pending, '../x'] })
    expect(Object.keys(r.body.urls).sort()).toEqual([copied, direct, `${direct}.jpg`, old, oldOnStream, pic].sort())
    expect(r.body.missing.sort()).toEqual([hidden, pending].sort())                // nothing to serve: the app stops asking
    expect(r.body.urls[pic]).toBe(`https://p.supabase.co/storage/v1/object/sign/media/${pic}?token=s`)
    expect(r.body.urls[old]).toBe(`https://p.supabase.co/storage/v1/object/sign/media/${old}?token=s`)
    expect(r.body.urls[copied]).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/vybe\/media\/bbbbbbbb-0000-4000-8000-000000000002\/b\.jpg\?X-Amz-Algorithm=AWS4-HMAC-SHA256&/)
    expect(r.body.urls[copied]).toContain('X-Amz-Date=20261204T100000Z')            // signed for the hour: the same URL all hour
    expect(r.body.urls[oldOnStream]).toMatch(/^https:\/\/customer-abc\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/downloads\/default\.mp4$/)
    expect(r.body.urls[`${direct}.jpg`]).toMatch(/\/thumbnails\/thumbnail\.jpg$/)
    expect(r.body.expires[copied]).toBe(Date.parse('2026-12-04T12:00:00Z'))
    expect(w.calls.find(c => c.url.includes('media_visible_many'))!.auth).toBe('Bearer good')
    const signedStored = w.calls.find(c => c.url.endsWith('/storage/v1/object/sign/media'))!
    expect(signedStored.body.paths.sort()).toEqual([old, pic].sort())             // only what is still in storage
  })

  it('a Stream upload still processing is reported, not signed', async () => {
    const direct = `${OTHER}/stream-${UIDV}`
    const w = world({ visible: [direct], streams: [sr(direct, { status: 'ready', mp4_ready: false })] })
    const r = await w.call({ action: 'sign', paths: [direct] })
    expect(r.body).toMatchObject({ urls: {}, processing: [direct] })
  })
})

describe('media-url pictures straight to R2', () => {
  it('upload-url: a 15-minute PUT URL for the caller’s own new path; checks type and size; adds the CORS rule once without replacing others', async () => {
    const w = world({ cors: '<CORSConfiguration><CORSRule><AllowedOrigin>https://other.example</AllowedOrigin><AllowedMethod>GET</AllowedMethod></CORSRule></CORSConfiguration>' })
    const r = await w.call({ action: 'upload-url', type: 'image/webp', bytes: 300_000 })
    expect(r.body.path).toMatch(new RegExp(`^${ME}/r2-[0-9a-f-]{36}\\.webp$`))
    expect(r.body.url).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/vybe\/media\/aaaaaaaa-0000-4000-8000-000000000001\/r2-/)
    expect(r.body.url).toContain('X-Amz-Expires=900')
    expect(r.body.headers).toEqual({ 'content-type': 'image/webp' })
    expect(w.cors()).toContain('https://other.example')
    expect(w.cors()).toContain('<AllowedOrigin>https://vybe.example</AllowedOrigin>')
    const put = w.calls.find(c => c.method === 'PUT' && c.url.includes('?') && c.url.includes('cors'))!
    expect(put.headers['content-md5']).toBe(createHash('md5').update(w.cors()!).digest('base64'))
    expect((await w.call({ action: 'upload-url', type: 'image/webp', bytes: 30 * 1024 * 1024 })).status).toBe(413)
    expect((await w.call({ action: 'upload-url', type: 'image/svg+xml', bytes: 10 })).status).toBe(400)
  })
  it('confirm: only the uploader; the bytes must be the picture they claim; then it is recorded', async () => {
    const good = `${ME}/r2-11111111-2222-4333-8444-555555555555.png`, fake = `${ME}/r2-11111111-2222-4333-8444-666666666666.png`
    const w = world({ r2: { [`media/${good}`]: PNG, [`media/${fake}`]: new Uint8Array([0x3c, 0x73, 0x76, 0x67, 1, 2, 3]) } })
    expect((await w.call({ action: 'confirm', path: `${OTHER}/r2-11111111-2222-4333-8444-555555555555.png` })).status).toBe(403)
    expect((await w.call({ action: 'confirm', path: good })).body).toEqual({ path: good })
    expect(w.objects).toEqual([{ path: good, owner: ME, bytes: PNG.length, content_type: 'image/png', source: 'upload' }])
    expect((await w.call({ action: 'confirm', path: fake })).status).toBe(400)
    expect(w.r2[`media/${fake}`]).toBeUndefined()                                 // removed from R2
    expect((await w.call({ action: 'confirm', path: `${ME}/r2-11111111-2222-4333-8444-777777777777.png` })).status).toBe(409)   // never arrived
  })
  it('says honestly when R2 is not configured', async () => {
    const r = await world({ env: {} }).call({ action: 'upload-url', type: 'image/png', bytes: 10 })
    expect(r.status).toBe(503); expect(r.body.configured).toBe(false)
  })
})

describe('media-url moving existing media (admins)', () => {
  it('is for admins only', async () => {
    for (const action of ['progress', 'copy-pictures', 'copy-videos', 'cleanup']) expect((await world().call({ action })).status).toBe(403)
  })
  it('copy-pictures: copies the stored bytes to R2 under the same path, checks size, records SHA-256; never deletes from storage', async () => {
    const p = `${OTHER}/old.png`
    const w = world({ admin: true, candidates: [{ path: p, owner: OTHER, content_type: 'image/png' }], stored: { [p]: PNG } })
    const r = await w.call({ action: 'copy-pictures', limit: 5 })
    expect(r.body.pictures).toEqual({ [p]: 'copied' })
    expect([...w.r2[`media/${p}`]]).toEqual([...PNG])
    expect(w.objects).toEqual([{ path: p, owner: OTHER, bytes: PNG.length, content_type: 'image/png', sha256: createHash('sha256').update(PNG).digest('hex'), source: 'copy' }])
    expect(w.calls.some(c => c.method === 'DELETE' && c.url.includes('/storage/'))).toBe(false)
  })
  it('copy-pictures: a stored file that is not a picture is set aside, not copied', async () => {
    const p = `${OTHER}/weird.jpg`
    const w = world({ admin: true, candidates: [{ path: p, owner: OTHER, content_type: 'image/jpeg' }], stored: { [p]: new Uint8Array([1, 2, 3, 4]) } })
    expect((await w.call({ action: 'copy-pictures' })).body.pictures).toEqual({ [p]: 'not a picture' })
    expect(w.failures).toEqual([expect.objectContaining({ path: p, target: 'r2' })])
    expect(w.r2[`media/${p}`]).toBeUndefined()
  })
  it('copy-videos: every stored video in use is copied to Stream server to server', async () => {
    const v = `${OTHER}/note.webm`
    const w = world({ admin: true, videoCandidates: [{ media_path: v, owner: OTHER }] })
    expect((await w.call({ action: 'copy-videos' })).body.videos).toEqual({ [v]: 'queued' })
    expect(w.calls.find(c => c.url.endsWith('/stream/copy'))!.body).toMatchObject({ requireSignedURLs: true, creator: OTHER })
  })
  it('cleanup removes unused direct uploads from R2 (copies of stored files are never listed)', async () => {
    const p = `${OTHER}/r2-11111111-2222-4333-8444-555555555555.png`
    const w = world({ admin: true, orphans: [p], r2: { [`media/${p}`]: PNG } })
    expect((await w.call({ action: 'cleanup' })).body.removed).toBe(1)
    expect(w.r2[`media/${p}`]).toBeUndefined()
  })
})

describe('media-url discard', () => {
  it('removes the caller’s own unused direct uploads at once; never one in use, someone else’s, or a stored file', async () => {
    const unused = `${ME}/r2-11111111-2222-4333-8444-555555555555.png`, used = `${ME}/r2-11111111-2222-4333-8444-666666666666.png`, theirs = `${OTHER}/r2-11111111-2222-4333-8444-777777777777.png`
    const w = world({ inUse: [used], r2: { [`media/${unused}`]: PNG, [`media/${used}`]: PNG, [`media/${theirs}`]: PNG } })
    expect((await w.call({ action: 'discard', paths: [unused, used, theirs, `${ME}/old.png`] })).body).toEqual({ removed: 1 })
    expect(Object.keys(w.r2).sort()).toEqual([`media/${theirs}`, `media/${used}`].sort())
    expect(w.calls.some(c => c.url.includes('/storage/'))).toBe(false)
  })
})
