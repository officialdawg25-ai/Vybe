// media-url: where VYBE's media is served from, and new pictures, sounds and chat files going straight to Cloudflare R2
// (migrations 52 and 53).
// The browser never holds an R2 or Cloudflare credential. Actions (POST, signed in):
//   sign        {paths}         for each file the caller may see (media_visible_many, with THEIR row security): a URL.
//                               A picture copied or uploaded to R2 → a signed R2 URL; a video on Stream (uploaded there,
//                               or a stored video with a ready copy) → Stream's MP4 (or its poster for '….jpg'); anything
//                               else → a Supabase Storage signed URL, as before. R2 and Stream URLs are signed for the hour
//                               (valid to the end of the next one), so everyone gets the same URL and caches can reuse it.
//   upload-url  {bytes, type, kind?, name?}   a 15-minute PUT URL for a new file: '<caller>/r2-<id>.<ext>'. kind 'image'
//                               (default) or 'audio' (voice notes, songs): key 'media/<path>'; kind 'file' (a chat file, plain
//                               or encrypted): key 'attachments/<path>'.
//   confirm     {path, kind?}   after the PUT: the real size and first bytes are read from R2 (a picture or sound must be the
//                               type it claims); only then is it recorded, and the app may use the path. A file that fails
//                               is deleted from R2.
//   file        {path, name?}   a chat file the caller may open (attachment_visible, as THEM): a 10-minute download link
//                               (from R2, or from Supabase Storage if it has not been copied yet), saved under its name.
//   discard     {paths}         the caller's own direct uploads that nothing uses: removed from R2 / Stream at once.
//   progress / copy-pictures / copy-videos / cleanup / auto   admins: how much is still served from Supabase Storage;
//                               copy pictures, sounds and chat files to R2 (size checked, SHA-256 recorded; big files in
//                               parts) and videos to Stream in batches; remove abandoned direct uploads; turn automatic
//                               copying on or off. Nothing is ever deleted from Supabase Storage.
// media-move (handleMediaMove): the automatic copying itself, called by the database every 5 minutes while it is on, with
// the worker key only the database holds.
// Secrets: CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET; for videos CLOUDFLARE_STREAM_API_TOKEN.
import { json, need, preflight, service, asUser, whoami, type Deps } from '../http.ts'
import { presign } from '../sigv4.ts'
import { md5 } from '../md5.ts'
import { sniff } from './media.ts'
import { STREAM_PATH, signToken, streamKit, type StreamRow } from './stream.ts'
import { sniffAudio } from './r2media.ts'

const R2_SECRETS = ['CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']
const PATH = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,200}$/
export const R2_PATH = /^([0-9a-f-]{36})\/r2-[0-9a-f-]{36}\.([a-z0-9]{1,8})$/
const VIDEO_EXT = /\.(mp4|mov|webm|m4v)$/i
export const IMAGE: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024
/** Voice notes and songs (the app's own limit for songs is 50 MB). */
export const AUDIO_TYPES: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/flac': 'flac', 'audio/webm': 'weba' }
export const MAX_SOUND_BYTES = 50 * 1024 * 1024
/** Chat files: the same limit and the same refused program types as the attachments bucket. */
export const MAX_FILE_BYTES = 200 * 1024 * 1024
const BLOCKED_EXT = /^(exe|msi|bat|cmd|com|scr|pif|js|jse|vbs|vbe|wsf|ps1|apk|jar|sh|dll|app|dmg|lnk|hta|reg|iso)$/i
const MIME = /^[a-z]+\/[A-Za-z0-9.+-]{1,100}$/
/** Copies bigger than this go to R2 in 16 MB parts, read from storage piece by piece (the function never holds it all). */
const PART = 16 * 1024 * 1024
type Kind = 'image' | 'audio' | 'file' | 'evidence' | 'video'
/** Videos stored in R2 (played as a plain MP4/WebM): used when Cloudflare Stream will not take an upload, so posting a video
 *  never depends on Stream alone. Same 200 MB limit as the app's video limit. */
export const VIDEO_TYPES: Record<string, string> = { 'video/mp4': 'mp4', 'video/x-m4v': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' }
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024
/** Verification evidence (migration 86): documents and pictures, private bucket only, under 'evidence/<path>'. */
export const EVIDENCE_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024
const isPdf = (b: Uint8Array) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d
const kindOf = (k: unknown): Kind => (k === 'audio' || k === 'file' || k === 'evidence' || k === 'video' ? k : 'image')
const keyOf = (bucket: string, path: string) => `${bucket === 'attachments' ? 'attachments' : bucket === 'evidence' ? 'evidence' : bucket === 'brand' ? 'brand' : 'media'}/${path}`
const bucketOf = (kind: Kind) => (kind === 'file' ? 'attachments' : kind === 'evidence' ? 'evidence' : 'media')
/** Brand files (hero, billboard and promo creatives, Discover tile covers, admin music): public, under 'brand/<path>' in R2. */
export const BRAND_PATH = /^(hero|promo|music|discover)\/(o-[0-9a-f-]{36}\/)?[0-9a-f-]{36}\.(jpg|png|webp|mp4|webm|mp3|m4a|ogg)$/
export const BRAND_TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/x-m4a', ogg: 'audio/ogg' }
/** Whether the first bytes of a brand file are the type its name says. */
export function brandBytesOk(ext: string, first: Uint8Array): boolean {
  const t = BRAND_TYPES[ext]
  if (!t) return false
  const s = sniff(first)
  if (t.startsWith('image/')) return s?.kind === 'image' && s.mime === t
  if (t.startsWith('video/')) return s?.kind === 'video' && (t === 'video/webm' ? s.mime === 'video/webm' : s.mime !== 'video/webm')
  return Boolean(sniffAudio(first)) || (ext === 'm4a' && s?.mime === 'video/mp4')
}
const ebml = (b: Uint8Array) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3
const MAX_PATHS = 100
export const PART_BYTES = 8 * 1024 * 1024
const STORED_TTL = 3600

/**
 * Links through VYBE's media edge (worker/index.ts) instead of straight to R2, once MEDIA_CDN_KEY is installed (it is set
 * in both places at once by the media-cdn-key workflow). Same access check, same lifetime; the edge checks the signature
 * and keeps the file in Cloudflare's cache near the member. Must match worker/index.ts sign() (tested).
 */
export async function cdnSign(secret: string, key: string, e: number): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const b = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${key}\n${e}`)))
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const CDN_BASE = (env: Record<string, string | undefined>) => (env.MEDIA_CDN_BASE && /^https:\/\/[a-z0-9.-]+$/.test(env.MEDIA_CDN_BASE) ? env.MEDIA_CDN_BASE : 'https://vybe.officialdawg25.workers.dev')

const inList = (xs: string[]) => `in.(${xs.map(x => `"${x.replace(/"/g, '')}"`).join(',')})`
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
const b64FromHex = (h: string) => btoa(String.fromCharCode(...(h.match(/../g) ?? []).map(x => parseInt(x, 16))))

/** The CORS rule browsers need to PUT and GET R2 objects from the app. Added to the bucket's rules, never replacing them. */
export function corsRule(origins: string[]): string {
  return `<CORSRule>${origins.map(o => `<AllowedOrigin>${o}</AllowedOrigin>`).join('')}<AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>content-type</AllowedHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule>`
}
let corsChecked = false                                   // once per function instance

/** R2 helpers shared by the app-facing actions and the automatic copying. */
function r2Kit(deps: Deps, nowMs: number) {
  const env = deps.env
  const host = `${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`
  const url = (method: 'GET' | 'PUT' | 'HEAD' | 'DELETE' | 'POST', key: string, expires: number, o: { now?: number; headers?: Record<string, string>; query?: Record<string, string>; bucketOnly?: boolean } = {}) =>
    presign({ method, host, path: o.bucketOnly ? `/${env.R2_BUCKET}` : `/${env.R2_BUCKET}/${key}`, accessKeyId: env.R2_ACCESS_KEY_ID!, secretAccessKey: env.R2_SECRET_ACCESS_KEY!, expires, now: new Date(o.now ?? nowMs), headers: o.headers, query: o.query })

  /** Make sure browsers may PUT to the bucket from the app (adds VYBE's rule to the bucket's CORS rules once). */
  const ensureCors = async () => {
    if (corsChecked) return
    const origins = [...new Set([env.APP_ORIGIN, 'https://vybe.officialdawg25.workers.dev'].filter((o): o is string => Boolean(o && /^https:\/\/[a-z0-9.-]+$/.test(o))))]
    const g = await deps.fetch(await url('GET', '', 60, { query: { cors: '' }, bucketOnly: true })).catch(() => null)
    if (!g) return
    const xml = g.ok ? await g.text() : ''
    if (g.ok && origins.every(o => xml.includes(o)) && xml.includes('PUT')) { corsChecked = true; return }
    if (!g.ok && g.status !== 404) return                       // no permission to read the rules: leave them alone
    const next = g.ok && xml.includes('</CORSConfiguration>') ? xml.replace('</CORSConfiguration>', `${corsRule(origins)}</CORSConfiguration>`)
      : `<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${corsRule(origins)}</CORSConfiguration>`
    const contentMd5 = b64FromHex(md5(next))
    const p = await deps.fetch(await url('PUT', '', 60, { query: { cors: '' }, bucketOnly: true, headers: { 'content-md5': contentMd5, 'content-type': 'application/xml' } }),
      { method: 'PUT', headers: { 'content-md5': contentMd5, 'content-type': 'application/xml' }, body: next }).catch(() => null)
    if (p?.ok) corsChecked = true
  }
  return { url, ensureCors }
}

/**
 * Copies the next stored pictures, sounds and chat files to R2 under the same path (key 'media/…' or 'attachments/…'),
 * checks the size that arrived, and records each copy (with its SHA-256 when the file is copied in one piece). Nothing is
 * deleted from Supabase Storage. A file that cannot be served (not what it claims) is set aside for the admin page.
 */
async function copyToR2(deps: Deps, nowMs: number, limit: number): Promise<{ out: Record<string, string>; more: boolean }> {
  const svc = service(deps)
  const { url, ensureCors } = r2Kit(deps, nowMs)
  await ensureCors()
  const c = await svc.rpc('r2_copy_candidates', { p_limit: limit })
  if (!c.ok) throw new Error('Could not list files to copy.')
  const list = (await c.json()) as { bucket: string; path: string; owner: string | null; content_type: string; bytes: number }[]
  if (list.length < limit) {
    // Then brand media (public creatives and the music catalogue), once members' files are done.
    const b = await svc.rpc('brand_copy_candidates', { p_limit: limit - list.length })
    if (b.ok) for (const x of (await b.json()) as { path: string; content_type: string; bytes: number }[]) list.push({ bucket: 'brand', path: x.path, owner: null, content_type: x.content_type, bytes: x.bytes })
  }
  const out: Record<string, string> = {}
  for (const f of list) {
    const bucket = f.bucket === 'attachments' ? 'attachments' : f.bucket === 'brand' ? 'brand' : 'media'
    if (bucket === 'brand' && !BRAND_PATH.test(f.path)) continue
    const src = `/storage/v1/object/authenticated/${bucket}/${f.path.split('/').map(encodeURIComponent).join('/')}`
    const key = keyOf(bucket, f.path)
    try {
      let size = 0, sha: string | null = null, type = bucket === 'brand' ? BRAND_TYPES[f.path.split('.').pop()!] : f.content_type
      if (f.bytes > PART) {
        // Big file: in 16 MB parts (multipart upload), each read from storage with a range request.
        const head = await svc.rest(src, { headers: { range: 'bytes=0-63' } })
        if (!head.ok && head.status !== 206) { await failed(svc, f.path, `Could not read the stored file (${head.status}).`); out[f.path] = 'unreadable'; continue }
        const total = Number((head.headers.get('content-range') ?? '').split('/')[1]) || f.bytes
        const startU = await deps.fetch(await url('POST', key, 300, { query: { uploads: '' }, headers: { 'content-type': type } }), { method: 'POST', headers: { 'content-type': type } })
        const uploadId = startU.ok ? /<UploadId>([^<]+)<\/UploadId>/.exec(await startU.text())?.[1] : null
        if (!uploadId) { out[f.path] = `R2 refused the copy (${startU.status})`; continue }
        const parts: string[] = []
        let ok = true
        for (let at = 0, n = 1; at < total; at += PART, n++) {
          const piece = await svc.rest(src, { headers: { range: `bytes=${at}-${Math.min(at + PART, total) - 1}` } })
          if (!piece.ok) { ok = false; break }
          const data = await piece.arrayBuffer()
          const put = await deps.fetch(await url('PUT', key, 300, { query: { partNumber: String(n), uploadId } }), { method: 'PUT', body: data })
          const etag = put.headers.get('etag')
          if (!put.ok || !etag) { ok = false; break }
          parts.push(`<Part><PartNumber>${n}</PartNumber><ETag>${etag}</ETag></Part>`)
        }
        if (!ok) { await deps.fetch(await url('DELETE', key, 60, { query: { uploadId } }), { method: 'DELETE' }).catch(() => null); out[f.path] = 'copy interrupted; tried again next run'; continue }
        const done = await deps.fetch(await url('POST', key, 300, { query: { uploadId } }), { method: 'POST', body: `<CompleteMultipartUpload>${parts.join('')}</CompleteMultipartUpload>` })
        if (!done.ok) { out[f.path] = `R2 refused the copy (${done.status})`; continue }
        size = total
      } else {
        const got = await svc.rest(src)
        if (!got.ok) { await failed(svc, f.path, `Could not read the stored file (${got.status}).`); out[f.path] = 'unreadable'; continue }
        const data = await got.arrayBuffer()
        const first = new Uint8Array(data.slice(0, 64))
        if (bucket === 'brand') {
          const ext = f.path.split('.').pop()!
          const pic = sniff(first)
          // A brand picture saved under another picture's extension (a JPEG named .png) is still a picture: kept under
          // its real type, so it can leave Supabase Storage too. Videos and sounds must match their name.
          if (BRAND_TYPES[ext]?.startsWith('image/') && pic?.kind === 'image') type = pic.mime
          else if (!brandBytesOk(ext, first)) { await failed(svc, f.path, 'The stored file is not the type its name says.'); out[f.path] = 'not the type its name says'; continue }
          else type = BRAND_TYPES[ext]
        } else if (bucket === 'media') {
          const pic = sniff(first)
          if (pic?.kind === 'image') type = pic.mime
          // A stored video (migration 105): only when it says it is one AND its bytes are an MP4/MOV or WebM container.
          // Checked before sounds, because WebM and M4A share their containers with video.
          else if (/^video\//.test(f.content_type) && pic?.kind === 'video') type = pic.mime === 'video/webm' ? 'video/webm' : f.content_type === 'video/quicktime' ? 'video/quicktime' : 'video/mp4'
          else if (sniffAudio(first) || ebml(first)) { if (!/^audio\//.test(type)) type = 'audio/mpeg' }
          else { await failed(svc, f.path, 'The stored file is not a picture, sound or video VYBE can serve.'); out[f.path] = 'not a picture, sound or video'; continue }
        } else if (!MIME.test(type)) type = 'application/octet-stream'
        sha = hex(await crypto.subtle.digest('SHA-256', data))
        const put = await deps.fetch(await url('PUT', key, 300, { headers: { 'content-type': type } }), { method: 'PUT', headers: { 'content-type': type }, body: data })
        if (!put.ok) { out[f.path] = `R2 refused the copy (${put.status})`; continue }               // retried on the next run
        size = data.byteLength
      }
      const check = await deps.fetch(await url('HEAD', key, 60), { method: 'HEAD' })
      if (!check.ok || Number(check.headers.get('content-length')) !== size) { out[f.path] = 'size did not match after copying'; continue }
      const ins = bucket === 'brand'
        ? await svc.rest('/rest/v1/brand_objects', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ path: f.path, bytes: size, content_type: type, sha256: sha }) })
        : await svc.rest('/rest/v1/media_objects', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ path: f.path, owner: f.owner, bytes: size, content_type: type, sha256: sha, source: 'copy', bucket }) })
      out[f.path] = ins.ok ? 'copied' : 'copied, not recorded'
    } catch (e) { out[f.path] = `error: ${String((e as Error)?.message ?? e).slice(0, 120)}` }
  }
  return { out, more: list.length === limit }
}

const failed = (svc: ReturnType<typeof service>, path: string, error: string, target: 'r2' | 'stream' = 'r2') =>
  svc.rest('/rest/v1/media_copy_failures', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ path, target, error: error.slice(0, 500) }) })

/** Sends the next stored videos the app uses to Stream, server to server. */
async function copyToStream(deps: Deps, nowMs: number, limit: number): Promise<{ out: Record<string, string>; more: boolean }> {
  const svc = service(deps)
  const kit = streamKit(deps, nowMs)
  const c = await svc.rpc('stream_backfill_candidates', { p_limit: limit })
  if (!c.ok) throw new Error('Could not list videos.')
  const list = (await c.json()) as { media_path: string; owner: string }[]
  const out: Record<string, string> = {}
  for (const v of list) {
    const r = await kit.ingestOne(v.media_path, v.owner)
    if (r.uid) out[v.media_path] = 'queued'
    else { out[v.media_path] = r.error!; if (/missing|refused|not supported|invalid/i.test(r.error!)) await failed(svc, v.media_path, r.error!, 'stream') }
  }
  return { out, more: list.length === limit }
}

/**
 * media-move: one round of automatic copying, called by the database (pg_cron) every 5 minutes while an admin has it on.
 * The caller must present the worker key only the database holds; the switch being off refuses it too.
 */
export async function handleMediaMove(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const key = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (key.length < 32) return json({ error: 'forbidden' }, 401)
  const svc = service(deps)
  const ok = await svc.rpc('media_worker_ok', { p_key: key })
  if (!ok.ok || (await ok.json()) !== true) return json({ error: 'forbidden' }, 401)
  const nowMs = deps.now ? deps.now() : Date.now()
  const env = deps.env
  const parts: string[] = []
  let files: Record<string, string> = {}, videos: Record<string, string> = {}
  if (need(env, ...R2_SECRETS).length === 0) {
    try { files = (await copyToR2(deps, nowMs, 15)).out } catch (e) { parts.push(String((e as Error).message)) }
  } else parts.push('R2 is not set up')
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_STREAM_API_TOKEN) {
    try { videos = (await copyToStream(deps, nowMs, 5)).out } catch (e) { parts.push(String((e as Error).message)) }
  } else parts.push('Stream is not set up')
  const count = (m: Record<string, string>, w: string) => Object.values(m).filter(x => x === w).length
  const summary = [`${count(files, 'copied')} files copied`, `${count(videos, 'queued')} videos sent`, ...parts].join(' · ')
  await svc.rpc('media_auto_ran', { p_result: summary })
  return json({ files, videos, summary })
}

export async function handleMediaUrl(req: Request, deps: Deps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in' }, 401)
  const env = deps.env
  const r2 = need(env, ...R2_SECRETS).length === 0
  const streamOn = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_STREAM_API_TOKEN)
  const body = (await req.json().catch(() => ({}))) as { action?: string; paths?: unknown; path?: unknown; bytes?: number; type?: string; limit?: number; kind?: string; name?: string; on?: boolean; uploadId?: unknown }
  const nowMs = deps.now ? deps.now() : Date.now()
  const svc = service(deps)
  const { url: r2url, ensureCors } = r2Kit(deps, nowMs)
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

    // Pictures and sounds in R2.
    const rest = [...left]
    if (rest.length && r2) {
      const m = await svc.rest(`/rest/v1/media_objects?select=path&bucket=eq.media&path=${encodeURIComponent(inList(rest))}`)
      const inR2 = m.ok ? ((await m.json()) as { path: string }[]).map(x => x.path) : []
      const cdn = env.MEDIA_CDN_KEY, e = (hour + 2 * 3_600_000) / 1000
      for (const p of inR2) {
        urls[p] = cdn ? `${CDN_BASE(env)}/m/media/${p}?e=${e}&s=${await cdnSign(cdn, `media/${p}`, e)}` : await r2url('GET', `media/${p}`, 7200, { now: hour })
        expires[p] = hour + 2 * 3_600_000; left.delete(p)
      }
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

  if (body.action === 'file') {
    // A chat file: the same rule as the attachments bucket (the sender, or a member of the conversation it was sent in).
    const path = typeof body.path === 'string' && PATH.test(body.path) ? body.path : ''
    if (!path) return json({ error: 'Not found' }, 404)
    const v = await asUser(deps, me.token).rpc('attachment_visible', { p: path })
    if (!v.ok || (await v.json()) !== true) return json({ error: 'Not found' }, 404)
    const name = typeof body.name === 'string' ? body.name.replace(/["\\\r\n]/g, '').slice(0, 200) : ''
    if (r2) {
      const m = await svc.rest(`/rest/v1/media_objects?select=path&bucket=eq.attachments&path=eq.${encodeURIComponent(path)}`)
      if (m.ok && ((await m.json()) as unknown[]).length) {
        const query = name ? { 'response-content-disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}` } : undefined
        return json({ url: await r2url('GET', `attachments/${path}`, 600, { query }) })
      }
    }
    if (R2_PATH.test(path)) return json({ error: 'Not found' }, 404)
    const s = await svc.rest(`/storage/v1/object/sign/attachments/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', body: JSON.stringify({ expiresIn: 600 }) })
    if (!s.ok) return json({ error: 'Not found' }, 404)
    const u = ((await s.json()) as { signedURL?: string }).signedURL
    return u ? json({ url: `${env.SUPABASE_URL}/storage/v1${u}${name ? `&download=${encodeURIComponent(name)}` : ''}` }) : json({ error: 'Not found' }, 404)
  }

  if (body.action === 'evidence') {
    // Verification evidence: only the member whose request it is on, or VYBE staff (evidence_visible, as THEM). Private
    // bucket, 10-minute link, never cached publicly. Once the evidence is purged there is no row, so no link.
    const path = typeof body.path === 'string' && R2_PATH.test(body.path) ? body.path : ''
    if (!path || !r2) return json({ error: 'Not found' }, 404)
    const v = await asUser(deps, me.token).rpc('evidence_visible', { p: path })
    if (!v.ok || (await v.json()) !== true) return json({ error: 'Not found' }, 404)
    return json({ url: await r2url('GET', `evidence/${path}`, 600, { query: { 'response-cache-control': 'private, no-store' } }) })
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
        const rec = await svc.rest(`/rest/v1/media_objects?select=bucket&path=eq.${encodeURIComponent(p)}`)
        const bucket = rec.ok ? ((await rec.json()) as { bucket?: string }[])[0]?.bucket : undefined
        const d = await deps.fetch(await r2url('DELETE', keyOf(bucket ?? 'media', p), 60), { method: 'DELETE' })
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

  // Large files can go up in parts, so a dropped connection costs one part and not the whole file. 'multipart-start'
  // validates exactly like 'upload-url'; R2 keeps the parts for 7 days; 'multipart-complete' joins them, then 'confirm'.
  if (body.action === 'upload-url' || body.action === 'multipart-start') {
    const parts = body.action === 'multipart-start'
    const kind = kindOf(body.kind)
    const bytes = Number(body.bytes)
    const type = String(body.type ?? '')
    let ext: string | undefined, max: number, ctype = type
    if (kind === 'image') {
      ext = IMAGE[type]; max = MAX_IMAGE_BYTES
      if (!ext) return json({ error: 'Use a JPG, PNG, WebP or GIF picture.' }, 400)
    } else if (kind === 'video') {
      ext = VIDEO_TYPES[type]; max = MAX_VIDEO_BYTES
      if (!ext) return json({ error: 'Use an MP4, MOV or WebM video.' }, 400)
    } else if (kind === 'audio') {
      ext = AUDIO_TYPES[type]; max = MAX_SOUND_BYTES
      if (!ext) return json({ error: 'Use an MP3, M4A, AAC, WAV, OGG, OPUS, FLAC or WebM sound.' }, 400)
    } else if (kind === 'evidence') {
      ext = EVIDENCE_TYPES[type]; max = MAX_EVIDENCE_BYTES
      if (!ext) return json({ error: 'Use a PDF, JPG, PNG or WebP file.' }, 400)
    } else {
      ext = (String(body.name ?? '').match(/\.([A-Za-z0-9]{1,8})$/)?.[1] ?? 'bin').toLowerCase(); max = MAX_FILE_BYTES
      if (BLOCKED_EXT.test(ext)) return json({ error: 'For safety, programs and scripts cannot be sent in chat.' }, 400)
      if (!MIME.test(ctype)) ctype = 'application/octet-stream'
    }
    if (!Number.isFinite(bytes) || bytes <= 0) return json({ error: 'Choose a file first.' }, 400)
    if (bytes > max) return json({ error: kind === 'image' ? 'Images must be 25 MB or smaller.' : kind === 'video' ? 'Videos must be 200 MB or smaller.' : kind === 'audio' ? 'Sounds must be 50 MB or smaller.' : kind === 'evidence' ? 'Evidence files must be 10 MB or smaller.' : 'Files must be 200 MB or smaller.' }, 413)
    await ensureCors()
    const path = `${me.id}/r2-${crypto.randomUUID()}.${ext}`
    if (parts) {
      const r = await deps.fetch(await r2url('POST', keyOf(bucketOf(kind), path), 60, { query: { uploads: '' }, headers: { 'content-type': ctype } }), { method: 'POST', headers: { 'content-type': ctype } })
      const uploadId = r.ok ? (await r.text()).match(/<UploadId>([^<]+)<\/UploadId>/)?.[1] : undefined
      return uploadId ? json({ path, uploadId, partSize: PART_BYTES }) : json({ error: 'File storage is unavailable. Try again shortly.' }, 503)
    }
    return json({ url: await r2url('PUT', keyOf(bucketOf(kind), path), 900, { headers: { 'content-type': ctype } }), path, headers: { 'content-type': ctype } })
  }

  if (body.action === 'multipart-parts' || body.action === 'multipart-complete') {
    const path = typeof body.path === 'string' ? body.path : ''
    const m = R2_PATH.exec(path)
    const uploadId = typeof body.uploadId === 'string' && /^[A-Za-z0-9+/=_.~-]{8,1024}$/.test(body.uploadId) ? body.uploadId : ''
    const bytes = Number(body.bytes)
    if (!m || m[1] !== me.id || !uploadId) return json({ error: 'Not your upload.' }, 403)
    if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_FILE_BYTES) return json({ error: 'Choose a file first.' }, 400)
    const key = keyOf(bucketOf(kindOf(body.kind)), path)
    const listed = await deps.fetch(await r2url('GET', key, 60, { query: { uploadId } }))
    if (listed.status === 404) return json({ error: 'This upload has expired.', expired: true }, 409)
    if (!listed.ok) return json({ error: 'File storage is unavailable. Try again shortly.' }, 503)
    const have = [...(await listed.text()).matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map(x => ({
      n: Number(x[1].match(/<PartNumber>(\d+)</)?.[1]), size: Number(x[1].match(/<Size>(\d+)</)?.[1]), etag: x[1].match(/<ETag>([\s\S]*?)<\/ETag>/)?.[1] ?? '',
    }))
    const total = Math.ceil(bytes / PART_BYTES)
    const sizeOf = (n: number) => (n === total ? bytes - PART_BYTES * (total - 1) : PART_BYTES)
    const done = have.filter(p => p.n <= total && p.size === sizeOf(p.n)).sort((a, b) => a.n - b.n)
    if (body.action === 'multipart-parts') {
      const urls: Record<number, string> = {}
      for (let n = 1; n <= total; n++) if (!done.some(p => p.n === n)) urls[n] = await r2url('PUT', key, 900, { query: { partNumber: String(n), uploadId } })
      return json({ done: done.map(p => p.n), urls })
    }
    if (done.length !== total) return json({ error: 'Part of the file is missing. Try again.' }, 409)
    const xml = `<CompleteMultipartUpload>${done.map(p => `<Part><PartNumber>${p.n}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('')}</CompleteMultipartUpload>`
    const r = await deps.fetch(await r2url('POST', key, 60, { query: { uploadId } }), { method: 'POST', body: xml })
    if (!r.ok || (await r.text()).includes('<Error>')) return json({ error: 'Could not finish the upload. Try again.' }, 503)
    return json({ path })
  }

  if (body.action === 'confirm') {
    const kind = kindOf(body.kind)
    const path = typeof body.path === 'string' ? body.path : ''
    const m = R2_PATH.exec(path)
    if (!m || m[1] !== me.id) return json({ error: 'Not your upload.' }, 403)
    const have = await svc.rest(`/rest/v1/media_objects?select=path&path=eq.${encodeURIComponent(path)}`)
    if (have.ok && ((await have.json()) as unknown[]).length) return json({ path })
    const bucket = bucketOf(kind)
    const key = keyOf(bucket, path)
    const head = await deps.fetch(await r2url('GET', key, 60), { headers: { range: 'bytes=0-63' } })
    if (head.status === 404) return json({ error: 'The upload did not arrive. Try again.' }, 409)
    if (!head.ok) return json({ error: 'File storage is unavailable. Try again shortly.' }, 503)
    const first = new Uint8Array(await head.arrayBuffer()).slice(0, 64)
    const total = Number((head.headers.get('content-range') ?? '').split('/')[1]) || Number(head.headers.get('content-length')) || 0
    const reject = async (error: string) => { await deps.fetch(await r2url('DELETE', key, 60), { method: 'DELETE' }).catch(() => null); return json({ error }, 400) }
    const ext = m[2]
    let ctype: string
    if (kind === 'image') {
      const found = sniff(first)
      if (!found || found.kind !== 'image' || IMAGE[found.mime] !== ext) return reject('This file is not the picture type it claims to be.')
      if (!total || total > MAX_IMAGE_BYTES) return reject('Images must be 25 MB or smaller.')
      ctype = found.mime
    } else if (kind === 'video') {
      const found = sniff(first)
      // MP4 and MOV share the ISO container (phones label them loosely); WebM must really be WebM.
      const fits = found?.kind === 'video' && (ext === 'webm' ? found.mime === 'video/webm' : found.mime !== 'video/webm')
      if (!fits || !Object.values(VIDEO_TYPES).includes(ext)) return reject('This file is not the video type it claims to be.')
      if (!total || total > MAX_VIDEO_BYTES) return reject('Videos must be 200 MB or smaller.')
      ctype = ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4'
    } else if (kind === 'evidence') {
      const pic = sniff(first)
      const okType = ext === 'pdf' ? isPdf(first) : Boolean(pic && pic.kind === 'image' && EVIDENCE_TYPES[pic.mime] === ext)
      if (!okType) return reject('This file is not the type it claims to be.')
      if (!total || total > MAX_EVIDENCE_BYTES) return reject('Evidence files must be 10 MB or smaller.')
      ctype = ext === 'pdf' ? 'application/pdf' : pic!.mime
    } else if (kind === 'audio') {
      const t = Object.entries(AUDIO_TYPES).find(([, e]) => e === ext)?.[0]
      const stored = head.headers.get('content-type') ?? ''
      if (!t || !(sniffAudio(first) || ebml(first))) return reject('This file is not a sound VYBE can play.')
      if (!total || total > MAX_SOUND_BYTES) return reject('Sounds must be 50 MB or smaller.')
      ctype = AUDIO_TYPES[stored] === ext ? stored : t
    } else {
      if (BLOCKED_EXT.test(ext)) return reject('For safety, programs and scripts cannot be sent in chat.')
      if (!total || total > MAX_FILE_BYTES) return reject('Files must be 200 MB or smaller.')
      const stored = head.headers.get('content-type') ?? ''
      ctype = MIME.test(stored) ? stored : 'application/octet-stream'
    }
    const ins = await svc.rest('/rest/v1/media_objects', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ path, owner: me.id, bytes: total, content_type: ctype, source: 'upload', bucket }) })
    if (!ins.ok) return json({ error: 'Could not record the file. Try again.' }, 500)
    return json({ path })
  }

  if (!['progress', 'copy-pictures', 'copy-videos', 'cleanup', 'auto'].includes(String(body.action))) return json({ error: 'Unknown action' }, 400)
  if (!(await isAdmin())) return json({ error: 'Admins only' }, 403)
  const limit = Math.min(Math.max(Number(body.limit) || 10, 1), 25)

  if (body.action === 'progress') {
    const [r, a] = await Promise.all([svc.rpc('media_move_progress', {}), svc.rpc('media_auto_state', {})])
    if (!r.ok) return json({ error: 'Could not read progress.' }, 500)
    const auto = a.ok ? ((await a.json()) as { enabled: boolean; changed_at: string | null; last_run_at: string | null; last_result: string | null }[])[0] ?? null : null
    return json({ progress: await r.json(), pictures: r2, videos: streamOn, auto })
  }

  if (body.action === 'auto') {
    // The function's own address for the database to call (this project's Supabase URL), only ever set by an admin here.
    const worker = env.SUPABASE_URL && /^https:\/\/[a-z0-9.-]+$/.test(env.SUPABASE_URL) ? `${env.SUPABASE_URL}/functions/v1/media-move` : null
    const r = await svc.rpc('media_auto_set', { p_on: body.on === true, p_by: me.id, p_url: worker })
    return r.ok ? json({ enabled: body.on === true }) : json({ error: 'Could not change automatic copying.' }, 500)
  }

  if (body.action === 'copy-pictures') {
    try { const r = await copyToR2(deps, nowMs, limit); return json({ pictures: r.out, more: r.more }) } catch (e) { return json({ error: (e as Error).message }, 500) }
  }

  if (body.action === 'copy-videos') {
    if (!streamOn) return json({ error: 'Video streaming is not set up yet.' }, 503)
    try { const r = await copyToStream(deps, nowMs, limit); return json({ videos: r.out, more: r.more }) } catch (e) { return json({ error: (e as Error).message }, 500) }
  }

  // cleanup: direct uploads that were never used (after a day). Copies of stored files are kept.
  const o = await svc.rpc('r2_orphans', { p_limit: limit * 4 })
  if (!o.ok) return json({ error: 'Could not list unused uploads.' }, 500)
  let removed = 0
  for (const { path, bucket } of (await o.json()) as { path: string; bucket?: string }[]) {
    const d = await deps.fetch(await r2url('DELETE', keyOf(bucket ?? 'media', path), 60), { method: 'DELETE' })
    if (d.ok || d.status === 404) { await svc.rest(`/rest/v1/media_objects?path=eq.${encodeURIComponent(path)}`, { method: 'DELETE' }); removed++ }
  }
  // R2 copies of brand files an admin removed from the bucket.
  const bo = await svc.rpc('brand_orphans', { p_limit: limit * 4 })
  for (const { path } of bo.ok ? ((await bo.json()) as { path: string }[]) : []) {
    if (!BRAND_PATH.test(path)) continue
    const d = await deps.fetch(await r2url('DELETE', `brand/${path}`, 60), { method: 'DELETE' })
    if (d.ok || d.status === 404) { await svc.rest(`/rest/v1/brand_objects?path=eq.${encodeURIComponent(path)}`, { method: 'DELETE' }); removed++ }
  }
  return json({ removed })
}

/**
 * brand-media (public, GET /functions/v1/brand-media/<path>): a brand file for anyone, signed in or not (the auth screen's
 * hero is shown before sign-in). Redirects to the R2 copy, signed for the hour so browsers and caches reuse one URL, when
 * the file has been copied and its original is still in the bucket; otherwise to the Supabase public address as before.
 * Only brand paths are served: members' media never goes through here.
 */
export async function handleBrandMedia(req: Request, deps: Deps): Promise<Response> {
  const cors = { 'access-control-allow-origin': '*' }
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-allow-headers': 'range' } })
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'GET only' }, 405)
  const path = decodeURIComponent(new URL(req.url).pathname.replace(/^.*?\/brand-media\//, ''))
  if (!BRAND_PATH.test(path)) return new Response('Not found', { status: 404, headers: { ...cors, 'cache-control': 'public, max-age=300' } })
  const env = deps.env
  const fallback = `${env.SUPABASE_URL}/storage/v1/object/public/brand/${path}`
  const to = (location: string, maxAge: number) => new Response(null, { status: 302, headers: { ...cors, location, 'cache-control': `public, max-age=${maxAge}` } })
  if (need(env, ...R2_SECRETS).length) return to(fallback, 300)
  const r = await service(deps).rpc('brand_on_r2', { p: path }).catch(() => null)
  if (!r?.ok || (await r.json()) !== true) return to(fallback, 300)
  const nowMs = deps.now ? deps.now() : Date.now()
  const hour = Math.floor(nowMs / 3_600_000) * 3_600_000
  const { url } = r2Kit(deps, nowMs)
  // Signed from the start of the hour for two hours: the redirect may be cached until at least an hour before it expires.
  const left = Math.max(60, Math.floor((hour + 7_200_000 - nowMs) / 1000) - 3600)
  return to(await url('GET', `brand/${path}`, 7200, { now: hour }), left)
}

/**
 * media-scan: short-lived URLs for the safety scanner (the vybe-intelligence Worker), which has no member session.
 * Header x-worker-key: the AI worker key. The database (mod_scan_paths, service only) releases a path only while the
 * post or comment it belongs to is claimed for checking; everything else is refused. Each answer per path:
 *   { kind: 'file', url }                                   a picture, sound or stored video (R2 or Supabase Storage)
 *   { kind: 'stream', mp4?, poster, duration? }             a Stream video (mp4 only once Stream's MP4 exists)
 * A Stream video still processing is listed in `processing` (the scanner retries later; nothing is published meanwhile).
 */
export async function handleMediaScan(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const key = req.headers.get('x-worker-key') ?? ''
  if (key.length < 32) return json({ error: 'forbidden' }, 403)
  const body = (await req.json().catch(() => ({}))) as { paths?: unknown }
  const asked = Array.isArray(body.paths) ? [...new Set(body.paths.filter((p): p is string => typeof p === 'string' && PATH.test(p)))].slice(0, 20) : []
  if (!asked.length) return json({ items: {}, processing: [] })
  const env = deps.env, nowMs = deps.now ? deps.now() : Date.now(), svc = service(deps)
  const ok = await svc.rpc('mod_scan_paths', { p_key: key, p_paths: asked })
  if (!ok.ok) return json({ error: ok.status === 401 || ok.status === 403 || (await ok.text()).includes('forbidden') ? 'forbidden' : 'unavailable' }, ok.status === 400 || ok.status === 401 || ok.status === 403 ? 403 : 502)
  const allowed = ((await ok.json()) as string[] | null) ?? []
  const items: Record<string, { kind: 'file'; url: string } | { kind: 'stream'; mp4?: string; poster: string; duration?: number }> = {}
  const processing: string[] = []
  const left = new Set(allowed)

  const streamOn = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_STREAM_API_TOKEN)
  const videoish = allowed.filter(p => STREAM_PATH.test(p) || VIDEO_EXT.test(p))
  if (videoish.length && streamOn) {
    const kit = streamKit(deps, nowMs)
    const rows = await Promise.all((await kit.rows(videoish)).map(kit.refresh))
    const d = await svc.rest(`/rest/v1/stream_videos?select=media_path,duration_s&media_path=${encodeURIComponent(inList(videoish))}`)
    const dur = new Map(((d.ok ? await d.json() : []) as { media_path: string; duration_s: number | null }[]).map(r => [r.media_path, r.duration_s]))
    const sk = rows.length ? await kit.signingKey() : null
    for (const r of rows) {
      left.delete(r.media_path)
      if (r.status === 'error') continue                                   // nothing to check: the scanner reports it as missing
      if (r.status !== 'ready' || !sk || !kit.host(r)) { processing.push(r.media_path); continue }
      const t = await signToken(r.uid, sk.id, sk.jwk, nowMs)
      const base = `${kit.host(r)}/${t}`
      items[r.media_path] = { kind: 'stream', poster: `${base}/thumbnails/thumbnail.jpg`, ...(r.mp4_ready ? { mp4: `${base}/downloads/default.mp4` } : {}), ...(dur.get(r.media_path) != null ? { duration: Number(dur.get(r.media_path)) } : {}) }
    }
  }
  for (const p of [...left]) if (STREAM_PATH.test(p)) left.delete(p)     // a Stream upload with no row: nothing to serve

  const rest = [...left]
  if (rest.length && need(env, ...R2_SECRETS).length === 0) {
    const { url } = r2Kit(deps, nowMs)
    const m = await svc.rest(`/rest/v1/media_objects?select=path&bucket=eq.media&path=${encodeURIComponent(inList(rest))}`)
    for (const { path } of (m.ok ? await m.json() : []) as { path: string }[]) { items[path] = { kind: 'file', url: await url('GET', `media/${path}`, 600) }; left.delete(path) }
  }
  for (const p of [...left]) if (R2_PATH.test(p)) left.delete(p)
  if (left.size) {
    const s = await svc.rest('/storage/v1/object/sign/media', { method: 'POST', body: JSON.stringify({ expiresIn: 600, paths: [...left] }) })
    for (const x of (s.ok ? await s.json() : []) as { path?: string; signedURL?: string | null }[]) if (x.path && x.signedURL) items[x.path] = { kind: 'file', url: `${env.SUPABASE_URL}/storage/v1${x.signedURL}` }
  }
  return json({ items, processing })
}
