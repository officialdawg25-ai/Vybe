// stream-video: Cloudflare Stream delivery for videos (migration 51).
// The browser never holds a Cloudflare credential. Actions (POST, signed in):
//   upload-url {bytes, seconds?}  a one-time Cloudflare upload URL: the phone sends the video straight to Stream (nothing
//                      goes through Supabase Storage). The video's path is '<caller>/stream-<stream id>'.
//   confirm   {path, thumb_pct?}  after the upload: checks Stream really received it, so posts may use the path
//                      (media_uploaded() accepts it from then on). thumb_pct picks the poster frame (0–1).
//   sign      {paths}  like a storage signed URL, for stream paths anywhere in the app: the video as MP4 ('<path>') or
//                      its poster ('<path>.jpg'), for files the caller may see (media_visible_many, their own row security).
//   ingest    {paths}  the author, after publishing: Stream copies each video from Supabase Storage (server to server, a
//                      1-hour signed link), so the phone uploads once. Only the caller's own files that are in a post.
//   play      {paths}  anyone: for each video the caller may see (media_visible_many, with THEIR row security), an
//                      adaptive HLS URL signed for that video, when Stream has finished processing it, plus its poster.
//                      Direct uploads still processing are listed in `processing`; older stored videos without a ready
//                      copy are left out, and the app plays the stored file as before.
//   backfill  {limit}  admins: copy existing videos that have no Stream copy yet (never deletes anything).
//   cleanup   {limit}  admins: delete Stream copies whose post no longer exists.
// Playback URLs carry a token signed with VYBE's own Stream signing key (created once through the API and kept in a
// service-only table), valid until the end of the next hour. Every viewer gets the same URL for the same video within an
// hour, so browsers and Cloudflare can cache it.
// Secrets (Supabase → Edge Functions → Secrets): CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_STREAM_API_TOKEN.
import { json, need, preflight, service, asUser, whoami, type Deps } from '../http.ts'
import { presign } from '../sigv4.ts'

const SECRETS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_API_TOKEN']
const PATH = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,200}$/
const VIDEO_EXT = /\.(mp4|mov|webm|m4v)$/i
/** A video uploaded straight to Stream ('<owner>/stream-<uid>'), or its poster ('….jpg'). */
export const STREAM_PATH = /^([0-9a-f-]{36})\/stream-([0-9a-f]{32})(\.jpg)?$/
const MAX_PATHS = 40
const HEAL_MS = 600_000
const healed = new Map<string, number>()          // when a missing copy was last asked for
const RECHECK_MS = 20_000
const MAX_BYTES = 200 * 1024 * 1024                    // the app's video limit: the most Stream's basic (single request) upload takes
const UPLOADS_PER_HOUR = 30

export interface StreamRow { media_path: string; uid: string; owner: string; status: 'uploading' | 'queued' | 'ready' | 'error'; hls_url: string | null; mp4_ready?: boolean; checked_at: string }

const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : b
  let s = ''; for (const x of bytes) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A Stream playback token: RS256 JWT with the video (or live input) id as subject. `exp` defaults to the end of the NEXT hour (stable for an hour). */
export async function signToken(uid: string, keyId: string, jwkB64: string, nowMs: number, expSec?: number): Promise<string> {
  const jwk = JSON.parse(atob(jwkB64)) as JsonWebKey
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const exp = expSec ?? (Math.floor(nowMs / 3_600_000) + 2) * 3600
  const head = b64url(JSON.stringify({ alg: 'RS256', kid: keyId, typ: 'JWT' }))
  const body = b64url(JSON.stringify({ sub: uid, kid: keyId, exp }))
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`)))
  return `${head}.${body}.${b64url(sig)}`
}

/** The HLS URL with the video id replaced by its signed token (Stream's signed-URL form). */
export const signedHls = (hls: string, uid: string, token: string) => hls.replace(`/${uid}/`, `/${token}/`)

/** PostgREST `in` list with every value quoted (paths contain dots and slashes). */
const inList = (xs: string[]) => `in.(${xs.map(x => `"${x.replace(/"/g, '')}"`).join(',')})`

export type StreamVideo = { readyToStream?: boolean; status?: { state?: string; errReasonText?: string }; playback?: { hls?: string }; input?: { width?: number; height?: number }; duration?: number }

/** Stream access shared by stream-video and media-url (service role and the Cloudflare token: server only). */
export function streamKit(deps: Deps, now: number) {
  const env = deps.env
  const svc = service(deps)
  const cf = (path: string, init: RequestInit = {}) => deps.fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream${path}`,
    { ...init, headers: { authorization: `Bearer ${env.CLOUDFLARE_STREAM_API_TOKEN}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })

  const rows = async (ps: string[]): Promise<StreamRow[]> => {
    if (!ps.length) return []
    const r = await svc.rest(`/rest/v1/stream_videos?select=media_path,uid,owner,status,hls_url,mp4_ready,checked_at&media_path=${encodeURIComponent(inList(ps))}`)
    return r.ok ? ((await r.json()) as StreamRow[]) : []
  }
  const patchRow = (path: string, patch: Record<string, unknown>) =>
    svc.rest(`/rest/v1/stream_videos?media_path=eq.${encodeURIComponent(path)}`, { method: 'PATCH', body: JSON.stringify(patch) })

  /** Ask Stream to copy one stored video; records it. Returns the Stream uid, or an error text. */
  /** Where Stream fetches the original: the R2 copy when there is one (no Supabase egress), else Supabase Storage. */
  const sourceUrl = async (path: string): Promise<string | null> => {
    if (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET) {
      const m = await svc.rest(`/rest/v1/media_objects?select=path&bucket=eq.media&path=eq.${encodeURIComponent(path)}`)
      if (m.ok && ((await m.json()) as unknown[]).length)
        return presign({ method: 'GET', host: `${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`, path: `/${env.R2_BUCKET}/media/${path}`, accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, expires: 3600, now: new Date(now) })
    }
    const s = await svc.rest(`/storage/v1/object/sign/media/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', body: JSON.stringify({ expiresIn: 3600 }) })
    const signed = s.ok ? ((await s.json()) as { signedURL?: string }).signedURL : null
    return signed ? `${env.SUPABASE_URL}/storage/v1${signed}` : null
  }

  const ingestOne = async (path: string, owner: string): Promise<{ uid?: string; error?: string }> => {
    const url = await sourceUrl(path)
    if (!url) return { error: 'The original file is missing.' }
    const c = await cf('/copy', { method: 'POST', body: JSON.stringify({ url, requireSignedURLs: true, creator: owner, meta: { name: path } }) })
    const out = (await c.json().catch(() => null)) as { success?: boolean; result?: { uid?: string }; errors?: { message?: string }[] } | null
    const uid = out?.result?.uid
    if (!c.ok || !out?.success || !uid) return { error: out?.errors?.[0]?.message?.slice(0, 300) ?? `Stream refused the copy (${c.status}).` }
    const ins = await svc.rest('/rest/v1/stream_videos', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify({ media_path: path, uid, owner, status: 'queued' }) })
    // Nothing recorded: another request copied it at the same moment, so this second copy is removed (it would be paid for).
    const added = ins.ok ? ((await ins.json().catch(() => null)) as unknown) : null
    if (!ins.ok || (Array.isArray(added) && !added.length)) { await cf(`/${uid}`, { method: 'DELETE' }).catch(() => null); return { error: 'Could not record the video.' } }
    return { uid }
  }

  /**
   * Refresh a video's state from Stream (at most every 20 s per video): processing → ready, and whether the MP4 rendition
   * (used wherever the app plays a plain file: chat, comments, memories, avatars, fallback) exists, asking for it once ready.
   */
  const refresh = async (row: StreamRow): Promise<StreamRow> => {
    const due = now - Date.parse(row.checked_at) >= RECHECK_MS
    if (!due || !(row.status === 'queued' || (row.status === 'ready' && !row.mp4_ready))) return row
    const patch: Record<string, unknown> = { checked_at: new Date(now).toISOString() }
    let status: StreamRow['status'] = row.status
    if (row.status === 'queued') {
      const r = await cf(`/${row.uid}`)
      const res = ((await r.json().catch(() => null)) as { result?: StreamVideo } | null)?.result
      if (r.status === 404) Object.assign(patch, { status: (status = 'error'), error: 'The Stream video no longer exists.' })
      else if (res?.readyToStream && res.playback?.hls) Object.assign(patch, { status: (status = 'ready'), hls_url: res.playback.hls, width: res.input?.width || null, height: res.input?.height || null, duration_s: res.duration ?? null, ready_at: new Date(now).toISOString() })
      else if (res?.status?.state === 'error') Object.assign(patch, { status: (status = 'error'), error: (res.status.errReasonText ?? 'Stream could not process this video.').slice(0, 500) })
      else if (res?.playback?.hls && !row.hls_url) patch.hls_url = res.playback.hls
    }
    if (status === 'ready' && !row.mp4_ready) {
      const d = await cf(`/${row.uid}/downloads`)
      const dl = ((await d.json().catch(() => null)) as { result?: { default?: { status?: string } } } | null)?.result?.default
      if (dl?.status === 'ready') patch.mp4_ready = true
      else if (!dl) await cf(`/${row.uid}/downloads`, { method: 'POST' })
    }
    await patchRow(row.media_path, patch)
    return { ...row, ...(patch as Partial<StreamRow>) }
  }

  /** VYBE's signing key: from secrets if set, else the stored one, else created once through the API. */
  const signingKey = async (): Promise<{ id: string; jwk: string } | null> => {
    if (env.STREAM_SIGNING_KEY_ID && env.STREAM_SIGNING_JWK) return { id: env.STREAM_SIGNING_KEY_ID, jwk: env.STREAM_SIGNING_JWK }
    const get = async () => { const r = await svc.rest('/rest/v1/stream_signing_key?select=key_id,jwk&id=eq.true'); const k = r.ok ? ((await r.json()) as { key_id: string; jwk: string }[])[0] : undefined; return k ? { id: k.key_id, jwk: k.jwk } : null }
    const have = await get(); if (have) return have
    const c = await cf('/keys', { method: 'POST' })
    const k = ((await c.json().catch(() => null)) as { result?: { id?: string; jwk?: string } } | null)?.result
    if (!c.ok || !k?.id || !k.jwk) return null
    await svc.rest('/rest/v1/stream_signing_key', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ id: true, key_id: k.id, jwk: k.jwk }) })
    return get()                                         // a concurrent first call may have stored its key first: use that one
  }

  /** The Stream host a video is served from (customer-<code>.cloudflarestream.com), from its HLS URL. */
  const host = (r: StreamRow) => (r.hls_url ? new URL(r.hls_url).origin : null)
  const until = new Date((Math.floor(now / 3_600_000) + 2) * 3_600_000).toISOString()
  return { svc, cf, rows, patchRow, ingestOne, refresh, signingKey, host, until }
}

export async function handleStreamVideo(req: Request, deps: Deps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in' }, 401)
  const env = deps.env
  if (need(env, ...SECRETS).length) return json({ error: 'Video streaming is not set up yet.', configured: false }, 503)
  const body = (await req.json().catch(() => ({}))) as { action?: string; paths?: unknown; limit?: number; bytes?: number; seconds?: number; path?: unknown; thumb_pct?: number; resumable?: boolean }
  const now = deps.now ? deps.now() : Date.now()
  const paths = Array.isArray(body.paths) ? [...new Set(body.paths.filter((p): p is string => typeof p === 'string' && PATH.test(p)))].slice(0, MAX_PATHS) : []
  /** Which of these files the caller may see: the same rule as the storage policy, run with THEIR row security. */
  const visible = async (ps: string[]): Promise<Set<string>> => {
    if (!ps.length) return new Set()
    const r = await asUser(deps, me.token).rpc('media_visible_many', { p_paths: ps })
    if (!r.ok) return new Set()
    return new Set(((await r.json()) as (string | { media_visible_many: string })[]).map(x => (typeof x === 'string' ? x : x.media_visible_many)))
  }
  /** Ingest only: which of these stored videos are in posts the caller can see. */
  const inPosts = async (ps: string[]): Promise<Set<string>> => {
    if (!ps.length) return new Set()
    const r = await asUser(deps, me.token).rest(`/rest/v1/post_media?select=path&type=eq.video&path=${encodeURIComponent(inList(ps))}`)
    return r.ok ? new Set(((await r.json()) as { path: string }[]).map(x => x.path)) : new Set()
  }
  const isAdmin = async () => { const r = await asUser(deps, me.token).rpc('is_admin', {}); return r.ok && (await r.json()) === true }

  const { svc, cf, rows, patchRow, ingestOne, refresh, signingKey, host, until } = streamKit(deps, now)

  if (body.action === 'play') {
    const see = await visible(paths)
    const all = await rows([...see])
    // A stored video with no Stream copy plays as uploaded, which some phones can't show (HEVC) and slow links can't carry.
    // Watching one starts its copy: at most two per request, and one try per video every 10 minutes on this instance.
    const bare = [...see].filter(p => VIDEO_EXT.test(p) && !all.some(r => r.media_path === p) && now - (healed.get(p) ?? 0) > HEAL_MS).slice(0, 2)
    if (healed.size > 2000) healed.clear()
    for (const p of bare.length ? await inPosts(bare) : []) { healed.set(p, now); await ingestOne(p, p.slice(0, 36)).catch(() => null) }
    const found = all.filter(r => r.status !== 'error' && r.status !== 'uploading')
    const fresh = await Promise.all(found.map(refresh))
    const ready = fresh.filter(r => r.status === 'ready' && r.hls_url)
    const processing = fresh.filter(r => r.status === 'queued' && STREAM_PATH.test(r.media_path)).map(r => r.media_path)
    if (!ready.length) return json({ videos: {}, processing })
    const key = await signingKey()
    if (!key) return json({ videos: {}, processing })
    const videos: Record<string, { hls: string; poster: string }> = {}
    for (const r of ready) {
      const t = await signToken(r.uid, key.id, key.jwk, now)
      videos[r.media_path] = { hls: signedHls(r.hls_url!, r.uid, t), poster: `${host(r)}/${t}/thumbnails/thumbnail.jpg` }
    }
    return json({ videos, processing, until })
  }

  if (body.action === 'sign') {
    const asked = Array.isArray(body.paths) ? [...new Set(body.paths.filter((p): p is string => typeof p === 'string' && STREAM_PATH.test(p)))].slice(0, MAX_PATHS) : []
    const see = await visible(asked)
    const base = (p: string) => p.replace(/\.jpg$/, '')
    const byPath = new Map((await Promise.all((await rows([...new Set([...see].map(base))])).map(refresh))).map(r => [r.media_path, r]))
    const key = byPath.size ? await signingKey() : null
    const urls: Record<string, string> = {}
    const processing: string[] = []
    for (const p of see) {
      const r = byPath.get(base(p))
      if (!r || r.status === 'error' || r.status === 'uploading') continue
      const poster = p.endsWith('.jpg')
      if (!key || !host(r) || (poster ? r.status !== 'ready' : !r.mp4_ready)) { processing.push(p); continue }
      const t = await signToken(r.uid, key.id, key.jwk, now)
      urls[p] = `${host(r)}/${t}/${poster ? 'thumbnails/thumbnail.jpg' : 'downloads/default.mp4'}`
    }
    return json({ urls, processing, until })
  }

  if (body.action === 'upload-url') {
    const bytes = Number(body.bytes)
    if (!Number.isFinite(bytes) || bytes <= 0) return json({ error: 'Choose a video first.' }, 400)
    if (bytes > MAX_BYTES) return json({ error: 'Videos must be 200 MB or smaller.' }, 413)
    const since = new Date(now - 3_600_000).toISOString()
    const c = await svc.rest(`/rest/v1/stream_videos?select=uid&owner=eq.${me.id}&created_at=gte.${encodeURIComponent(since)}&media_path=like.*%2Fstream-*`, { headers: { prefer: 'count=exact', range: '0-0' } })
    const count = Number(c.headers.get('content-range')?.split('/')[1] ?? 0)
    if (count >= UPLOADS_PER_HOUR) return json({ error: "You're uploading a lot of videos. Try again in a little while." }, 429)
    // The duration is reserved against the account until the file arrives: the phone's reading, rounded up, else 15 min.
    const secs = Number(body.seconds)
    const maxDurationSeconds = Number.isFinite(secs) && secs > 0 ? Math.min(3600, Math.ceil(secs) + 10) : 900
    // A resumable (tus) address when the app asks for one: a dropped connection carries on where it stopped. If Cloudflare
    // will not give one, the single-request address below is used, as before.
    if (body.resumable === true) {
      const meta = [`maxDurationSeconds ${btoa(String(maxDurationSeconds))}`, 'requiresignedurls', `expiry ${btoa(new Date(now + 6 * 3_600_000).toISOString())}`, `owner ${btoa(me.id)}`].join(',')
      const t = await cf('?direct_user=true', { method: 'POST', headers: { 'tus-resumable': '1.0.0', 'upload-length': String(bytes), 'upload-metadata': meta, 'upload-creator': me.id } }).catch(() => null)
      const location = t?.headers.get('location') ?? '', id = t?.headers.get('stream-media-id') ?? ''
      if (t?.ok && location.startsWith('https://') && /^[0-9a-f]{32}$/.test(id)) {
        const path = `${me.id}/stream-${id}`
        const ins = await svc.rest('/rest/v1/stream_videos', { method: 'POST', body: JSON.stringify({ media_path: path, uid: id, owner: me.id, status: 'uploading' }) })
        if (!ins.ok) { await cf(`/${id}`, { method: 'DELETE' }).catch(() => null); return json({ error: 'Could not start the upload.' }, 500) }
        return json({ uploadURL: location, path, tus: true })
      }
      console.error(`stream tus refused: ${t?.status}`)
    }
    const d = await cf('/direct_upload', { method: 'POST', body: JSON.stringify({ maxDurationSeconds, requireSignedURLs: true, creator: me.id, expiry: new Date(now + 30 * 60_000).toISOString(), meta: { owner: me.id } }) })
    const out = (await d.json().catch(() => null)) as { success?: boolean; result?: { uploadURL?: string; uid?: string }; errors?: { message?: string }[] } | null
    const uid = out?.result?.uid, uploadURL = out?.result?.uploadURL
    if (!d.ok || !out?.success || !uid || !/^[0-9a-f]{32}$/.test(uid) || !uploadURL?.startsWith('https://')) {
      // Cloudflare's own reason (no secrets in it) goes to the function log, so a refusal can be diagnosed.
      console.error(`stream direct_upload refused: ${d.status} ${JSON.stringify(out?.errors ?? []).slice(0, 300)}`)
      return json({ error: 'Video uploads are unavailable right now. Try again shortly.' }, 502)
    }
    const path = `${me.id}/stream-${uid}`
    const ins = await svc.rest('/rest/v1/stream_videos', { method: 'POST', body: JSON.stringify({ media_path: path, uid, owner: me.id, status: 'uploading' }) })
    if (!ins.ok) { await cf(`/${uid}`, { method: 'DELETE' }).catch(() => null); return json({ error: 'Could not start the upload.' }, 500) }
    return json({ uploadURL, path })
  }

  if (body.action === 'confirm') {
    const path = typeof body.path === 'string' ? body.path : ''
    const m = STREAM_PATH.exec(path)
    if (!m || m[3] || m[1] !== me.id) return json({ error: 'Not your upload.' }, 403)
    const row = (await rows([path]))[0]
    if (!row || row.owner !== me.id) return json({ error: 'Not your upload.' }, 403)
    if (row.status === 'error') return json({ error: 'This video could not be processed. Choose it again.' }, 409)
    if (row.status === 'uploading') {
      const r = await cf(`/${row.uid}`)
      const res = ((await r.json().catch(() => null)) as { result?: StreamVideo } | null)?.result
      const state = res?.status?.state
      if (!r.ok || !res || !state || state === 'pendingupload') return json({ error: 'The video has not finished uploading.' }, 409)
      if (state === 'error') { await patchRow(path, { status: 'error', error: (res.status?.errReasonText ?? 'Stream could not process this video.').slice(0, 500) }); return json({ error: 'This video could not be processed. Try another file.' }, 422) }
      await patchRow(path, { status: 'queued', checked_at: new Date(now).toISOString(), ...(res.playback?.hls ? { hls_url: res.playback.hls } : {}) })
    }
    const pct = Number(body.thumb_pct)
    if (Number.isFinite(pct) && pct >= 0 && pct <= 1) await cf(`/${row.uid}`, { method: 'POST', body: JSON.stringify({ thumbnailTimestampPct: pct }) }).catch(() => null)
    return json({ path, status: row.status === 'uploading' ? 'queued' : row.status })
  }

  if (body.action === 'ingest') {
    const mine = paths.filter(p => p.startsWith(`${me.id}/`) && VIDEO_EXT.test(p) && !STREAM_PATH.test(p))
    const see = await inPosts(mine)
    const have = new Set((await rows([...see])).map(r => r.media_path))
    const out: Record<string, string> = {}
    for (const p of see) { if (have.has(p)) { out[p] = 'exists'; continue } const r = await ingestOne(p, me.id); out[p] = r.uid ? 'queued' : r.error! }
    return json({ videos: out })
  }

  if (body.action === 'backfill' || body.action === 'cleanup') {
    if (!(await isAdmin())) return json({ error: 'Admins only' }, 403)
    const limit = Math.min(Math.max(Number(body.limit) || 10, 1), 50)
    if (body.action === 'backfill') {
      const c = await svc.rpc('stream_backfill_candidates', { p_limit: limit })
      if (!c.ok) return json({ error: 'Could not list videos.' }, 500)
      const list = (await c.json()) as { media_path: string; owner: string }[]
      const out: Record<string, string> = {}
      for (const v of list) { const r = await ingestOne(v.media_path, v.owner); out[v.media_path] = r.uid ? 'queued' : r.error! }
      return json({ videos: out, more: list.length === limit })
    }
    const o = await svc.rpc('stream_orphans', { p_limit: limit })
    if (!o.ok) return json({ error: 'Could not list orphans.' }, 500)
    const list = (await o.json()) as { media_path: string; uid: string }[]
    let removed = 0
    for (const v of list) {
      const d = await cf(`/${v.uid}`, { method: 'DELETE' })
      if (d.ok || d.status === 404) { await svc.rest(`/rest/v1/stream_videos?media_path=eq.${encodeURIComponent(v.media_path)}`, { method: 'DELETE' }); removed++ }
    }
    return json({ removed, more: list.length === limit })
  }

  return json({ error: 'Unknown action' }, 400)
}
