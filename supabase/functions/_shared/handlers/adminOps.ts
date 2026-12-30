import { asUser, bearer, dbError, json, need, preflight, service, whoami, type Deps } from '../http.ts'
import { roomService } from '../livekit.ts'

/**
 * The command centre's worker (migrations 124 and 125).
 *  - {task:'health'} and {task:'providers'}: called by the database scheduler with its own worker key.
 *  - {task:'run', what:'health'|'providers'} and {task:'recover', user_id, reason}: called by an administrator; the database
 *    decides whether they may (admin_can / admin_recovery_begin run as the caller).
 * Each provider is asked on its own with a time limit, so one that is down never holds up the others.
 */
type Usage = { metric: string; day: string; qty: number; unit: string }
type Cost = { service: string; from: string; to: string; amount: number; currency: string }
type Rpc = ReturnType<typeof service>
const CF = 'https://api.cloudflare.com/client/v4'
const GB = 1e9
const clip = (e: unknown) => String((e as Error)?.message ?? e).replace(/\s+/g, ' ').slice(0, 200)

async function timed(deps: Deps, url: string, init: RequestInit = {}, ms = 8000): Promise<{ r: Response; ms: number }> {
  const t = Date.now()
  const r = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
  return { r, ms: Date.now() - t }
}

export async function runHealth(deps: Deps, svc: Rpc): Promise<Record<string, string>> {
  const { env } = deps
  const out: Record<string, string> = {}
  const put = async (key: string, status: string, detail: string, latency?: number) => {
    out[key] = status
    await svc.rpc('health_put', { p_key: key, p_status: status, p_detail: detail, p_latency: latency ?? null })
  }
  const http = async (key: string, url: string, headers: Record<string, string> = {}) => {
    try {
      const { r, ms } = await timed(deps, url, { headers })
      await r.body?.cancel().catch(() => {})
      await put(key, !r.ok ? 'down' : ms > 3000 ? 'degraded' : 'up', r.ok ? `Answered in ${ms} ms` : `Answered with ${r.status}`, ms)
    } catch (e) { await put(key, 'down', `No answer: ${clip(e)}`) }
  }
  const apikey = env.SUPABASE_ANON_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY!
  await Promise.all([
    http('auth', `${env.SUPABASE_URL}/auth/v1/health`, { apikey }),
    http('storage', `${env.SUPABASE_URL}/storage/v1/status`, { apikey }),
    env.APP_ORIGIN ? http('app', `${env.APP_ORIGIN.replace(/\/$/, '')}/`) : put('app', 'unknown', 'APP_ORIGIN is not set'),
    (async () => {
      if (need(env, 'LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET').length) return put('livekit', 'unknown', 'LiveKit is not set up')
      const t = Date.now()
      try {
        const r = await roomService({ ...deps, fetch: ((u: string, i: RequestInit) => deps.fetch(u, { ...i, signal: AbortSignal.timeout(8000) })) as typeof fetch }, 'ListRooms', {})
        const ms = Date.now() - t
        const rooms = r.ok ? ((await r.json().catch(() => ({}))) as { rooms?: unknown[] }).rooms?.length ?? 0 : 0
        await put('livekit', !r.ok ? 'down' : ms > 3000 ? 'degraded' : 'up', r.ok ? `${rooms} rooms open` : `Answered with ${r.status}`, ms)
      } catch (e) { await put('livekit', 'down', `No answer: ${clip(e)}`) }
    })(),
  ])
  return out
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10)

/** Asks Cloudflare's analytics API. Days are UTC, as Cloudflare counts them. */
async function graphql<T>(deps: Deps, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
  const { r } = await timed(deps, `${CF}/graphql`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: { a: deps.env.CLOUDFLARE_ACCOUNT_ID, ...variables } }) }, 15000)
  const b = (await r.json().catch(() => ({}))) as { data?: { viewer?: { accounts?: T[] } }; errors?: { message: string }[] | null }
  if (!r.ok || b.errors?.length) throw new Error(b.errors?.[0]?.message ?? `Cloudflare answered with ${r.status}`)
  const acc = b.data?.viewer?.accounts?.[0]
  if (!acc) throw new Error('Cloudflare returned no account')
  return acc
}

/** R2 operations by price class, as listed on developers.cloudflare.com/r2/pricing. Deletes are free. */
const CLASS_A = new Set(['ListBuckets', 'PutBucket', 'ListObjects', 'ListObjectsV2', 'PutObject', 'CopyObject', 'CompleteMultipartUpload', 'CreateMultipartUpload', 'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart', 'UploadPartCopy', 'ListParts', 'PutBucketEncryption', 'PutBucketCors', 'PutBucketLifecycleConfiguration'])
const CLASS_B = new Set(['HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors', 'GetBucketLifecycleConfiguration'])

const usageOf: Record<string, (deps: Deps, token: string, day: string) => Promise<Usage[]>> = {
  async cloudflare_workers(deps, token, day) {
    const a = await graphql<{ w: { sum: { requests: number; errors: number } }[] }>(deps, token,
      'query($a:string!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){w:workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:$s,datetime_leq:$e}){sum{requests errors}}}}}', { s: `${day}T00:00:00Z`, e: `${day}T23:59:59Z` })
    const sum = (k: 'requests' | 'errors') => a.w.reduce((n, x) => n + x.sum[k], 0)
    return [{ metric: 'requests', day, qty: sum('requests'), unit: 'requests' }, { metric: 'errors', day, qty: sum('errors'), unit: 'requests' }]
  },
  async cloudflare_r2(deps, token, day) {
    const a = await graphql<{ o: { sum: { requests: number }; dimensions: { actionType: string } }[]; s: { max: { payloadSize: number; metadataSize: number }; dimensions: { bucketName: string } }[] }>(deps, token,
      'query($a:string!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){o:r2OperationsAdaptiveGroups(limit:10000,filter:{date:$d}){sum{requests} dimensions{actionType}} s:r2StorageAdaptiveGroups(limit:10000,filter:{date:$d}){max{payloadSize metadataSize} dimensions{bucketName}}}}}', { d: day })
    const ops = (set: Set<string>) => a.o.filter(x => set.has(x.dimensions.actionType)).reduce((n, x) => n + x.sum.requests, 0)
    const out: Usage[] = [{ metric: 'class_a', day, qty: ops(CLASS_A), unit: 'operations' }, { metric: 'class_b', day, qty: ops(CLASS_B), unit: 'operations' }]
    if (a.s.length) out.push({ metric: 'storage_gb', day, qty: a.s.reduce((n, x) => n + x.max.payloadSize + x.max.metadataSize, 0) / GB, unit: 'GB' })
    return out
  },
  async cloudflare_stream(deps, token, day) {
    const next = dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + 864e5))
    const a = await graphql<{ m: { sum: { minutesViewed: number } }[] }>(deps, token,
      'query($a:string!,$s:Date!,$e:Date!){viewer{accounts(filter:{accountTag:$a}){m:streamMinutesViewedAdaptiveGroups(limit:10000,filter:{date_geq:$s,date_lt:$e}){sum{minutesViewed}}}}}', { s: day, e: next })
    const out: Usage[] = [{ metric: 'minutes_delivered', day, qty: a.m.reduce((n, x) => n + x.sum.minutesViewed, 0), unit: 'minutes' }]
    if (deps.env.CLOUDFLARE_STREAM_API_TOKEN && day === dayOf(new Date(deps.now?.() ?? Date.now()))) {   // stored minutes are only known for right now
      const { r } = await timed(deps, `${CF}/accounts/${deps.env.CLOUDFLARE_ACCOUNT_ID}/stream/storage-usage`, { headers: { authorization: `Bearer ${deps.env.CLOUDFLARE_STREAM_API_TOKEN}` } })
      const b = (await r.json().catch(() => null)) as { result?: { totalStorageMinutes?: number } } | null
      if (r.ok && b?.result?.totalStorageMinutes != null) out.push({ metric: 'minutes_stored', day, qty: b.result.totalStorageMinutes, unit: 'minutes' })
    }
    return out
  },
}

const owner = (s: string) => (/\br2\b/i.test(s) ? 'cloudflare_r2' : /stream/i.test(s) ? 'cloudflare_stream' : /workers ai/i.test(s) ? 'cloudflare_ai' : 'cloudflare_workers')

/** What Cloudflare has billed so far for a month, from its billable-usage API, per provider in the register. */
async function cloudflareCosts(deps: Deps, token: string, from: string, to: string): Promise<Record<string, Cost[]>> {
  const { r } = await timed(deps, `${CF}/accounts/${deps.env.CLOUDFLARE_ACCOUNT_ID}/billable-usage?from=${from}&to=${to}`, { headers: { authorization: `Bearer ${token}` } }, 15000)
  const b = (await r.json().catch(() => ({}))) as { result?: Record<string, unknown>[]; errors?: { message: string }[] }
  if (!r.ok || !Array.isArray(b.result)) throw new Error(b.errors?.[0]?.message ?? `Billing answered with ${r.status}`)
  const sums = new Map<string, Cost>()
  for (const x of b.result) {
    const name = String(x.ServiceName ?? x.ServiceFamilyName ?? 'Cloudflare'), amount = Number(x.BilledCost), currency = String(x.BillingCurrency ?? '')
    if (!Number.isFinite(amount) || !/^[A-Z]{3}$/.test(currency)) continue
    const c = sums.get(name) ?? { service: name, from, to, amount: 0, currency }
    c.amount += amount; sums.set(name, c)
  }
  const out: Record<string, Cost[]> = {}
  for (const c of sums.values()) (out[owner(c.service)] ??= []).push({ ...c, amount: Math.round(c.amount * 1e4) / 1e4 })
  return out
}

export async function runProviders(deps: Deps, svc: Rpc): Promise<Record<string, string>> {
  const { env } = deps
  const out: Record<string, string> = {}
  const due = ((await (await svc.rpc('provider_sync_due', {})).json().catch(() => [])) ?? []) as string[]
  const token = env.CLOUDFLARE_BILLING_TOKEN
  const keys = [...Object.keys(usageOf), 'cloudflare_ai'].filter(k => due.includes(k))
  if (!token || !env.CLOUDFLARE_ACCOUNT_ID) { for (const k of keys) out[k] = 'not connected'; return out }   // stays "needs a token"; never an error or a zero
  const now = new Date(deps.now?.() ?? Date.now()), today = dayOf(now), yesterday = dayOf(new Date(+now - 864e5))
  const month = (d: string) => `${d.slice(0, 7)}-01`
  const costs: Record<string, Cost[]> = {}
  let billing = ''
  try {
    // Early in a month last month's final days may still be arriving, so it is read once more.
    for (const [f, t] of month(yesterday) !== month(today) || now.getUTCDate() <= 3 ? [[month(dayOf(new Date(Date.parse(`${month(today)}T00:00:00Z`) - 864e5))), dayOf(new Date(Date.parse(`${month(today)}T00:00:00Z`) - 864e5))], [month(today), today]] : [[month(today), today]])
      for (const [k, v] of Object.entries(await cloudflareCosts(deps, token, f, t))) (costs[k] ??= []).push(...v)
  } catch (e) { billing = clip(e) }
  await Promise.all(keys.map(async k => {
    try {
      const usage = usageOf[k] ? (await Promise.all([usageOf[k](deps, token, yesterday), usageOf[k](deps, token, today)])).flat() : []
      if (!usageOf[k] && billing) throw new Error(`Billing: ${billing}`)
      await svc.rpc('provider_sync_store', { p_provider: k, p_ok: true, p_error: null, p_usage: usage, p_costs: costs[k] ?? [] })
      out[k] = billing ? `usage only (billing: ${billing})` : 'ok'
    } catch (e) {
      out[k] = clip(e)
      await svc.rpc('provider_sync_store', { p_provider: k, p_ok: false, p_error: clip(e) })
    }
  }))
  return out
}

export async function handleAdminOps(req: Request, deps: Deps): Promise<Response> {
  const pf = preflight(req); if (pf) return pf
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  if (need(deps.env, 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY').length) return json({ error: 'Not configured' }, 503)
  const p = (await req.json().catch(() => ({}))) as { task?: string; what?: string; user_id?: string; reason?: string }
  const svc = service(deps)
  if (p.task === 'health' || p.task === 'providers') {
    const key = bearer(req)
    const ok = key.length >= 32 && (await (await svc.rpc('ops_worker_ok', { p_key: key })).json().catch(() => false)) === true
    if (!ok) return json({ error: 'forbidden' }, 403)
    return json({ result: await (p.task === 'health' ? runHealth : runProviders)(deps, svc) })
  }
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in first.' }, 401)
  const user = asUser(deps, me.token)
  if (p.task === 'run' && (p.what === 'health' || p.what === 'providers')) {
    const may = await user.rpc('admin_can', { p_permission: p.what === 'health' ? 'infra.manage' : 'costs.manage' })
    if (!may.ok || (await may.json().catch(() => false)) !== true) return json({ error: 'You don’t have permission for this.' }, 403)
    return json({ result: await (p.what === 'health' ? runHealth : runProviders)(deps, svc) })
  }
  if (p.task === 'recover') {
    if (!/^[0-9a-f-]{36}$/i.test(p.user_id ?? '')) return json({ error: 'Missing account.' }, 400)
    if (!deps.env.APP_ORIGIN) return json({ error: 'APP_ORIGIN is not set.' }, 503)
    const begin = await user.rpc('admin_recovery_begin', { p_id: p.user_id, p_reason: p.reason ?? '' })
    if (!begin.ok) return json({ error: await dbError(begin, 'Could not start the recovery.') }, begin.status === 401 || begin.status === 403 ? 403 : 400)
    const email = (await (await svc.rpc('recovery_address', { p_id: p.user_id })).json().catch(() => null)) as string | null
    if (!email) return json({ error: 'This account has no email address.' }, 400)
    const redirect = `${deps.env.APP_ORIGIN.replace(/\/$/, '')}/reset`
    const r = await deps.fetch(`${deps.env.SUPABASE_URL}/auth/v1/recover?redirect_to=${encodeURIComponent(redirect)}`, { method: 'POST', headers: { apikey: deps.env.SUPABASE_ANON_KEY ?? deps.env.SUPABASE_SERVICE_ROLE_KEY!, 'content-type': 'application/json' }, body: JSON.stringify({ email }) })
    if (!r.ok) return json({ error: r.status === 429 ? 'A link was sent a moment ago. Wait a minute.' : 'The email could not be sent.' }, 502)
    return json({ ok: true })   // the address is never sent back to the administrator
  }
  return json({ error: 'Unknown task' }, 400)
}
