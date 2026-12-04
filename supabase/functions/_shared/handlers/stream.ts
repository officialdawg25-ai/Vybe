// stream-video: Cloudflare Stream delivery for post and reel videos (migration 51).
// The browser never holds a Cloudflare credential. Actions (POST, signed in):
//   ingest    {paths}  the author, after publishing: Stream copies each video from Supabase Storage (server to server, a
//                      1-hour signed link), so the phone uploads once. Only the caller's own files that are in a post.
//   play      {paths}  anyone: for each video the caller may see (checked with THEIR row security on post_media), an
//                      adaptive HLS URL signed for that video, when Stream has finished processing it. Videos without a
//                      ready copy are left out, and the app plays the original file as before.
//   backfill  {limit}  admins: copy existing videos that have no Stream copy yet (never deletes anything).
//   cleanup   {limit}  admins: delete Stream copies whose post no longer exists.
// Playback URLs carry a token signed with VYBE's own Stream signing key (created once through the API and kept in a
// service-only table), valid until the end of the next hour. Every viewer gets the same URL for the same video within an
// hour, so browsers and Cloudflare can cache it.
// Secrets (Supabase → Edge Functions → Secrets): CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_STREAM_API_TOKEN.
import { json, need, preflight, service, asUser, whoami, type Deps } from '../http.ts'

const SECRETS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_API_TOKEN']
const PATH = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,200}$/
const VIDEO_EXT = /\.(mp4|mov|webm|m4v)$/i
const MAX_PATHS = 40
const RECHECK_MS = 20_000

export interface StreamRow { media_path: string; uid: string; owner: string; status: 'queued' | 'ready' | 'error'; hls_url: string | null; checked_at: string }

const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : b
  let s = ''; for (const x of bytes) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A Stream playback token: RS256 JWT with the video id as subject. `exp` is the end of the NEXT hour (stable for an hour). */
export async function signToken(uid: string, keyId: string, jwkB64: string, nowMs: number): Promise<string> {
  const jwk = JSON.parse(atob(jwkB64)) as JsonWebKey
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const exp = (Math.floor(nowMs / 3_600_000) + 2) * 3600
  const head = b64url(JSON.stringify({ alg: 'RS256', kid: keyId, typ: 'JWT' }))
  const body = b64url(JSON.stringify({ sub: uid, kid: keyId, exp }))
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`)))
  return `${head}.${body}.${b64url(sig)}`
}

/** The HLS URL with the video id replaced by its signed token (Stream's signed-URL form). */
export const signedHls = (hls: string, uid: string, token: string) => hls.replace(`/${uid}/`, `/${token}/`)

/** PostgREST `in` list with every value quoted (paths contain dots and slashes). */
const inList = (xs: string[]) => `in.(${xs.map(x => `"${x.replace(/"/g, '')}"`).join(',')})`

export async function handleStreamVideo(req: Request, deps: Deps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in' }, 401)
  const env = deps.env
  if (need(env, ...SECRETS).length) return json({ error: 'Video streaming is not set up yet.', configured: false }, 503)
  const body = (await req.json().catch(() => ({}))) as { action?: string; paths?: unknown; limit?: number }
  const now = deps.now ? deps.now() : Date.now()
  const svc = service(deps)
  const cf = (path: string, init: RequestInit = {}) => deps.fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream${path}`,
    { ...init, headers: { authorization: `Bearer ${env.CLOUDFLARE_STREAM_API_TOKEN}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })
  const paths = Array.isArray(body.paths) ? [...new Set(body.paths.filter((p): p is string => typeof p === 'string' && PATH.test(p)))].slice(0, MAX_PATHS) : []

  /** Which of these videos are in posts the caller may see (their own row security decides). */
  const visible = async (ps: string[]): Promise<Set<string>> => {
    if (!ps.length) return new Set()
    const r = await asUser(deps, me.token).rest(`/rest/v1/post_media?select=path&type=eq.video&path=${encodeURIComponent(inList(ps))}`)
    if (!r.ok) return new Set()
    return new Set(((await r.json()) as { path: string }[]).map(x => x.path))
  }
  const rows = async (ps: string[]): Promise<StreamRow[]> => {
    if (!ps.length) return []
    const r = await svc.rest(`/rest/v1/stream_videos?select=media_path,uid,owner,status,hls_url,checked_at&media_path=${encodeURIComponent(inList(ps))}`)
    return r.ok ? ((await r.json()) as StreamRow[]) : []
  }

  /** Ask Stream to copy one stored video; records it. Returns the Stream uid, or an error text. */
  const ingestOne = async (path: string, owner: string): Promise<{ uid?: string; error?: string }> => {
    const s = await svc.rest(`/storage/v1/object/sign/media/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', body: JSON.stringify({ expiresIn: 3600 }) })
    if (!s.ok) return { error: 'The original file is missing.' }
    const signed = ((await s.json()) as { signedURL?: string }).signedURL
    if (!signed) return { error: 'The original file is missing.' }
    const c = await cf('/copy', { method: 'POST', body: JSON.stringify({ url: `${env.SUPABASE_URL}/storage/v1${signed}`, requireSignedURLs: true, creator: owner, meta: { name: path } }) })
    const out = (await c.json().catch(() => null)) as { success?: boolean; result?: { uid?: string }; errors?: { message?: string }[] } | null
    const uid = out?.result?.uid
    if (!c.ok || !out?.success || !uid) return { error: out?.errors?.[0]?.message?.slice(0, 300) ?? `Stream refused the copy (${c.status}).` }
    const ins = await svc.rest('/rest/v1/stream_videos', { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ media_path: path, uid, owner, status: 'queued' }) })
    if (!ins.ok) { await cf(`/${uid}`, { method: 'DELETE' }).catch(() => null); return { error: 'Could not record the video.' } }
    return { uid }
  }

  /** Refresh a queued video's state from Stream (at most every 20 s per video). */
  const refresh = async (row: StreamRow): Promise<StreamRow> => {
    if (row.status !== 'queued' || now - Date.parse(row.checked_at) < RECHECK_MS) return row
    const r = await cf(`/${row.uid}`)
    const v = (await r.json().catch(() => null)) as { result?: { readyToStream?: boolean; status?: { state?: string; errReasonText?: string }; playback?: { hls?: string }; input?: { width?: number; height?: number }; duration?: number } } | null
    const res = v?.result
    const patch: Record<string, unknown> = { checked_at: new Date(now).toISOString() }
    if (r.status === 404) Object.assign(patch, { status: 'error', error: 'The Stream copy no longer exists.' })
    else if (res?.readyToStream && res.playback?.hls) Object.assign(patch, { status: 'ready', hls_url: res.playback.hls, width: res.input?.width || null, height: res.input?.height || null, duration_s: res.duration ?? null, ready_at: new Date(now).toISOString() })
    else if (res?.status?.state === 'error') Object.assign(patch, { status: 'error', error: (res.status.errReasonText ?? 'Stream could not process this video.').slice(0, 500) })
    await svc.rest(`/rest/v1/stream_videos?media_path=eq.${encodeURIComponent(row.media_path)}`, { method: 'PATCH', body: JSON.stringify(patch) })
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

  const isAdmin = async () => { const r = await asUser(deps, me.token).rpc('is_admin', {}); return r.ok && (await r.json()) === true }

  if (body.action === 'play') {
    const see = await visible(paths)
    const found = (await rows([...see])).filter(r => r.status !== 'error')
    const fresh = await Promise.all(found.map(refresh))
    const ready = fresh.filter(r => r.status === 'ready' && r.hls_url)
    if (!ready.length) return json({ videos: {} })
    const key = await signingKey()
    if (!key) return json({ videos: {} })
    const videos: Record<string, { hls: string }> = {}
    for (const r of ready) videos[r.media_path] = { hls: signedHls(r.hls_url!, r.uid, await signToken(r.uid, key.id, key.jwk, now)) }
    return json({ videos })
  }

  if (body.action === 'ingest') {
    const mine = paths.filter(p => p.startsWith(`${me.id}/`) && VIDEO_EXT.test(p))
    const see = await visible(mine)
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
