// broadcast: event broadcasting on Cloudflare Stream live inputs (migration 119). Separate from VYBE Live (LiveKit rooms):
// an event broadcast is one-to-many video from a real encoder, delivered by Cloudflare's CDN as adaptive HLS.
//
// POST {op, ...}, signed in. Organisers (can_manage_event):
//   setup   {broadcast}            creates the Cloudflare live input (once) and returns the ingest details
//   ingest  {broadcast}            the RTMPS / SRT server and key, read from Cloudflare on demand (never stored by VYBE)
//   rotate  {broadcast}            a new key: replaces the live input (not while live)
//   end     {broadcast}            stops accepting the encoder, ends live viewing, collects the recordings (deletes them if
//                                  recording is off)
//   outputs {broadcast} | output_add {broadcast,label,url,key} | output_set {broadcast,output,enabled} | output_remove {broadcast,output}
//                                  restreaming to YouTube, Facebook or any RTMP(S)/SRT server; the key goes to Cloudflare only
// Anyone who may watch:
//   state   {broadcast}            whether the encoder is connected (asks Cloudflare at most every 15 s per broadcast)
//   play    {broadcast,device,replay?} a viewer session (broadcast_play_start decides who may watch) and signed HLS URLs,
//                                  valid for 45 minutes; the player renews them through `play` again
//   status                         whether broadcasting is configured on this server
// Secrets: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_STREAM_API_TOKEN (the same as stream-video); the playback signing key is the
// one stream-video already created. No credential, input id or stream key is logged.
import { asUser, dbError, json, need, preflight, service, whoami, type Deps } from '../http.ts'
import { signToken, streamKit } from './stream.ts'

const SECRETS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_API_TOKEN']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CF_ID = /^[0-9a-f]{32}$/
const DEVICE = /^[A-Za-z0-9_-]{8,64}$/
const STATE_EVERY_MS = 15_000
const TOKEN_TTL_S = 45 * 60
const AUTO_END_AFTER_MS = 3 * 3600_000          // an input still silent this long after the scheduled end is over
export const CONNECTED = new Set(['connected', 'reconnected'])

type CfEnvelope<T> = { success?: boolean; result?: T; errors?: { message?: string }[] }
export interface LiveInput {
  uid?: string
  rtmps?: { url?: string; streamKey?: string }
  srt?: { url?: string; streamId?: string; passphrase?: string }
  status?: { current?: { state?: string } } | { state?: string } | string | null
}
interface Broadcast { id: string; event_id: string; title: string; status: string; record: boolean; replay_days: number; scheduled_end: string | null; went_live_at: string | null }

/** The connection state from a live input, whichever shape Cloudflare returns it in. */
export function inputState(li: LiveInput | undefined): string | null {
  const s = li?.status
  if (!s) return null
  if (typeof s === 'string') return s
  if ('current' in s && s.current?.state) return s.current.state
  if ('state' in s && typeof s.state === 'string') return s.state
  return null
}

/** A restream destination: an RTMP(S) or SRT URL on a public host name. */
export function outputUrl(u: unknown): URL | null {
  if (typeof u !== 'string' || u.length > 300) return null
  let x: URL
  try { x = new URL(u.trim()) } catch { return null }
  if (!['rtmp:', 'rtmps:', 'srt:'].includes(x.protocol)) return null
  const h = x.hostname.toLowerCase()
  if (!h.includes('.') || /^(localhost|.*\.local|.*\.internal)$/.test(h) || /^[\d.]+$/.test(h) || h.includes(':')) return null
  return x
}

export async function handleBroadcast(req: Request, deps: Deps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in' }, 401)
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const op = typeof body.op === 'string' ? body.op : ''
  const configured = need(deps.env, ...SECRETS).length === 0
  if (op === 'status') return json({ configured })
  const OPS = ['setup', 'ingest', 'rotate', 'end', 'state', 'play', 'outputs', 'output_add', 'output_set', 'output_remove']
  if (!OPS.includes(op)) return json({ error: 'Unknown operation' }, 400)
  if (!configured) return json({ error: 'Broadcasting is not set up on this server yet.', configured: false }, 503)
  const bid = typeof body.broadcast === 'string' && UUID.test(body.broadcast) ? body.broadcast : null
  if (!bid) return json({ error: 'Choose a broadcast' }, 400)

  const now = deps.now ? deps.now() : Date.now()
  const user = asUser(deps, me.token)
  const svc = service(deps)
  const kit = streamKit(deps, now)
  const cf = <T>(path: string, init: RequestInit = {}) => kit.cf(path, init).then(async r => ({ ok: r.ok, status: r.status, body: (await r.json().catch(() => null)) as CfEnvelope<T> | null }))
  const cfError = (b: CfEnvelope<unknown> | null, fallback: string) => (b?.errors?.[0]?.message ?? fallback).slice(0, 200)

  // The broadcast as the caller may see it (row security), and whether they manage the event.
  const r = await user.rest(`/rest/v1/event_broadcasts?select=id,event_id,title,status,record,replay_days,scheduled_end,went_live_at&id=eq.${bid}`)
  const b = r.ok ? ((await r.json()) as Broadcast[])[0] : undefined
  if (!b) return json({ error: 'Broadcast not found' }, 404)
  const manages = async () => { const m = await user.rpc('can_manage_event', { eid: b.event_id }); return m.ok && (await m.json()) === true }
  const inputOf = async (): Promise<string | null> => {
    const x = await svc.rpc('broadcast_input_of', { p_broadcast: bid })
    const v = x.ok ? await x.json() : null
    return typeof v === 'string' && CF_ID.test(v) ? v : null
  }
  const ingestOf = (li: LiveInput) => ({
    rtmps: li.rtmps?.url ? { url: li.rtmps.url, key: li.rtmps.streamKey ?? '' } : null,
    srt: li.srt?.url ? { url: li.srt.url, stream_id: li.srt.streamId ?? '', passphrase: li.srt.passphrase ?? '' } : null,
  })
  const createInput = async () => {
    const c = await cf<LiveInput>('/live_inputs', { method: 'POST', body: JSON.stringify({
      meta: { name: `VYBE ${b.title}`.slice(0, 120), vybe_broadcast: b.id },
      recording: { mode: 'automatic', requireSignedURLs: true },      // automatic also makes the live HLS playable
      deleteRecordingAfterDays: 30,                                     // Cloudflare's minimum; the replay window is at most 30
    }) })
    const li = c.body?.result
    if (!c.ok || !c.body?.success || !li?.uid || !CF_ID.test(li.uid)) return { error: cfError(c.body, `Cloudflare refused to create the input (${c.status}).`) }
    const a = await svc.rpc('broadcast_attach_input', { p_broadcast: bid, p_input: li.uid })
    if (!a.ok) { await kit.cf(`/live_inputs/${li.uid}`, { method: 'DELETE' }).catch(() => null); return { error: 'Could not save the broadcast input.' } }
    return { li }
  }
  /** Asks Cloudflare whether the encoder is connected, at most every 15 s per broadcast (whoever asks first wins). */
  const refreshState = async (force = false): Promise<string> => {
    if (['ended', 'cancelled', 'setup'].includes(b.status)) return b.status
    const cutoff = new Date(now - STATE_EVERY_MS).toISOString()
    if (!force) {
      const claim = await svc.rest(`/rest/v1/event_broadcasts?id=eq.${bid}&or=(state_checked_at.is.null,state_checked_at.lt.${encodeURIComponent(cutoff)})`,
        { method: 'PATCH', headers: { prefer: 'return=representation' }, body: JSON.stringify({ state_checked_at: new Date(now).toISOString() }) })
      const won = claim.ok ? ((await claim.json()) as unknown[]).length > 0 : false
      if (!won) return b.status
    }
    const input = await inputOf()
    if (!input) return b.status
    const g = await cf<LiveInput>(`/live_inputs/${input}`)
    if (!g.ok) return b.status                                          // Cloudflare unreachable: keep what we know
    const connected = CONNECTED.has(inputState(g.body?.result) ?? '')
    const overdue = !connected && b.scheduled_end && now - Date.parse(b.scheduled_end) > AUTO_END_AFTER_MS
    if (overdue) { await finish(input); return 'ended' }
    const s = await svc.rpc('broadcast_set_state', { p_broadcast: bid, p_connected: connected, p_end: false })
    return s.ok ? String(await s.json()) : b.status
  }
  /** Ends the broadcast: refuse the encoder, end live viewing, collect (or delete) the recordings. */
  const finish = async (input: string) => {
    await kit.cf(`/live_inputs/${input}`, { method: 'PUT', body: JSON.stringify({ enabled: false }) }).catch(() => null)
    await svc.rpc('broadcast_set_state', { p_broadcast: bid, p_connected: false, p_end: true })
    await collect(input)
  }
  const collect = async (input: string) => {
    const v = await cf<{ uid?: string; duration?: number; readyToStream?: boolean }[]>(`/live_inputs/${input}/videos`)
    for (const x of v.body?.result ?? []) {
      if (!x.uid || !CF_ID.test(x.uid)) continue
      if (!b.record) { await kit.cf(`/${x.uid}`, { method: 'DELETE' }).catch(() => null); continue }
      await svc.rpc('broadcast_add_recording', { p_broadcast: bid, p_video: x.uid, p_duration: x.duration && x.duration > 0 ? Math.round(x.duration) : null, p_ready: Boolean(x.readyToStream) })
    }
  }

  // ------------------------------------------------------------ viewers
  if (op === 'state') return json({ status: await refreshState() })

  if (op === 'play') {
    const device = typeof body.device === 'string' && DEVICE.test(body.device) ? body.device : null
    if (!device) return json({ error: 'bad device' }, 400)
    const replay = body.replay === true
    if (!replay) await refreshState()
    else if (b.status === 'ended') {                                   // recordings may have become ready since the end
      const input = await inputOf(); if (input && b.record) await collect(input)
    }
    const s = await user.rpc('broadcast_play_start', { p_broadcast: bid, p_device: device, p_replay: replay })
    if (!s.ok) return json({ error: await dbError(s, 'You can’t watch this broadcast.') }, s.status === 401 ? 401 : 403)
    const g = (await s.json()) as { session: string; entitlement: string; input: string | null; recordings: { uid: string; duration_s: number | null }[] | null; status: string; title: string; replay_until: string | null }
    const key = await kit.signingKey()
    const origin = await customerOrigin()
    if (!key || !origin) return json({ error: 'Playback is not ready on this server yet.' }, 503)
    const exp = Math.floor(now / 1000) + TOKEN_TTL_S
    const sign = async (sub: string) => { const t = await signToken(sub, key.id, key.jwk, now, exp); return { hls: `${origin}/${t}/manifest/video.m3u8`, poster: `${origin}/${t}/thumbnails/thumbnail.jpg` } }
    const sources = g.input ? [{ ...(await sign(g.input)), kind: 'live' as const }]
      : await Promise.all((g.recordings ?? []).map(async x => ({ ...(await sign(x.uid)), kind: 'replay' as const, duration_s: x.duration_s })))
    return json({ session: g.session, entitlement: g.entitlement, status: g.status, title: g.title, replay_until: g.replay_until, sources, expires_at: new Date(exp * 1000).toISOString() })
  }

  // ------------------------------------------------------------ organisers
  if (!(await manages())) return json({ error: 'Only the event’s organisers can do this.' }, 403)

  if (op === 'setup' || op === 'ingest') {
    if (['ended', 'cancelled'].includes(b.status)) return json({ error: 'This broadcast is over.' }, 409)
    let input = await inputOf()
    if (!input) {
      const made = await createInput()
      if ('error' in made) return json({ error: made.error }, 502)
      return json({ ingest: ingestOf(made.li!) })
    }
    const g = await cf<LiveInput>(`/live_inputs/${input}`)
    if (g.status === 404) {                                             // deleted on Cloudflare's side: make a new one
      const made = await createInput()
      if ('error' in made) return json({ error: made.error }, 502)
      return json({ ingest: ingestOf(made.li!), replaced: true })
    }
    if (!g.ok || !g.body?.result) return json({ error: cfError(g.body, 'Could not reach Cloudflare. Try again.') }, 502)
    input = g.body.result.uid ?? input
    return json({ ingest: ingestOf(g.body.result), connected: CONNECTED.has(inputState(g.body.result) ?? '') })
  }

  if (op === 'rotate') {
    if (['live', 'interrupted', 'ended', 'cancelled'].includes(b.status)) return json({ error: 'You can change the key only before the broadcast goes live.' }, 409)
    const old = await inputOf()
    const made = await createInput()
    if ('error' in made) return json({ error: made.error }, 502)
    if (old) await kit.cf(`/live_inputs/${old}`, { method: 'DELETE' }).catch(() => null)
    return json({ ingest: ingestOf(made.li!), rotated: true })
  }

  if (op === 'end') {
    if (b.status === 'ended') return json({ status: 'ended' })
    if (!['live', 'interrupted', 'ready'].includes(b.status)) return json({ error: 'This broadcast hasn’t started.' }, 409)
    const input = await inputOf()
    if (!input) return json({ error: 'This broadcast has no input.' }, 409)
    await finish(input)
    return json({ status: 'ended' })
  }

  // Restreaming
  const input = await inputOf()
  if (!input) return json({ error: 'Set up the broadcast first.' }, 409)
  if (op === 'outputs') {
    const o = await user.rest(`/rest/v1/broadcast_outputs?select=id,label,url_host,enabled,created_at&broadcast_id=eq.${bid}&order=created_at`)
    return json({ outputs: o.ok ? await o.json() : [] })
  }
  if (op === 'output_add') {
    const url = outputUrl(body.url)
    const key = typeof body.key === 'string' ? body.key.trim() : ''
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 40) : ''
    if (!url) return json({ error: 'Paste the server URL from the platform (it starts with rtmp://, rtmps:// or srt://).' }, 400)
    if (url.protocol !== 'srt:' && (key.length < 4 || key.length > 300)) return json({ error: 'Paste the stream key from the platform.' }, 400)
    const count = await svc.rest(`/rest/v1/broadcast_outputs?select=id&broadcast_id=eq.${bid}`)
    if (count.ok && ((await count.json()) as unknown[]).length >= 5) return json({ error: 'Up to 5 restream destinations per broadcast.' }, 409)
    const c = await cf<{ uid?: string }>(`/live_inputs/${input}/outputs`, { method: 'POST', body: JSON.stringify({ url: url.toString(), streamKey: key, enabled: true }) })
    const oid = c.body?.result?.uid
    if (!c.ok || !oid || !CF_ID.test(oid)) return json({ error: cfError(c.body, 'Cloudflare refused this destination.') }, 502)
    const ins = await svc.rest('/rest/v1/broadcast_outputs', { method: 'POST', headers: { prefer: 'return=representation' },
      body: JSON.stringify({ broadcast_id: bid, label: label || url.hostname, url_host: url.hostname, cf_output_id: oid, created_by: me.id }) })
    if (!ins.ok) { await kit.cf(`/live_inputs/${input}/outputs/${oid}`, { method: 'DELETE' }).catch(() => null); return json({ error: 'Could not save the destination.' }, 500) }
    const row = ((await ins.json()) as { id: string; label: string; url_host: string; enabled: boolean }[])[0]
    return json({ output: { id: row.id, label: row.label, url_host: row.url_host, enabled: row.enabled } })
  }
  const outId = typeof body.output === 'string' && UUID.test(body.output) ? body.output : null
  if (!outId) return json({ error: 'Choose a destination' }, 400)
  const o = await svc.rest(`/rest/v1/broadcast_outputs?select=id,cf_output_id&id=eq.${outId}&broadcast_id=eq.${bid}`)
  const out = o.ok ? ((await o.json()) as { id: string; cf_output_id: string }[])[0] : undefined
  if (!out) return json({ error: 'Destination not found' }, 404)
  if (op === 'output_set') {
    const enabled = body.enabled === true
    const c = await kit.cf(`/live_inputs/${input}/outputs/${out.cf_output_id}`, { method: 'PUT', body: JSON.stringify({ enabled }) })
    if (!c.ok) return json({ error: 'Cloudflare refused the change.' }, 502)
    await svc.rest(`/rest/v1/broadcast_outputs?id=eq.${outId}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })
    return json({ enabled })
  }
  // output_remove
  const c = await kit.cf(`/live_inputs/${input}/outputs/${out.cf_output_id}`, { method: 'DELETE' })
  if (!c.ok && c.status !== 404) return json({ error: 'Cloudflare refused the change.' }, 502)
  await svc.rest(`/rest/v1/broadcast_outputs?id=eq.${outId}`, { method: 'DELETE' })
  return json({ removed: true })

  /** Where this account's Stream videos are served from (customer-<code>.cloudflarestream.com). */
  async function customerOrigin(): Promise<string | null> {
    if (deps.env.STREAM_CUSTOMER_ORIGIN && /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com$/.test(deps.env.STREAM_CUSTOMER_ORIGIN)) return deps.env.STREAM_CUSTOMER_ORIGIN
    const row = await svc.rest('/rest/v1/stream_videos?select=hls_url&hls_url=not.is.null&limit=1')
    const h = row.ok ? ((await row.json()) as { hls_url: string }[])[0]?.hls_url : undefined
    if (h) return new URL(h).origin
    const v = await cf<{ playback?: { hls?: string } }[]>('/?limit=1')
    const any = v.body?.result?.find(x => x.playback?.hls)?.playback?.hls
    return any ? new URL(any).origin : null
  }
}
