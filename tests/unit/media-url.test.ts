import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { cdnSign, handleBrandMedia, handleMediaMove, handleMediaScan, handleMediaUrl } from '../../supabase/functions/_shared/handlers/mediaurl.ts'
import { sign as edgeSign } from '../../worker/index.ts'
import type { Deps } from '../../supabase/functions/_shared/http.ts'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const UIDV = '0123456789abcdef0123456789abcdef'
const NOW = Date.parse('2026-12-04T10:20:00Z')
const ENV = { CLOUDFLARE_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'secret', R2_BUCKET: 'vybe', CLOUDFLARE_STREAM_API_TOKEN: 'tok', APP_ORIGIN: 'https://vybe.example' }
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(200).fill(7)])
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const JWK = btoa(JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey)))
const HLS = `https://customer-abc.cloudflarestream.com/${UIDV}/manifest/video.m3u8`

type W = { visible?: string[]; objects?: { path: string }[]; streams?: any[]; r2?: Record<string, Uint8Array>; stored?: Record<string, Uint8Array>; admin?: boolean; cors?: string | null; candidates?: any[]; videoCandidates?: any[]; orphans?: string[]; inUse?: string[]; env?: Record<string, string>; files?: string[]; attachments?: Record<string, Uint8Array>; evidence?: string[]; workerKey?: string; autoOn?: boolean; brand?: Record<string, Uint8Array>; brandCopied?: string[]; brandOrphans?: string[]; scannable?: string[] }
function world(o: W = {}) {
  const calls: { url: string; method: string; auth?: string; body?: any; headers: Record<string, string> }[] = []
  const objects = [...(o.objects ?? [])] as any[], r2 = { ...(o.r2 ?? {}) }, failures: any[] = [], types: Record<string, string> = {}, autoSet: any[] = [], ran: string[] = []
  let cors = o.cors ?? null
  const brandRows: any[] = (o.brandCopied ?? []).map(path => ({ path }))
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = String(input), url = decodeURIComponent(raw), h = (init.headers ?? {}) as Record<string, string>, method = init.method ?? 'GET'
    let body: any = init.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { /* xml */ } }
    calls.push({ url, method, auth: h.authorization, body, headers: h })
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.endsWith('/auth/v1/user')) return h.authorization === 'Bearer good' ? j({ id: ME }) : j({}, 401)
    if (url.includes('/rest/v1/rpc/media_visible_many')) return h.authorization === 'Bearer good' ? j((body.p_paths as string[]).filter(p => (o.visible ?? []).includes(p) || p.startsWith(`${ME}/`))) : j({}, 403)
    if (url.includes('/rest/v1/rpc/is_admin')) return j(Boolean(o.admin))
    if (url.includes('/rest/v1/rpc/mod_scan_paths')) return h.authorization !== 'Bearer svc' ? j({}, 401) : body.p_key !== o.workerKey ? j({ code: '42501', message: 'forbidden' }, 403) : j((body.p_paths as string[]).filter(p => (o.scannable ?? []).includes(p)))
    if (url.includes('/rest/v1/rpc/r2_copy_candidates')) return j(o.candidates ?? [])
    if (url.includes('/rest/v1/rpc/brand_copy_candidates')) return j(Object.entries(o.brand ?? {}).filter(([p]) => !brandRows.some(r => r.path === p)).map(([path, b]) => ({ path, content_type: 'image/png', bytes: b.length })).slice(0, body.p_limit))
    if (url.includes('/rest/v1/rpc/brand_on_r2')) return j(h.authorization === 'Bearer svc' && brandRows.some(r => r.path === body.p) && Boolean((o.brand ?? {})[body.p]))
    if (url.includes('/rest/v1/rpc/brand_orphans')) return j((o.brandOrphans ?? []).map(path => ({ path })))
    if (url.includes('/rest/v1/brand_objects')) { if (method === 'POST') brandRows.push(body); return new Response(null, { status: method === 'POST' ? 201 : 204 }) }
    if (url.includes('/storage/v1/object/authenticated/brand/')) { const p = url.split('/authenticated/brand/')[1]; const b = (o.brand ?? {})[p]; return b ? new Response(b as unknown as BodyInit, { status: 200 }) : j({}, 404) }
    if (url.includes('/rest/v1/rpc/stream_backfill_candidates')) return j(o.videoCandidates ?? [])
    if (url.includes('/rest/v1/rpc/r2_orphans')) return j((o.orphans ?? []).map(path => ({ path })))
    if (url.includes('/rest/v1/rpc/media_in_use')) return j((o.inUse ?? []).includes(body.x))
    if (url.includes('/rest/v1/rpc/media_move_progress')) return j([{ kind: 'pictures', moved: 1, remaining: 2, failed: 0 }])
    if (url.includes('/rest/v1/rpc/media_auto_state')) return j([{ enabled: Boolean(o.autoOn), changed_at: null, last_run_at: null, last_result: null }])
    if (url.includes('/rest/v1/rpc/media_auto_set')) { autoSet.push(body); return new Response(null, { status: 204 }) }
    if (url.includes('/rest/v1/rpc/media_auto_ran')) { ran.push(body.p_result); return new Response(null, { status: 204 }) }
    if (url.includes('/rest/v1/rpc/media_worker_ok')) return j(h.authorization === 'Bearer svc' && body.p_key === o.workerKey && Boolean(o.autoOn))
    if (url.includes('/rest/v1/rpc/evidence_visible')) return j(h.authorization === 'Bearer good' && (o.evidence ?? []).includes(body.p))
    if (url.includes('/rest/v1/rpc/attachment_visible')) return j(h.authorization === 'Bearer good' && (body.p.startsWith(`${ME}/`) || (o.files ?? []).includes(body.p)))
    if (url.includes('/rest/v1/media_objects')) {
      if (h.authorization !== 'Bearer svc') return j({}, 403)
      if (method === 'POST') { objects.push(body); return new Response(null, { status: 201 }) }
      if (method === 'DELETE') return new Response(null, { status: 204 })
      const m = /path=in\.\((.*)\)$/.exec(url), eq = /path=eq\.(.*)$/.exec(url)
      const asked = m ? m[1].split(',').map(s => s.replace(/"/g, '')) : [eq![1]]
      const bucket = /bucket=eq\.([a-z]+)/.exec(url)?.[1]
      return j(objects.filter(x => asked.includes(x.path) && (!bucket || (x.bucket ?? 'media') === bucket)).map(x => ({ path: x.path, bucket: x.bucket ?? 'media' })))
    }
    if (url.includes('/rest/v1/media_copy_failures')) { failures.push(body); return new Response(null, { status: 201 }) }
    if (url.includes('/rest/v1/stream_videos')) {
      if (method === 'GET') { const asked = /media_path=in\.\((.*)\)$/.exec(url)![1].split(',').map(s => s.replace(/"/g, '')); return j((o.streams ?? []).filter(r => asked.includes(r.media_path))) }
      return new Response(null, { status: 201 })
    }
    if (url.includes('/rest/v1/stream_signing_key')) return j([{ key_id: 'kid-1', jwk: JWK }])
    if (url.endsWith('/storage/v1/object/sign/media') && method === 'POST') return h.authorization === 'Bearer svc' ? j((body.paths as string[]).map(p => ({ path: p, signedURL: `/object/sign/media/${p}?token=s`, error: null }))) : j({}, 403)
    if (url.includes('/storage/v1/object/sign/media/')) return j({ signedURL: `/object/sign/media/${url.split('/sign/media/')[1]}?token=t` })
    if (url.includes('/storage/v1/object/sign/attachments/')) return h.authorization === 'Bearer svc' ? j({ signedURL: `/object/sign/attachments/${url.split('/sign/attachments/')[1]}?token=a` }) : j({}, 403)
    if (url.includes('/storage/v1/object/authenticated/attachments/')) { const p = url.split('/authenticated/attachments/')[1]; const b = (o.attachments ?? {})[p]; return b ? new Response(b as unknown as BodyInit, { status: 200 }) : j({}, 404) }
    if (url.includes('/storage/v1/object/authenticated/media/')) { const p = url.split('/authenticated/media/')[1]; const b = (o.stored ?? {})[p]; return b ? new Response(b as unknown as BodyInit, { status: 200 }) : j({}, 404) }
    if (url.startsWith('https://acct.r2.cloudflarestorage.com/vybe')) {
      const u = new URL(raw)
      if (u.searchParams.has('cors')) { if (method === 'PUT') { cors = String(init.body); return new Response('', { status: 200 }) } return cors ? new Response(cors, { status: 200 }) : new Response('<Error><Code>NoSuchCORSConfiguration</Code></Error>', { status: 404 }) }
      const key = decodeURIComponent(u.pathname.slice('/vybe/'.length))
      if (method === 'PUT') { r2[key] = new Uint8Array(init.body as ArrayBuffer); if (h['content-type']) types[key] = h['content-type']; return new Response('', { status: 200 }) }
      if (method === 'DELETE') { delete r2[key]; return new Response(null, { status: 204 }) }
      const b = r2[key]; if (!b) return new Response('', { status: 404 })
      if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(b.length) } })
      return new Response(b.slice(0, 64) as unknown as BodyInit, { status: 206, headers: { 'content-range': `bytes 0-63/${b.length}`, ...(types[key] ? { 'content-type': types[key] } : {}) } })
    }
    if (url.startsWith('https://api.cloudflare.com/client/v4/accounts/acct/stream')) {
      if (url.endsWith('/copy')) return j({ success: true, result: { uid: UIDV } })
      return j({ success: false }, 404)
    }
    return j({}, 404)
  }) as typeof fetch
  const deps: Deps = { env: { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', SUPABASE_ANON_KEY: 'anon', ...(o.env ?? ENV) }, fetch: f, now: () => NOW }
  const call = async (body: Record<string, unknown>, token = 'good') => { const r = await handleMediaUrl(new Request('https://x/media-url', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), deps); return { status: r.status, body: await r.json() } }
  const move = async (key: string) => { const r = await handleMediaMove(new Request('https://x/media-move', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' }), deps); return { status: r.status, body: await r.json() } }
  const brandGet = async (path: string, d: Partial<Deps> = {}) => handleBrandMedia(new Request(`https://p.supabase.co/functions/v1/brand-media/${path}`), { ...deps, ...d })
  const scan = async (key: string, paths: unknown) => { const r = await handleMediaScan(new Request('https://x/media-scan', { method: 'POST', headers: { 'x-worker-key': key }, body: JSON.stringify({ paths }) }), deps); return { status: r.status, body: await r.json() } }
  return { scan, call, move, calls, objects, r2, failures, types, autoSet, ran, cors: () => cors, brandRows, brandGet }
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

  it('with the media edge key installed, R2 files are signed as edge links on the app\'s own address (same check, same lifetime)', async () => {
    const copied = `${OTHER}/b.jpg`, hidden = `${OTHER}/secret.jpg`
    const w = world({ visible: [copied], objects: [{ path: copied }], env: { ...ENV, MEDIA_CDN_KEY: 'k'.repeat(40) } })
    const r = await w.call({ action: 'sign', paths: [copied, hidden] })
    const e = Date.parse('2026-12-04T12:00:00Z') / 1000
    expect(r.body.urls[copied]).toBe(`https://vybe.officialdawg25.workers.dev/m/media/${copied}?e=${e}&s=${await cdnSign('k'.repeat(40), `media/${copied}`, e)}`)
    expect(r.body.urls[hidden]).toBeUndefined()
    expect(await edgeSign('k'.repeat(40), `media/${copied}`, e)).toBe(await cdnSign('k'.repeat(40), `media/${copied}`, e))   // both sides agree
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
    expect(w.objects).toEqual([{ path: good, owner: ME, bytes: PNG.length, content_type: 'image/png', source: 'upload', bucket: 'media' }])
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
    for (const action of ['progress', 'copy-pictures', 'copy-videos', 'cleanup', 'auto']) expect((await world().call({ action })).status).toBe(403)
  })
  it('copy-pictures: copies the stored bytes to R2 under the same path, checks size, records SHA-256; never deletes from storage', async () => {
    const p = `${OTHER}/old.png`
    const w = world({ admin: true, candidates: [{ path: p, owner: OTHER, content_type: 'image/png' }], stored: { [p]: PNG } })
    const r = await w.call({ action: 'copy-pictures', limit: 5 })
    expect(r.body.pictures).toEqual({ [p]: 'copied' })
    expect([...w.r2[`media/${p}`]]).toEqual([...PNG])
    expect(w.objects).toEqual([{ path: p, owner: OTHER, bytes: PNG.length, content_type: 'image/png', sha256: createHash('sha256').update(PNG).digest('hex'), source: 'copy', bucket: 'media' }])
    expect(w.calls.some(c => c.method === 'DELETE' && c.url.includes('/storage/'))).toBe(false)
  })
  it('copy-pictures: a stored file that is not a picture is set aside, not copied', async () => {
    const p = `${OTHER}/weird.jpg`
    const w = world({ admin: true, candidates: [{ path: p, owner: OTHER, content_type: 'image/jpeg' }], stored: { [p]: new Uint8Array([1, 2, 3, 4]) } })
    expect((await w.call({ action: 'copy-pictures' })).body.pictures).toEqual({ [p]: 'not a picture, sound or video' })
    expect(w.failures).toEqual([expect.objectContaining({ path: p, target: 'r2' })])
    expect(w.r2[`media/${p}`]).toBeUndefined()
  })
  it('copy-pictures copies stored videos to R2 too (migration 105), only when the bytes are really a video', async () => {
    const mp4 = `${OTHER}/clip.mp4`, webm = `${OTHER}/clip.webm`, fake = `${OTHER}/fake.mp4`
    const MP4 = new Uint8Array([0, 0, 0, 0x20, ...[...'ftypisom'].map(c => c.charCodeAt(0)), ...new Array(48).fill(7)])
    const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(60).fill(5)])
    const w = world({ admin: true, candidates: [
      { bucket: 'media', path: mp4, owner: OTHER, content_type: 'video/mp4', bytes: MP4.length },
      { bucket: 'media', path: webm, owner: OTHER, content_type: 'video/webm', bytes: WEBM.length },
      { bucket: 'media', path: fake, owner: OTHER, content_type: 'video/mp4', bytes: 4 }],
      stored: { [mp4]: MP4, [webm]: WEBM, [fake]: new Uint8Array([1, 2, 3, 4]) } })
    expect((await w.call({ action: 'copy-pictures', limit: 5 })).body.pictures).toEqual({ [mp4]: 'copied', [webm]: 'copied', [fake]: 'not a picture, sound or video' })
    expect(w.objects.map(x => [x.path, x.content_type])).toEqual([[mp4, 'video/mp4'], [webm, 'video/webm']])
    expect(w.r2[`media/${fake}`]).toBeUndefined()
    expect(w.calls.some(c => c.method === 'DELETE' && c.url.includes('/storage/'))).toBe(false)
  })
  it('copy-videos: every stored video in use is copied to Stream server to server', async () => {
    const v = `${OTHER}/note.webm`
    const w = world({ admin: true, videoCandidates: [{ media_path: v, owner: OTHER }] })
    expect((await w.call({ action: 'copy-videos' })).body.videos).toEqual({ [v]: 'queued' })
    expect(w.calls.find(c => c.url.endsWith('/stream/copy'))!.body).toMatchObject({ requireSignedURLs: true, creator: OTHER })
  })
  it('copy-videos hands Stream the R2 copy when there is one, so the video is not read out of Supabase Storage', async () => {
    const v = `${OTHER}/clip.mp4`, old = `${OTHER}/old.mp4`
    const MP4 = new Uint8Array([0, 0, 0, 0x20, ...[...'ftypisom'].map(c => c.charCodeAt(0)), ...new Array(48).fill(7)])
    const w = world({ admin: true, candidates: [{ bucket: 'media', path: v, owner: OTHER, content_type: 'video/mp4', bytes: MP4.length }], stored: { [v]: MP4 },
      videoCandidates: [{ media_path: v, owner: OTHER }, { media_path: old, owner: OTHER }] })
    await w.call({ action: 'copy-pictures' })
    expect((await w.call({ action: 'copy-videos' })).body.videos).toEqual({ [v]: 'queued', [old]: 'queued' })
    const sent = w.calls.filter(c => c.url.endsWith('/stream/copy')).map(c => c.body.url as string)
    expect(sent[0]).toMatch(new RegExp(`^https://acct\\.r2\\.cloudflarestorage\\.com/vybe/media/${v}\\?.*X-Amz-Expires=3600`))
    expect(sent[1]).toBe(`https://p.supabase.co/storage/v1/object/sign/media/${old}?token=t`)      // not copied yet: from storage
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

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, ...new Array(300).fill(1)])
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(100).fill(2)])

describe('media-url sounds and chat files straight to R2 (migration 53)', () => {
  it('voice notes and songs: an audio PUT URL under media/; the bytes must be a sound; recorded with its type', async () => {
    const w = world()
    const u = await w.call({ action: 'upload-url', kind: 'audio', type: 'audio/webm', bytes: 40_000 })
    expect(u.body.path).toMatch(new RegExp(`^${ME}/r2-[0-9a-f-]{36}\\.weba$`))           // never '.webm': that reads as a video
    expect(u.body.url).toContain('/vybe/media/')
    expect((await w.call({ action: 'upload-url', kind: 'audio', type: 'audio/webm', bytes: 60 * 1024 * 1024 })).status).toBe(413)
    expect((await w.call({ action: 'upload-url', kind: 'audio', type: 'video/mp4', bytes: 10 })).status).toBe(400)
    const note = `${ME}/r2-11111111-2222-4333-8444-555555555555.weba`, song = `${ME}/r2-11111111-2222-4333-8444-666666666666.mp3`, fake = `${ME}/r2-11111111-2222-4333-8444-777777777777.mp3`
    w.r2[`media/${note}`] = WEBM; w.types[`media/${note}`] = 'audio/webm'
    w.r2[`media/${song}`] = MP3
    w.r2[`media/${fake}`] = PNG
    expect((await w.call({ action: 'confirm', kind: 'audio', path: note })).body).toEqual({ path: note })
    expect((await w.call({ action: 'confirm', kind: 'audio', path: song })).body).toEqual({ path: song })
    expect((await w.call({ action: 'confirm', kind: 'audio', path: fake })).status).toBe(400)
    expect(w.r2[`media/${fake}`]).toBeUndefined()
    expect(w.objects.map(x => [x.path, x.content_type, x.bucket])).toEqual([[note, 'audio/webm', 'media'], [song, 'audio/mpeg', 'media']])
  })
  it('videos (when Stream will not take them): an MP4/MOV/WebM PUT URL under media/; the bytes must be a video; recorded', async () => {
    const w = world()
    const u = await w.call({ action: 'upload-url', kind: 'video', type: 'video/mp4', bytes: 8_000_000 })
    expect(u.body.path).toMatch(new RegExp(`^${ME}/r2-[0-9a-f-]{36}\\.mp4$`))
    expect(u.body.url).toContain('/vybe/media/')
    expect((await w.call({ action: 'upload-url', kind: 'video', type: 'video/mp4', bytes: 201 * 1024 * 1024 })).status).toBe(413)
    expect((await w.call({ action: 'upload-url', kind: 'video', type: 'video/mp4', bytes: 120 * 1024 * 1024 })).status).toBe(200)
    expect((await w.call({ action: 'upload-url', kind: 'video', type: 'image/png', bytes: 10 })).status).toBe(400)
    const MP4 = new Uint8Array([0, 0, 0, 0x20, ...[...'ftypisom'].map(c => c.charCodeAt(0)), ...new Array(80).fill(3)])
    const vid = `${ME}/r2-11111111-2222-4333-8444-555555555555.mp4`, web = `${ME}/r2-11111111-2222-4333-8444-666666666666.webm`, fake = `${ME}/r2-11111111-2222-4333-8444-777777777777.mp4`
    w.r2[`media/${vid}`] = MP4; w.r2[`media/${web}`] = WEBM; w.r2[`media/${fake}`] = PNG
    expect((await w.call({ action: 'confirm', kind: 'video', path: vid })).body).toEqual({ path: vid })
    expect((await w.call({ action: 'confirm', kind: 'video', path: web })).body).toEqual({ path: web })
    expect((await w.call({ action: 'confirm', kind: 'video', path: fake })).status).toBe(400)
    expect(w.r2[`media/${fake}`]).toBeUndefined()
    expect(w.objects.map(x => [x.path, x.content_type])).toEqual([[vid, 'video/mp4'], [web, 'video/webm']])
  })
  it('chat files: any type but programs, up to 200 MB, under attachments/; recorded with the type it was sent as', async () => {
    const w = world()
    const u = await w.call({ action: 'upload-url', kind: 'file', type: 'application/pdf', name: 'x.pdf', bytes: 5_000_000 })
    expect(u.body.path).toMatch(new RegExp(`^${ME}/r2-[0-9a-f-]{36}\\.pdf$`))
    expect(u.body.url).toContain('/vybe/attachments/')
    expect(u.body.headers).toEqual({ 'content-type': 'application/pdf' })
    expect((await w.call({ action: 'upload-url', kind: 'file', type: 'application/octet-stream', name: 'x.exe', bytes: 10 })).status).toBe(400)
    expect((await w.call({ action: 'upload-url', kind: 'file', type: 'application/zip', name: 'x.zip', bytes: 300 * 1024 * 1024 })).status).toBe(413)
    const enc = `${ME}/r2-11111111-2222-4333-8444-555555555555.enc`
    w.r2[`attachments/${enc}`] = new Uint8Array(500).fill(9); w.types[`attachments/${enc}`] = 'application/octet-stream'
    expect((await w.call({ action: 'confirm', kind: 'file', path: enc })).body).toEqual({ path: enc })
    expect(w.objects).toEqual([{ path: enc, owner: ME, bytes: 500, content_type: 'application/octet-stream', source: 'upload', bucket: 'attachments' }])
  })
  it('verification evidence: PDF or picture up to 10 MB, private bucket under evidence/, bytes checked; a link only for the request owner or staff', async () => {
    const w = world()
    const u = await w.call({ action: 'upload-url', kind: 'evidence', type: 'application/pdf', bytes: 2_000_000 })
    expect(u.body.path).toMatch(new RegExp(`^${ME}/r2-[0-9a-f-]{36}\\.pdf$`))
    expect(u.body.url).toContain('/vybe/evidence/')
    expect((await w.call({ action: 'upload-url', kind: 'evidence', type: 'application/zip', bytes: 10 })).status).toBe(400)
    expect((await w.call({ action: 'upload-url', kind: 'evidence', type: 'application/pdf', bytes: 11 * 1024 * 1024 })).status).toBe(413)
    const pdf = `${ME}/r2-11111111-2222-4333-8444-555555555555.pdf`, fake = `${ME}/r2-11111111-2222-4333-8444-666666666666.pdf`
    w.r2[`evidence/${pdf}`] = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, ...new Array(100).fill(1)])
    w.r2[`evidence/${fake}`] = PNG
    expect((await w.call({ action: 'confirm', kind: 'evidence', path: pdf })).body).toEqual({ path: pdf })
    expect(w.objects).toEqual([{ path: pdf, owner: ME, bytes: 108, content_type: 'application/pdf', source: 'upload', bucket: 'evidence' }])
    expect((await w.call({ action: 'confirm', kind: 'evidence', path: fake })).status).toBe(400)
    expect(w.r2[`evidence/${fake}`]).toBeUndefined()
    const v = world({ evidence: [pdf] })
    const ok = await v.call({ action: 'evidence', path: pdf })
    expect(ok.body.url).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/vybe\/evidence\//)
    expect(ok.body.url).toContain('X-Amz-Expires=600')
    expect((await v.call({ action: 'evidence', path: `${OTHER}/r2-11111111-2222-4333-8444-555555555555.pdf` })).status).toBe(404)
    expect((await v.call({ action: 'evidence', path: '../media/x' })).status).toBe(404)
  })
  it('file: only the sender or the conversation gets a link; from R2 once copied (saved under its name), else from storage', async () => {
    const onR2 = `${OTHER}/r2-11111111-2222-4333-8444-555555555555.pdf`, old = `${OTHER}/doc.pdf`, hidden = `${OTHER}/secret.pdf`
    const w = world({ files: [onR2, old], objects: [{ path: onR2, bucket: 'attachments' }] as any })
    const a = await w.call({ action: 'file', path: onR2, name: 'Rider "v2".pdf' })
    expect(a.body.url).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/vybe\/attachments\//)
    expect(decodeURIComponent(a.body.url)).toContain('response-content-disposition=attachment; filename="Rider v2.pdf"')
    expect(a.body.url).toContain('X-Amz-Expires=600')
    const b = await w.call({ action: 'file', path: old, name: 'doc.pdf' })
    expect(b.body.url).toBe(`https://p.supabase.co/storage/v1/object/sign/attachments/${old}?token=a&download=doc.pdf`)
    expect((await w.call({ action: 'file', path: hidden })).status).toBe(404)
  })
  it('copy-pictures also copies sounds (to media/) and chat files (to attachments/), keeping their paths', async () => {
    const song = `${OTHER}/song.mp3`, doc = `${OTHER}/doc.pdf`
    const w = world({ admin: true, candidates: [{ bucket: 'media', path: song, owner: OTHER, content_type: 'audio/mpeg', bytes: MP3.length }, { bucket: 'attachments', path: doc, owner: OTHER, content_type: 'application/pdf', bytes: 400 }],
      stored: { [song]: MP3 }, attachments: { [doc]: new Uint8Array(400).fill(3) } })
    expect((await w.call({ action: 'copy-pictures' })).body.pictures).toEqual({ [song]: 'copied', [doc]: 'copied' })
    expect([...w.r2[`media/${song}`]]).toEqual([...MP3])
    expect(w.r2[`attachments/${doc}`].length).toBe(400)
    expect(w.objects.map(x => [x.path, x.bucket, x.content_type])).toEqual([[song, 'media', 'audio/mpeg'], [doc, 'attachments', 'application/pdf']])
    expect(w.calls.some(c => c.method === 'DELETE' && c.url.includes('/storage/'))).toBe(false)
  })
})

describe('automatic copying (migration 53)', () => {
  it('an admin turns it on or off; the database is given this project’s media-move address', async () => {
    const w = world({ admin: true })
    expect((await w.call({ action: 'auto', on: true })).body).toEqual({ enabled: true })
    expect(w.autoSet).toEqual([{ p_on: true, p_by: ME, p_url: 'https://p.supabase.co/functions/v1/media-move' }])
    expect((await w.call({ action: 'progress' })).body.auto).toMatchObject({ enabled: false })
  })
  it('media-move runs a batch only with the database’s worker key while the switch is on, and records what it did', async () => {
    const key = 'k'.repeat(64), p = `${OTHER}/old.png`
    expect((await world({ workerKey: key, autoOn: true }).move('short')).status).toBe(401)
    expect((await world({ workerKey: key, autoOn: false }).move(key)).status).toBe(401)
    expect((await world({ workerKey: key, autoOn: true }).move('x'.repeat(64))).status).toBe(401)
    const w = world({ workerKey: key, autoOn: true, candidates: [{ bucket: 'media', path: p, owner: OTHER, content_type: 'image/png', bytes: PNG.length }], stored: { [p]: PNG } })
    const r = await w.move(key)
    expect(r.status).toBe(200)
    expect(r.body.files).toEqual({ [p]: 'copied' })
    expect(w.ran).toEqual(['1 files copied · 0 videos sent'])
  })
})

describe('brand media on R2', () => {
  const hero = 'hero/11111111-2222-4333-8444-555555555555.png', promo = 'promo/o-11111111-2222-4333-8444-555555555555/22222222-2222-4333-8444-555555555555.jpg'
  it('copy-pictures copies brand files after members\' files, checks their bytes, records them; nothing is deleted from storage', async () => {
    const w = world({ admin: true, brand: { [hero]: PNG, [promo]: PNG } })
    const r = await w.call({ action: 'copy-pictures', limit: 5 })
    // A picture saved under another picture's extension (PNG bytes named .jpg) is copied under its real type.
    expect(r.body.pictures).toEqual({ [hero]: 'copied', [promo]: 'copied' })
    expect(w.r2[`brand/${hero}`]).toEqual(PNG)
    expect(w.r2[`brand/${promo}`]).toEqual(PNG)
    expect(w.brandRows.map(x => [x.path, x.content_type])).toEqual([[hero, 'image/png'], [promo, 'image/png']])
    expect(w.brandRows[0].sha256).toBe(createHash('sha256').update(PNG).digest('hex'))
    expect(w.failures).toEqual([])
    expect(w.calls.some(c => c.method === 'DELETE' && c.url.includes('/storage/'))).toBe(false)
  })
  it('serves a copied brand file from R2 (signed for the hour, same URL for everyone), anything else from the public bucket', async () => {
    const w = world({ brand: { [hero]: PNG, [promo]: PNG }, brandCopied: [hero] })
    const a = await w.brandGet(hero), b = await w.brandGet(hero)
    expect(a.status).toBe(302)
    expect(a.headers.get('location')).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/vybe\/brand\/hero\/.*X-Amz-Expires=7200/)
    expect(a.headers.get('location')).toBe(b.headers.get('location'))
    expect(a.headers.get('cache-control')).toMatch(/public, max-age=\d+/)
    const c = await w.brandGet(promo)
    expect(c.headers.get('location')).toBe(`https://p.supabase.co/storage/v1/object/public/brand/${promo}`)
  })
  it('only brand paths are served; members\' media and odd paths are refused; without R2 it falls back to the bucket', async () => {
    const w = world({ brand: { [hero]: PNG }, brandCopied: [hero] })
    for (const p of [`${ME}/a.jpg`, '../media/x.png', 'hero/x.png', 'hero/11111111-2222-4333-8444-555555555555.exe']) expect((await w.brandGet(p)).status).toBe(404)
    const off = await w.brandGet(hero, { env: { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' } })
    expect(off.headers.get('location')).toBe(`https://p.supabase.co/storage/v1/object/public/brand/${hero}`)
  })
  it('a creative removed from the bucket is no longer served from R2, and the clean-up clears its copy', async () => {
    const w = world({ admin: true, brand: {}, brandCopied: [hero], brandOrphans: [hero], r2: { [`brand/${hero}`]: PNG } })
    expect((await w.brandGet(hero)).headers.get('location')).toContain('/storage/v1/object/public/brand/')
    expect((await w.call({ action: 'cleanup' })).body.removed).toBe(1)
    expect(w.r2[`brand/${hero}`]).toBeUndefined()
  })
})

describe('media-scan (the safety scanner)', () => {
  const KEY = 'k'.repeat(40)
  it('refuses without the worker key, and signs only what the database releases', async () => {
    const pic = `${OTHER}/a.webp`, copied = `${OTHER}/b.jpg`, other = `${OTHER}/published.jpg`
    const w = world({ workerKey: KEY, scannable: [pic, copied], objects: [{ path: copied }] })
    expect((await w.scan('short', [pic])).status).toBe(403)
    expect((await w.scan('x'.repeat(40), [pic])).status).toBe(403)
    const r = await w.scan(KEY, [pic, copied, other, '../etc'])
    expect(r.status).toBe(200)
    expect(Object.keys(r.body.items).sort()).toEqual([copied, pic].sort())
    expect(r.body.items[pic]).toEqual({ kind: 'file', url: `https://p.supabase.co/storage/v1/object/sign/media/${pic}?token=s` })
    expect(r.body.items[copied].url).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/vybe\/media\//)
    expect(r.body.items[copied].url).toContain('X-Amz-Expires=600')
    // the service key, never the worker key, talks to the database
    expect(w.calls.filter(c => c.url.includes('/rest/v1/')).every(c => c.auth === 'Bearer svc')).toBe(true)
  })
  it('a Stream video: MP4 + poster + duration when ready; still processing → listed, not signed', async () => {
    const ready = `${OTHER}/stream-${UIDV}`, busy = `${OTHER}/stream-${'f'.repeat(32)}`
    const w = world({ workerKey: KEY, scannable: [ready, busy], streams: [sr(ready, { duration_s: 12 }), sr(busy, { uid: 'f'.repeat(32), status: 'queued', mp4_ready: false, checked_at: new Date(NOW).toISOString() })] })
    const r = await w.scan(KEY, [ready, busy])
    expect(r.body.items[ready]).toMatchObject({ kind: 'stream', duration: 12 })
    expect(r.body.items[ready].mp4).toMatch(/^https:\/\/customer-abc\.cloudflarestream\.com\/[^/]+\/downloads\/default\.mp4$/)
    expect(r.body.items[ready].poster).toMatch(/\/thumbnails\/thumbnail\.jpg$/)
    expect(r.body.processing).toEqual([busy])
    expect(r.body.items[busy]).toBeUndefined()
  })
})
