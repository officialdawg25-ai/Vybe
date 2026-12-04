// media-url: where VYBE's media is served from, and new pictures going straight to Cloudflare R2 (migration 52).
// The browser never holds an R2 or Cloudflare credential. Actions (POST, signed in):
//   sign        {paths}         for each file the caller may see (media_visible_many, with THEIR row security): a URL.
//                               A picture copied or uploaded to R2 → a signed R2 URL; a video on Stream (uploaded there,
//                               or a stored video with a ready copy) → Stream's MP4 (or its poster for '….jpg'); anything
//                               else → a Supabase Storage signed URL, as before. R2 and Stream URLs are signed for the hour
//                               (valid to the end of the next one), so everyone gets the same URL and caches can reuse it.
//   upload-url  {bytes, type}   a 15-minute PUT URL for a new picture: '<caller>/r2-<id>.<ext>' (key 'media/<path>').
//   confirm     {path}          after the PUT: the real size and first bytes are read from R2 (it must be the picture type
//                               it claims); only then is it recorded, and posts and profiles may use the path. A file
//                               that fails is deleted from R2.
//   discard     {paths}         the caller's own direct uploads that nothing uses: removed from R2 / Stream at once.
//   progress / copy-pictures / copy-videos / cleanup   admins: how much is still served from Supabase Storage; copy
//                               pictures to R2 (size and SHA-256 checked) and videos to Stream in batches; remove abandoned
//                               direct uploads. Nothing is ever deleted from Supabase Storage.
// Secrets: CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET; for videos CLOUDFLARE_STREAM_API_TOKEN.
import { json, need, preflight, service, asUser, whoami, type Deps } from '../http.ts'
import { presign } from '../sigv4.ts'
import { md5 } from '../md5.ts'
import { sniff } from './media.ts'
import { STREAM_PATH, signToken, streamKit, type StreamRow } from './stream.ts'

const R2_SECRETS = ['CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']
const PATH = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,200}$/
export const R2_PATH = /^([0-9a-f-]{36})\/r2-[0-9a-f-]{36}\.(jpg|png|webp|gif)$/
const VIDEO_EXT = /\.(mp4|mov|webm|m4v)$/i
export const IMAGE: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024
const MAX_PATHS = 100
const STORED_TTL = 3600

const inList = (xs: string[]) => `in.(${xs.map(x => `"${x.replace(/"/g, '')}"`).join(',')})`
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
const b64FromHex = (h: string) => btoa(String.fromCharCode(...(h.match(/../g) ?? []).map(x => parseInt(x, 16))))

/** The CORS rule browsers need to PUT and GET R2 objects from the app. Added to the bucket's rules, never replacing them. */
export function corsRule(origins: string[]): string {
  return `<CORSRule>${origins.map(o => `<AllowedOrigin>${o}</AllowedOrigin>`).join('')}<AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>content-type</AllowedHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule>`
}
let corsChecked = false                                   // once per function instance

export async function handleMediaUrl(req: Request, deps: Deps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in' }, 401)
  const env = deps.env
  const r2 = need(env, ...R2_SECRETS).length === 0
  const streamOn = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_STREAM_API_TOKEN)
  const body = (await req.json().catch(() => ({}))) as { action?: string; paths?: unknown; path?: unknown; bytes?: number; type?: string; limit?: number }
  const nowMs = deps.now ? deps.now() : Date.now()
  const svc = service(deps)
  const host = `${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`
  const r2url = (method: 'GET' | 'PUT' | 'HEAD' | 'DELETE', key: string, expires: number, o: { now?: number; headers?: Record<string, string>; query?: Record<string, string>; bucketOnly?: boolean } = {}) =>
    presign({ method, host, path: o.bucketOnly ? `/${env.R2_BUCKET}` : `/${env.R2_BUCKET}/${key}`, accessKeyId: env.R2_ACCESS_KEY_ID!, secretAccessKey: env.R2_SECRET_ACCESS_KEY!, expires, now: new Date(o.now ?? nowMs), headers: o.headers, query: o.query })
  const hour = Math.floor(nowMs / 3_600_000) * 3_600_000
  const isAdmin = async () => { const r = await asUser(deps, me.token).rpc('is_admin', {}); return r.ok && (await r.json()) === true }

  if (body.action === 'sign') {
    const asked = Array.isArray(body.paths) ? [...new Set(body.paths.filter((p): p is string => typeof p === 'string' && PATH.test(p)))].slice(0, MAX_PATHS) : []
    if (!asked.length) return json({ urls: {}, expires: {}, processing: [], missing: [] })
    const v = await asUser(deps, me.token).rpc('media_visible_many', { p_paths: asked })
    const see = v.ok ? ((await v.json()) as (string | { media_visible_many: string })[]).map(x => (typeof x === 'string' ? x : x.media_visible_many)) : []
    const urls: Record<string, string> = {}, expires: Record<string, number> = {}, processing: string[] = [], unsure = new Set<string>()
    const base = (p: string) => (STREAM_PATH.test(p) ? p.replace(/\.jpg$/, '') : p)

    // Videos on Stream: uploaded there directly, or stored videos with a copy.
    const videoish = see.filter(p => STREAM_PATH.test(p) || VIDEO_EXT.test(p))
    const left = new Set(see)
    if (videoish.length && streamOn) {
      const kit = streamKit(deps, nowMs)
      const byPath = new Map<string, StreamRow>((await Promise.all((await kit.rows([...new Set(videoish.map(base))])).map(kit.refresh))).map(r => [r.media_path, r]))
      const key = byPath.size ? await kit.signingKey() : null
      for (const p of videoish) {
        const row = byPath.get(base(p)), direct = STREAM_PATH.test(p), poster = direct && p.endsWith('.jpg')
        const ready = row && row.status !== 'error' && row.status !== 'uploading' && kit.host(row) && key && (poster ? row.status === 'ready' : row.mp4_ready)
        if (ready) {
          const t = await signToken(row!.uid, key!.id, key!.jwk, nowMs)
          urls[p] = `${kit.host(row!)}/${t}/${poster ? 'thumbnails/thumbnail.jpg' : 'downloads/default.mp4'}`
          expires[p] = hour + 2 * 3_600_000
          left.delete(p)
        } else if (direct) { if (row && row.status !== 'error') processing.push(p); left.delete(p) }
      }
    } else for (const p of videoish) if (STREAM_PATH.test(p)) left.delete(p)

    // Pictures in R2.
    const rest = [...left]
    if (rest.length && r2) {
      const m = await svc.rest(`/rest/v1/media_objects?select=path&path=${encodeURIComponent(inList(rest))}`)
      const inR2 = m.ok ? ((await m.json()) as { path: string }[]).map(x => x.path) : []
      for (const p of inR2) { urls[p] = await r2url('GET', `media/${p}`, 7200, { now: hour }); expires[p] = hour + 2 * 3_600_000; left.delete(p) }
    }
    for (const p of left) if (R2_PATH.test(p)) left.delete(p)          // a direct upload not checked yet: nothing to serve

    // Everything else is still in Supabase Storage.
    const stored = [...left]
    if (stored.length) {
      const s = await svc.rest('/storage/v1/object/sign/media', { method: 'POST', body: JSON.stringify({ expiresIn: STORED_TTL, paths: stored }) })
      const list = s.ok ? ((await s.json()) as { path?: string; signedURL?: string | null; error?: string | null }[]) : []
      for (const x of list) if (x.path && x.signedURL) { urls[x.path] = `${env.SUPABASE_URL}/storage/v1${x.signedURL}`; expires[x.path] = nowMs + STORED_TTL * 1000 }
      if (!s.ok) for (const p of stored) unsure.add(p)
    }
    // Definitely nothing to serve (not visible to the caller, or not found anywhere): the app stops asking.
    const missing = asked.filter(p => !urls[p] && !processing.includes(p) && !unsure.has(p))
    return json({ urls, expires, processing, missing })
  }

  if (body.action === 'discard') {
    // The member's own direct uploads that nothing uses (a picture picked and then replaced, a draft left unsaved): removed
    // from R2 or Stream at once rather than waiting for the daily sweep. Stored files go through storage as before.
    const mine = (Array.isArray(body.paths) ? body.paths : []).filter((p): p is string => typeof p === 'string' && p.startsWith(`${me.id}/`) && (R2_PATH.test(p) || (STREAM_PATH.test(p) && !p.endsWith('.jpg')))).slice(0, 20)
    let removed = 0
    for (const p of mine) {
      const u = await svc.rpc('media_in_use', { x: p })
      if (!u.ok || (await u.json()) !== false) continue
      if (R2_PATH.test(p)) {
        if (!r2) continue
        const d = await deps.fetch(await r2url('DELETE', `media/${p}`, 60), { method: 'DELETE' })
        if (d.ok || d.status === 404) { await svc.rest(`/rest/v1/media_objects?path=eq.${encodeURIComponent(p)}`, { method: 'DELETE' }); removed++ }
      } else if (streamOn) {
        const kit = streamKit(deps, nowMs)
        const row = (await kit.rows([p]))[0]
        if (!row) continue
        const d = await kit.cf(`/${row.uid}`, { method: 'DELETE' })
        if (d.ok || d.status === 404) { await svc.rest(`/rest/v1/stream_videos?media_path=eq.${encodeURIComponent(p)}`, { method: 'DELETE' }); removed++ }
      }
    }
    return json({ removed })
  }

  if (!r2) return json({ error: 'Picture storage is not set up yet.', configured: false }, 503)

  /** Make sure browsers may PUT to the bucket from the app (adds VYBE's rule to the bucket's CORS rules once). */
  const ensureCors = async () => {
    if (corsChecked) return
    const origins = [...new Set([env.APP_ORIGIN, 'https://vybe.officialdawg25.workers.dev'].filter((o): o is string => Boolean(o && /^https:\/\/[a-z0-9.-]+$/.test(o))))]
    const g = await deps.fetch(await r2url('GET', '', 60, { query: { cors: '' }, bucketOnly: true })).catch(() => null)
    if (!g) return
    const xml = g.ok ? await g.text() : ''
    if (g.ok && origins.every(o => xml.includes(o)) && xml.includes('PUT')) { corsChecked = true; return }
    if (!g.ok && g.status !== 404) return                       // no permission to read the rules: leave them alone
    const next = g.ok && xml.includes('</CORSConfiguration>') ? xml.replace('</CORSConfiguration>', `${corsRule(origins)}</CORSConfiguration>`)
      : `<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${corsRule(origins)}</CORSConfiguration>`
    const contentMd5 = b64FromHex(md5(next))
    const p = await deps.fetch(await r2url('PUT', '', 60, { query: { cors: '' }, bucketOnly: true, headers: { 'content-md5': contentMd5, 'content-type': 'application/xml' } }),
      { method: 'PUT', headers: { 'content-md5': contentMd5, 'content-type': 'application/xml' }, body: next }).catch(() => null)
    if (p?.ok) corsChecked = true
  }

  if (body.action === 'upload-url') {
    const ext = IMAGE[String(body.type)]
    const bytes = Number(body.bytes)
    if (!ext) return json({ error: 'Use a JPG, PNG, WebP or GIF picture.' }, 400)
    if (!Number.isFinite(bytes) || bytes <= 0) return json({ error: 'Choose a picture first.' }, 400)
    if (bytes > MAX_IMAGE_BYTES) return json({ error: 'Images must be 25 MB or smaller.' }, 413)
    await ensureCors()
    const path = `${me.id}/r2-${crypto.randomUUID()}.${ext}`
    return json({ url: await r2url('PUT', `media/${path}`, 900, { headers: { 'content-type': String(body.type) } }), path, headers: { 'content-type': String(body.type) } })
  }

  if (body.action === 'confirm') {
    const path = typeof body.path === 'string' ? body.path : ''
    const m = R2_PATH.exec(path)
    if (!m || m[1] !== me.id) return json({ error: 'Not your upload.' }, 403)
    const have = await svc.rest(`/rest/v1/media_objects?select=path&path=eq.${encodeURIComponent(path)}`)
    if (have.ok && ((await have.json()) as unknown[]).length) return json({ path })
    const key = `media/${path}`
    const head = await deps.fetch(await r2url('GET', key, 60), { headers: { range: 'bytes=0-63' } })
    if (head.status === 404) return json({ error: 'The upload did not arrive. Try again.' }, 409)
    if (!head.ok) return json({ error: 'Picture storage is unavailable. Try again shortly.' }, 503)
    const first = new Uint8Array(await head.arrayBuffer()).slice(0, 64)
    const total = Number((head.headers.get('content-range') ?? '').split('/')[1]) || Number(head.headers.get('content-length')) || 0
    const reject = async (error: string) => { await deps.fetch(await r2url('DELETE', key, 60), { method: 'DELETE' }).catch(() => null); return json({ error }, 400) }
    const found = sniff(first)
    const ext = m[2]
    if (!found || found.kind !== 'image' || IMAGE[found.mime] !== ext) return reject('This file is not the picture type it claims to be.')
    if (!total || total > MAX_IMAGE_BYTES) return reject('Images must be 25 MB or smaller.')
    const ins = await svc.rest('/rest/v1/media_objects', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ path, owner: me.id, bytes: total, content_type: found.mime, source: 'upload' }) })
    if (!ins.ok) return json({ error: 'Could not record the picture. Try again.' }, 500)
    return json({ path })
  }

  if (!['progress', 'copy-pictures', 'copy-videos', 'cleanup'].includes(String(body.action))) return json({ error: 'Unknown action' }, 400)
  if (!(await isAdmin())) return json({ error: 'Admins only' }, 403)
  const limit = Math.min(Math.max(Number(body.limit) || 10, 1), 25)
  const failed = (path: string, target: 'r2' | 'stream', error: string) =>
    svc.rest('/rest/v1/media_copy_failures', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ path, target, error: error.slice(0, 500) }) })

  if (body.action === 'progress') {
    const r = await svc.rpc('media_move_progress', {})
    return r.ok ? json({ progress: await r.json(), pictures: r2, videos: streamOn }) : json({ error: 'Could not read progress.' }, 500)
  }

  if (body.action === 'copy-pictures') {
    await ensureCors()
    const c = await svc.rpc('r2_copy_candidates', { p_limit: limit })
    if (!c.ok) return json({ error: 'Could not list pictures.' }, 500)
    const list = (await c.json()) as { path: string; owner: string; content_type: string }[]
    const out: Record<string, string> = {}
    for (const f of list) {
      const src = await svc.rest(`/storage/v1/object/authenticated/media/${f.path.split('/').map(encodeURIComponent).join('/')}`)
      if (!src.ok) { await failed(f.path, 'r2', `Could not read the stored file (${src.status}).`); out[f.path] = 'unreadable'; continue }
      const data = await src.arrayBuffer()
      const kind = sniff(new Uint8Array(data.slice(0, 64)))
      if (!kind || kind.kind !== 'image') { await failed(f.path, 'r2', 'The stored file is not a picture VYBE can serve.'); out[f.path] = 'not a picture'; continue }
      const sha = hex(await crypto.subtle.digest('SHA-256', data))
      const key = `media/${f.path}`
      const put = await deps.fetch(await r2url('PUT', key, 300, { headers: { 'content-type': kind.mime } }), { method: 'PUT', headers: { 'content-type': kind.mime }, body: data })
      if (!put.ok) { out[f.path] = `R2 refused the copy (${put.status})`; continue }               // retried on the next run
      const check = await deps.fetch(await r2url('HEAD', key, 60), { method: 'HEAD' })
      if (!check.ok || Number(check.headers.get('content-length')) !== data.byteLength) { out[f.path] = 'size did not match after copying'; continue }
      const ins = await svc.rest('/rest/v1/media_objects', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ path: f.path, owner: f.owner, bytes: data.byteLength, content_type: kind.mime, sha256: sha, source: 'copy' }) })
      out[f.path] = ins.ok ? 'copied' : 'copied, not recorded'
    }
    return json({ pictures: out, more: list.length === limit })
  }

  if (body.action === 'copy-videos') {
    if (!streamOn) return json({ error: 'Video streaming is not set up yet.' }, 503)
    const kit = streamKit(deps, nowMs)
    const c = await svc.rpc('stream_backfill_candidates', { p_limit: limit })
    if (!c.ok) return json({ error: 'Could not list videos.' }, 500)
    const list = (await c.json()) as { media_path: string; owner: string }[]
    const out: Record<string, string> = {}
    for (const v of list) {
      const r = await kit.ingestOne(v.media_path, v.owner)
      if (r.uid) out[v.media_path] = 'queued'
      else { out[v.media_path] = r.error!; if (/missing|refused|not supported|invalid/i.test(r.error!)) await failed(v.media_path, 'stream', r.error!) }
    }
    return json({ videos: out, more: list.length === limit })
  }

  // cleanup: direct uploads that were never used (after a day). Copies of stored files are kept.
  const o = await svc.rpc('r2_orphans', { p_limit: limit * 4 })
  if (!o.ok) return json({ error: 'Could not list unused uploads.' }, 500)
  let removed = 0
  for (const { path } of (await o.json()) as { path: string }[]) {
    const d = await deps.fetch(await r2url('DELETE', `media/${path}`, 60), { method: 'DELETE' })
    if (d.ok || d.status === 404) { await svc.rest(`/rest/v1/media_objects?path=eq.${encodeURIComponent(path)}`, { method: 'DELETE' }); removed++ }
  }
  return json({ removed })
}
