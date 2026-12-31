import { describe, expect, it } from 'vitest'
import { handleStreamVideo, signToken, signedHls } from '../../supabase/functions/_shared/handlers/stream.ts'
import type { Deps } from '../../supabase/functions/_shared/http.ts'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const UIDV = '0123456789abcdef0123456789abcdef', UID2 = 'fedcba9876543210fedcba9876543210'
const NOW = Date.parse('2026-12-04T10:20:00Z')
const SECRETS = { CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_STREAM_API_TOKEN: 'tok' }
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const JWK = btoa(JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey)))

type Row = { media_path: string; uid: string; owner: string; status: string; hls_url: string | null; mp4_ready?: boolean; checked_at: string; created_at?: string }
function world(o: { visible?: string[]; rows?: Row[]; env?: Record<string, string>; admin?: boolean; cf?: Record<string, unknown>; storedKey?: boolean; recent?: number; cfPost?: (rest: string, body: any) => unknown } = {}) {
  const calls: { url: string; method: string; auth?: string; body?: any }[] = []
  const rows = [...(o.rows ?? [])]
  let stored = o.storedKey ? { key_id: 'kid-1', jwk: JWK } : null
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = decodeURIComponent(String(input)), h = (init.headers ?? {}) as Record<string, string>, method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, auth: h.authorization, body })
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.endsWith('/auth/v1/user')) return h.authorization === 'Bearer good' ? j({ id: ME }) : j({}, 401)
    if (url.includes('/rest/v1/post_media')) {
      if (h.authorization !== 'Bearer good') return j({ message: 'must be the caller' }, 403)
      const asked = /path=in\.\((.*)\)$/.exec(url)![1].split(',').map(s => s.replace(/"/g, ''))
      return j(asked.filter(p => (o.visible ?? []).includes(p)).map(path => ({ path })))
    }
    if (url.includes('/rest/v1/rpc/media_visible_many')) {
      if (h.authorization !== 'Bearer good') return j({ message: 'must be the caller' }, 403)
      return j((body.p_paths as string[]).filter(p => (o.visible ?? []).includes(p) || p.startsWith(`${ME}/`)))
    }
    if (url.includes('/rest/v1/rpc/is_admin')) return j(Boolean(o.admin))
    if (url.includes('/rest/v1/rpc/stream_backfill_candidates')) return j([{ media_path: `${OTHER}/old.mp4`, owner: OTHER }])
    if (url.includes('/rest/v1/rpc/stream_orphans')) return j([{ media_path: `${OTHER}/gone.mp4`, uid: UID2 }])
    if (url.includes('/rest/v1/stream_videos')) {
      if (h.authorization !== 'Bearer svc') return j({}, 403)
      if (method === 'GET' && h.prefer === 'count=exact') return new Response('[]', { status: 200, headers: { 'content-range': `*/${o.recent ?? 0}` } })
      if (method === 'GET') { const asked = /media_path=in\.\((.*)\)$/.exec(url)![1].split(',').map(s => s.replace(/"/g, '')); return j(rows.filter(r => asked.includes(r.media_path))) }
      if (method === 'POST') { rows.push({ ...body, hls_url: null, checked_at: new Date(NOW).toISOString() }); return new Response(null, { status: 201 }) }
      if (method === 'PATCH') { const p = /media_path=eq\.(.*)$/.exec(url)![1]; Object.assign(rows.find(r => r.media_path === p)!, body); return new Response(null, { status: 204 }) }
      if (method === 'DELETE') return new Response(null, { status: 204 })
    }
    if (url.includes('/rest/v1/stream_signing_key')) {
      if (method === 'GET') return j(stored ? [stored] : [])
      if (!stored) stored = { key_id: body.key_id, jwk: body.jwk }
      return new Response(null, { status: 201 })
    }
    if (url.includes('/storage/v1/object/sign/media/')) return h.authorization === 'Bearer svc' ? j({ signedURL: `/object/sign/media/${url.split('/sign/media/')[1]}?token=t` }) : j({}, 403)
    if (url.startsWith('https://api.cloudflare.com/client/v4/accounts/acct/stream')) {
      if (h.authorization !== 'Bearer tok') return j({ success: false }, 403)
      const rest = url.slice('https://api.cloudflare.com/client/v4/accounts/acct/stream'.length)
      if (rest === '/copy') return j({ success: true, result: { uid: UIDV } })
      if (rest === '/keys') return j({ success: true, result: { id: 'kid-new', jwk: JWK } })
      if (method === 'DELETE') return new Response(null, { status: 200 })
      if (method === 'POST' && o.cfPost) { const out = o.cfPost(rest, body); if (out) return j(out) }
      return j(o.cf?.[rest.slice(1)] ?? { success: false }, o.cf?.[rest.slice(1)] ? 200 : 404)
    }
    return j({}, 404)
  }) as typeof fetch
  const deps: Deps = { env: { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', SUPABASE_ANON_KEY: 'anon', ...(o.env ?? SECRETS) }, fetch: f, now: () => NOW }
  const call = async (body: Record<string, unknown>, token = 'good') => { const r = await handleStreamVideo(new Request('https://x/stream-video', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), deps); return { status: r.status, body: await r.json() } }
  return { call, calls, rows }
}
const HLS = `https://customer-abc.cloudflarestream.com/${UIDV}/manifest/video.m3u8`
const row = (p: string, o: Partial<Row> = {}): Row => ({ media_path: p, uid: UIDV, owner: ME, status: 'ready', hls_url: HLS, checked_at: new Date(NOW).toISOString(), ...o })

describe('stream-video tokens', () => {
  it('signs an RS256 token for the video that verifies with the key, valid to the end of the next hour', async () => {
    const t = await signToken(UIDV, 'kid-1', JWK, NOW)
    const [h, b, s] = t.split('.')
    const dec = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString())
    expect(dec(h)).toEqual({ alg: 'RS256', kid: 'kid-1', typ: 'JWT' })
    expect(dec(b)).toEqual({ sub: UIDV, kid: 'kid-1', exp: Date.parse('2026-12-04T12:00:00Z') / 1000 })
    expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', kp.publicKey, Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${b}`))).toBe(true)
    expect(await signToken(UIDV, 'kid-1', JWK, NOW + 30 * 60_000)).toBe(t)              // same URL for the rest of the hour
  })
  it('puts the token where the video id was', () => expect(signedHls(HLS, UIDV, 'TOKEN')).toBe('https://customer-abc.cloudflarestream.com/TOKEN/manifest/video.m3u8'))
})

describe('stream-video function', () => {
  it('needs a signed-in caller and says honestly when Stream is not configured', async () => {
    expect((await world().call({ action: 'play', paths: [] }, 'bad')).status).toBe(401)
    const r = await world({ env: {} }).call({ action: 'play', paths: [] })
    expect(r.status).toBe(503); expect(r.body.configured).toBe(false)
  })
  it('ingest: only the caller’s own videos that are in a post they can see; Stream copies from a signed storage link', async () => {
    const mine = `${ME}/clip.mp4`, notInPost = `${ME}/draft.mp4`, theirs = `${OTHER}/x.mp4`, photo = `${ME}/p.webp`
    const w = world({ visible: [mine, theirs, photo] })
    const r = await w.call({ action: 'ingest', paths: [mine, notInPost, theirs, photo, '../etc/passwd'] })
    expect(r.body.videos).toEqual({ [mine]: 'queued' })
    const copy = w.calls.find(c => c.url.endsWith('/stream/copy'))!
    expect(copy.body).toMatchObject({ requireSignedURLs: true, creator: ME, meta: { name: mine } })
    expect(copy.body.url).toBe(`https://p.supabase.co/storage/v1/object/sign/media/${mine}?token=t`)
    expect(w.rows).toEqual([expect.objectContaining({ media_path: mine, uid: UIDV, owner: ME, status: 'queued' })])
    expect(w.calls.find(c => c.url.includes('/rest/v1/post_media'))!.auth).toBe('Bearer good')      // visibility under the caller's rules
    expect((await w.call({ action: 'ingest', paths: [mine] })).body.videos).toEqual({ [mine]: 'exists' })   // idempotent
  })
  it('play: signed HLS only for videos the caller may see and Stream has ready; others are left to the original file', async () => {
    const a = `${OTHER}/a.mp4`, hidden = `${OTHER}/h.mp4`, q = `${OTHER}/q.mp4`
    const w = world({ visible: [a, q], rows: [row(a), row(hidden), row(q, { status: 'queued', hls_url: null, checked_at: new Date(NOW - 5000).toISOString() })], storedKey: true })
    const r = await w.call({ action: 'play', paths: [a, hidden, q] })
    expect(Object.keys(r.body.videos)).toEqual([a])
    expect(r.body.videos[a].hls).toMatch(/^https:\/\/customer-abc\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/manifest\/video\.m3u8$/)
    expect(r.body.videos[a].hls).not.toContain(UIDV)
    expect(w.calls.some(c => c.url.endsWith(`/stream/${UIDV}`))).toBe(false)              // checked 5 s ago: not asked again yet
  })
  it('play: a queued video is re-checked with Stream and becomes ready; the signing key is created once and stored', async () => {
    const q = `${OTHER}/q.mp4`
    const w = world({ visible: [q], rows: [row(q, { status: 'queued', hls_url: null, checked_at: new Date(NOW - 60_000).toISOString() })],
      cf: { [UIDV]: { success: true, result: { readyToStream: true, playback: { hls: HLS }, input: { width: 1080, height: 1920 }, duration: 12.5 } } } })
    const r = await w.call({ action: 'play', paths: [q] })
    expect(r.body.videos[q]).toBeDefined()
    expect(w.rows[0]).toMatchObject({ status: 'ready', hls_url: HLS, width: 1080, height: 1920, duration_s: 12.5 })
    expect(w.calls.filter(c => c.url.endsWith('/stream/keys'))).toHaveLength(1)
  })
  it('play: a Stream processing error is recorded and the video stays on the original file', async () => {
    const q = `${OTHER}/q.mp4`
    const w = world({ visible: [q], rows: [row(q, { status: 'queued', hls_url: null, checked_at: new Date(NOW - 60_000).toISOString() })],
      cf: { [UIDV]: { success: true, result: { readyToStream: false, status: { state: 'error', errReasonText: 'codec' } } } } })
    expect((await w.call({ action: 'play', paths: [q] })).body.videos).toEqual({})
    expect(w.rows[0]).toMatchObject({ status: 'error', error: 'codec' })
  })
  it('backfill and cleanup are for admins only; cleanup deletes the Stream copy of a removed post, never a stored original', async () => {
    expect((await world().call({ action: 'backfill' })).status).toBe(403)
    const w = world({ admin: true })
    expect((await w.call({ action: 'backfill', limit: 5 })).body.videos).toEqual({ [`${OTHER}/old.mp4`]: 'queued' })
    expect((await w.call({ action: 'cleanup' })).body.removed).toBe(1)
    expect(w.calls.some(c => c.method === 'DELETE' && c.url.endsWith(`/stream/${UID2}`))).toBe(true)
    expect(w.calls.some(c => c.method === 'DELETE' && c.url.includes('/storage/'))).toBe(false)
  })

  it('upload-url: a one-time Cloudflare upload URL for the caller; the path is theirs and nothing touches storage', async () => {
    const w = world({ cfPost: rest => (rest === '/direct_upload' ? { success: true, result: { uid: UIDV, uploadURL: 'https://upload.cloudflarestream.com/once' } } : null) })
    const r = await w.call({ action: 'upload-url', bytes: 10_000_000, seconds: 14.2 })
    expect(r.body).toEqual({ uploadURL: 'https://upload.cloudflarestream.com/once', path: `${ME}/stream-${UIDV}` })
    const d = w.calls.find(c => c.url.endsWith('/stream/direct_upload'))!
    expect(d.body).toMatchObject({ maxDurationSeconds: 25, requireSignedURLs: true, creator: ME })
    expect(Date.parse(d.body.expiry)).toBe(NOW + 30 * 60_000)
    expect(w.rows).toEqual([expect.objectContaining({ media_path: `${ME}/stream-${UIDV}`, owner: ME, status: 'uploading' })])
    expect(w.calls.some(c => c.url.includes('/storage/'))).toBe(false)
    expect((await w.call({ action: 'upload-url', bytes: 201 * 1024 * 1024 })).status).toBe(413)
    expect((await world({ recent: 30 }).call({ action: 'upload-url', bytes: 1000 })).status).toBe(429)
  })
  it('confirm: only the uploader, only once Stream has the file; sets the poster frame', async () => {
    const path = `${ME}/stream-${UIDV}`
    const pending = world({ rows: [row(path, { status: 'uploading', hls_url: null })], cf: { [UIDV]: { success: true, result: { status: { state: 'pendingupload' } } } } })
    expect((await pending.call({ action: 'confirm', path })).status).toBe(409)
    expect(pending.rows[0].status).toBe('uploading')
    expect((await pending.call({ action: 'confirm', path: `${OTHER}/stream-${UIDV}` })).status).toBe(403)
    const posted: any[] = []
    const w = world({ rows: [row(path, { status: 'uploading', hls_url: null })], cf: { [UIDV]: { success: true, result: { status: { state: 'queued' }, playback: { hls: HLS } } } }, cfPost: (rest, b) => { posted.push([rest, b]); return { success: true } } })
    const r = await w.call({ action: 'confirm', path, thumb_pct: 0.4 })
    expect(r.body).toEqual({ path, status: 'queued' })
    expect(w.rows[0]).toMatchObject({ status: 'queued', hls_url: HLS })
    expect(posted).toEqual([[`/${UIDV}`, { thumbnailTimestampPct: 0.4 }]])
  })
  it('play: a direct upload still processing is reported as processing; a ready one gets HLS and a signed poster', async () => {
    const p = `${OTHER}/stream-${UIDV}`, q = `${OTHER}/stream-${UID2}`
    const w = world({ visible: [p, q], rows: [row(p), row(q, { uid: UID2, status: 'queued', hls_url: null })], storedKey: true })
    const r = await w.call({ action: 'play', paths: [p, q] })
    expect(r.body.processing).toEqual([q])
    expect(r.body.videos[p].poster).toMatch(/^https:\/\/customer-abc\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/thumbnails\/thumbnail\.jpg$/)
    expect(r.body.until).toBe('2026-12-04T12:00:00.000Z')
  })
  it('sign: MP4 and poster URLs for stream paths the caller may see; MP4 asked for once ready, then served', async () => {
    const p = `${OTHER}/stream-${UIDV}`, hidden = `${OTHER}/stream-${UID2}`
    const posted: string[] = []
    const w = world({ visible: [p, `${p}.jpg`], rows: [row(p, { mp4_ready: false, checked_at: new Date(NOW - 60_000).toISOString() }), row(hidden, { uid: UID2 })], storedKey: true,
      cf: { [`${UIDV}/downloads`]: { success: true, result: {} } }, cfPost: rest => { posted.push(rest); return { success: true, result: {} } } })
    const r = await w.call({ action: 'sign', paths: [p, `${p}.jpg`, hidden, `${OTHER}/x.mp4`] })
    expect(r.body.processing).toEqual([p])
    expect(r.body.urls[`${p}.jpg`]).toMatch(/\/thumbnails\/thumbnail\.jpg$/)
    expect(Object.keys(r.body.urls)).toEqual([`${p}.jpg`])
    expect(posted).toEqual([`/${UIDV}/downloads`])
    const ready = world({ visible: [p], rows: [row(p, { mp4_ready: false, checked_at: new Date(NOW - 60_000).toISOString() })], storedKey: true, cf: { [`${UIDV}/downloads`]: { success: true, result: { default: { status: 'ready' } } } } })
    const r2 = await ready.call({ action: 'sign', paths: [p] })
    expect(r2.body.urls[p]).toMatch(/^https:\/\/customer-abc\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/downloads\/default\.mp4$/)
    expect(ready.rows[0].mp4_ready).toBe(true)
    expect(ready.calls.find(c => c.url.includes('media_visible_many'))!.auth).toBe('Bearer good')
  })

  it('play: a stored video with no Stream copy starts one when it is watched, once, and never for a video that is not in a post', async () => {
    const bare = `${OTHER}/iphone.mov`
    const w = world({ visible: [bare] })
    await w.call({ action: 'play', paths: [bare, `${OTHER}/hidden.mp4`] })
    await w.call({ action: 'play', paths: [bare] })
    expect(w.calls.filter(c => c.url.endsWith('/stream/copy')).map(c => c.body.meta.name)).toEqual([bare])
    expect(w.rows).toEqual([expect.objectContaining({ media_path: bare, owner: OTHER, status: 'queued' })])
    const mine = `${ME}/draft.mp4`, d = world({})                  // visible to its owner, but in no post
    await d.call({ action: 'play', paths: [mine] })
    expect(d.calls.some(c => c.url.endsWith('/stream/copy'))).toBe(false)
  })
})
