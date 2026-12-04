// r2-media: signed access to creator audio in Cloudflare R2 (VYBE MUSIC, migration 48).
// The browser never holds R2 credentials. It asks this function for a short-lived signed URL:
//   upload-url  owner of a DRAFT release → a 15-minute PUT URL for music/<owner>/<track>.<ext>
//   confirm     after the PUT: the function checks the object really exists, its size and its first bytes (it must be
//               the audio format it claims), then records it on the track with the service role (music_set_audio).
//               Anything that fails the check is deleted from the bucket.
//   play-url    anyone who may see the release (the same rules as the app: owner, split parties, or published and
//               visible to them, never across a block) → a 1-hour GET URL.
// Secrets (Supabase → Edge Functions → Secrets): CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
import { json, need, preflight, service, asUser, whoami, dbError, type Deps } from '../http.ts'
import { presign } from '../sigv4.ts'

export const AUDIO: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg' }
export const MAX_AUDIO_BYTES = 200 * 1024 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECRETS = ['CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']

/** Which audio format the first bytes are, by magic number. */
export function sniffAudio(b: Uint8Array): string | null {
  const s = (o: number, t: string) => b.length >= o + t.length && [...t].every((c, i) => b[o + i] === c.charCodeAt(0))
  if (s(0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return 'mp3'               // ID3 tag or MPEG layer III frame sync
  if (s(0, 'fLaC')) return 'flac'
  if (s(0, 'OggS')) return 'ogg'
  if (s(0, 'RIFF') && s(8, 'WAVE')) return 'wav'
  if (s(4, 'ftyp')) return 'm4a'
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac'                                 // ADTS
  return null
}

interface Access { can_play: boolean; can_upload: boolean; owner: string; audio_key: string | null }

export async function handleR2Media(req: Request, deps: Deps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in' }, 401)
  if (need(deps.env, ...SECRETS).length) return json({ error: 'Music file storage is not set up yet.' }, 503)
  const body = (await req.json().catch(() => ({}))) as { action?: string; track_id?: string; ext?: string; duration_ms?: number }
  if (!body.track_id || !UUID.test(body.track_id)) return json({ error: 'track_id required' }, 400)

  const r = await asUser(deps, me.token).rpc('music_track_access', { p_track: body.track_id })
  if (!r.ok) return json({ error: await dbError(r) }, 400)
  const acc = (await r.json()) as Access | null
  if (!acc) return json({ error: 'Not found' }, 404)

  const env = deps.env
  const now = new Date(deps.now ? deps.now() : Date.now())
  const host = `${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`
  const sign = (method: 'GET' | 'PUT' | 'HEAD' | 'DELETE', key: string, expires: number, headers?: Record<string, string>) =>
    presign({ method, host, path: `/${env.R2_BUCKET}/${key}`, accessKeyId: env.R2_ACCESS_KEY_ID!, secretAccessKey: env.R2_SECRET_ACCESS_KEY!, expires, now, headers })

  if (body.action === 'play-url') {
    if (!acc.can_play || !acc.audio_key) return json({ error: 'Not available' }, 404)
    return json({ url: await sign('GET', acc.audio_key, 3600), expires_in: 3600 })
  }

  if (body.action !== 'upload-url' && body.action !== 'confirm') return json({ error: 'Unknown action' }, 400)
  if (!acc.can_upload || acc.owner !== me.id) return json({ error: 'Only the owner can upload audio to a draft release' }, 403)
  const ext = (body.ext ?? '').toLowerCase()
  if (!AUDIO[ext]) return json({ error: 'Upload MP3, M4A, AAC, WAV, FLAC or OGG audio' }, 400)
  const key = `music/${me.id}/${body.track_id}.${ext}`

  if (body.action === 'upload-url') {
    return json({ url: await sign('PUT', key, 900, { 'content-type': AUDIO[ext] }), method: 'PUT', headers: { 'content-type': AUDIO[ext] }, max_bytes: MAX_AUDIO_BYTES, expires_in: 900 })
  }

  // confirm: read the first bytes and the real size from R2 itself.
  const head = await deps.fetch(await sign('GET', key, 60), { headers: { range: 'bytes=0-63' } })
  if (head.status === 404) return json({ error: 'The upload did not arrive. Try again.' }, 400)
  if (!head.ok) return json({ error: 'File storage is unavailable. Try again shortly.' }, 503)
  const bytes = new Uint8Array(await head.arrayBuffer()).slice(0, 64)
  const total = Number((head.headers.get('content-range') ?? '').split('/')[1]) || Number(head.headers.get('content-length')) || 0
  const reject = async (error: string) => { await deps.fetch(await sign('DELETE', key, 60), { method: 'DELETE' }).catch(() => null); return json({ error }, 400) }
  const kind = sniffAudio(bytes)
  if (!kind) return reject('This file is not audio VYBE can play.')
  if (kind !== ext && !(kind === 'm4a' && ext === 'aac') && !(kind === 'aac' && ext === 'm4a')) return reject(`The file is ${kind.toUpperCase()}, not ${ext.toUpperCase()}.`)
  if (!total || total > MAX_AUDIO_BYTES) return reject(`Audio files can be up to ${MAX_AUDIO_BYTES / 1024 / 1024} MB.`)
  const duration = Number.isFinite(body.duration_ms) && body.duration_ms! >= 1000 && body.duration_ms! <= 3600000 ? Math.round(body.duration_ms!) : null
  const set = await service(deps).rpc('music_set_audio', { p_track: body.track_id, p_key: key, p_mime: AUDIO[ext], p_bytes: total, p_duration_ms: duration })
  if (!set.ok) return reject(await dbError(set, 'Could not save the audio.'))
  if (acc.audio_key && acc.audio_key !== key) await deps.fetch(await sign('DELETE', acc.audio_key, 60), { method: 'DELETE' }).catch(() => null)   // the replaced file
  return json({ ok: true, bytes: total, mime: AUDIO[ext] })
}
