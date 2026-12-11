// vybe-intelligence: the only place VYBE calls Workers AI.
//
// Every request is accounted in Supabase BEFORE the model runs (ai_reserve) and AFTER (ai_settle). Both calls are made
// with the member's own session plus this Worker's key, so this Worker needs no service-role key, and the app cannot
// reserve or settle on its own (it never has the key). Nothing the member wrote is logged here or kept by AI Gateway
// (collectLog: false); the model is zero-data-retention.
import {
  assistMessages, cleanHighlights, cleanRecap, cleanTriage, corsHeaders, expressionMessages, parseAssist, parseExpression, readJson, readModelResult, readVectors, REFUSALS, TASKS,
} from './core'
import { scanItem, type ClaimItem, type ScanDeps, type Thresholds } from './screen'

interface Env {
  AI: { run(model: string, input: unknown, options?: unknown): Promise<unknown> }
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
  AI_WORKER_KEY: string
  ALLOWED_ORIGINS: string
  AI_GATEWAY_ID?: string
}

const json = (body: unknown, status: number, cors: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })

/** token null: no member session (the scheduled sweep), so the request runs as anon and only the worker key counts. */
async function rpc<T>(env: Env, token: string | null, fn: string, args: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  const r = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_ANON_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  })
  if (!r.ok) return { ok: false, status: r.status }
  return { ok: true, data: (await r.json()) as T }
}

interface Reserve { ok: boolean; reason?: string; request_id?: string; model?: string; max_out_tokens?: number; available?: number }
type Json = (body: unknown, status: number) => Response | Promise<Response>

/** Reserve → run → settle. The model only runs once the database has agreed to pay for it. */
async function metered(env: Env, token: string, feature: string, idem: string, reply: Json,
  run: (model: string, maxOut: number) => Promise<{ value: unknown; tin: number; tout: number; estimated: boolean }>): Promise<Response> {
  const res = await rpc<Reserve>(env, token, 'ai_reserve', { p_key: env.AI_WORKER_KEY, p_feature: feature, p_idem: idem })
  if (!res.ok) return reply({ error: res.status === 401 ? 'sign_in' : 'unavailable' }, res.status === 401 ? 401 : 502)
  const hold = res.data
  if (!hold.ok || !hold.request_id || !hold.model) {
    const why = REFUSALS[hold.reason ?? 'off'] ?? REFUSALS.off
    return reply({ error: hold.reason ?? 'off', message: why.message, available: hold.available }, why.status)
  }
  let value: unknown = null, tin = 0, tout = 0, estimated = false, failure: string | null = null
  try {
    const r = await run(hold.model, hold.max_out_tokens ?? 400)
    value = r.value; tin = r.tin; tout = r.tout; estimated = r.estimated
    if (value == null || value === '') failure = 'empty'
  } catch (e) {
    failure = e instanceof Error ? e.message.slice(0, 200) : 'model_error'
  }
  const settled = await rpc<{ neurons: number }>(env, token, 'ai_settle', {
    p_key: env.AI_WORKER_KEY, p_request: hold.request_id, p_tokens_in: tin, p_tokens_out: tout,
    p_ok: !failure, p_error: failure ? (estimated ? `${failure} (estimated)` : failure) : null,
  })
  // If settling fails the hold is released after five minutes; the member still gets their result.
  const neurons = settled.ok ? settled.data.neurons : null
  if (failure) return reply({ error: 'model', message: 'VYBE Intelligence couldn’t finish that. Try again.', neurons }, 502)
  return reply({ value, neurons, estimated, request_id: hold.request_id }, 200)
}

async function chat(env: Env, model: string, messages: { role: string; content: string }[], maxOut: number, feature: string, temperature = 0.4) {
  const out = await env.AI.run(model, { messages, max_tokens: maxOut, temperature, chat_template_kwargs: { enable_thinking: false } },
    { gateway: { id: env.AI_GATEWAY_ID || 'default', collectLog: false, skipCache: true, metadata: { feature } } })
  const r = readModelResult(out, messages.reduce((n, m) => n + m.content.length, 0))
  return { text: r.text, tin: r.usage.tokensIn, tout: r.usage.tokensOut, estimated: r.usage.estimated }
}

// ---------------------------------------------------------------- safety scanner
type Claim = Thresholds & { items: ClaimItem[]; reason?: string }

function scanDeps(env: Env): ScanDeps {
  const gw = { gateway: { id: env.AI_GATEWAY_ID || 'default', collectLog: false, skipCache: true, metadata: { feature: 'safety_scan' } } }
  return {
    ai: (model, input) => env.AI.run(model, input, gw),
    get: async (url, max) => {
      const r = await fetch(url).catch(() => null)
      if (!r || !r.ok || !r.body) return null
      if (Number(r.headers.get('content-length') ?? 0) > max) { await r.body.cancel().catch(() => {}); return { tooBig: true } }
      const parts: Uint8Array[] = []; let n = 0
      const rd = r.body.getReader()
      for (;;) {
        const { done, value } = await rd.read()
        if (done) break
        n += value.length
        if (n > max) { await rd.cancel().catch(() => {}); return { tooBig: true } }
        parts.push(value)
      }
      const bytes = new Uint8Array(n); let o = 0
      for (const p of parts) { bytes.set(p, o); o += p.length }
      return { bytes }
    },
    urls: async paths => {
      const r = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/media-scan`, {
        method: 'POST', headers: { apikey: env.SUPABASE_ANON_KEY, 'x-worker-key': env.AI_WORKER_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ paths }),
      }).catch(() => null)
      return r?.ok ? ((await r.json()) as Awaited<ReturnType<ScanDeps['urls']>>) : null
    },
  }
}

/** Claim waiting items (or one named item), check them, report. The database applies the outcome. */
async function sweep(env: Env, token: string | null, item: string | null, limit: number): Promise<{ checked: number; reason?: string }> {
  const c = await rpc<Claim>(env, token, 'mod_claim', { p_key: env.AI_WORKER_KEY, p_item: item, p_limit: limit })
  if (!c.ok) return { checked: 0, reason: 'unavailable' }
  if (!c.data.items.length) return { checked: 0, reason: c.data.reason }
  const d = scanDeps(env)
  const results = []
  for (const it of c.data.items) results.push(await scanItem(d, it, c.data))   // one at a time: Worker CPU and subrequest limits
  const v = await rpc<number>(env, token, 'mod_verdict', { p_key: env.AI_WORKER_KEY, p_items: results })
  return { checked: v.ok ? v.data : 0, reason: v.ok ? undefined : 'verdict_failed' }
}

/** A plain steel-blue 64×64 picture: the self-test never uses anyone's content. */
const TEST_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwJfOYGYyoCH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYB5E7BWgv4ozIAAAAASUVORK5CYII='

/** Deploy check (the workflow holds the key): both text models and the image model answer in a shape we can read. */
async function selftest(env: Env) {
  const png = Uint8Array.from(atob(TEST_PNG), c => c.charCodeAt(0))
  const base = scanDeps(env)
  const d: ScanDeps = { ai: base.ai, get: async () => ({ bytes: png }), urls: async () => ({ items: { 'selftest/blue.png': { kind: 'file', url: 'selftest' } }, processing: [] }) }
  const t: Thresholds = { text_block: ['S1', 'S3', 'S4', 'S9', 'S10'], text_review: ['S2', 'S5', 'S7', 'S11', 'S12'], media_block: 0.85, media_review: 0.5 }
  const r = await scanItem(d, { type: 'post', id: '00000000-0000-4000-8000-000000000000', attempt: 1, text: 'Lovely sunset at the beach with friends today.', media: [{ path: 'selftest/blue.png', type: 'image' }] }, t)
  return { ok: r.signals.length === 3 && r.signals.every(s => s.verdict === 'safe'), signals: r.signals.map(s => ({ source: s.source, model: s.model, verdict: s.verdict, categories: s.categories, neurons: s.neurons, note: s.note })) }
}

export default {
  // Every minute: anything still waiting (the app asks for an immediate check after posting; this catches the rest).
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    if (!env.AI_WORKER_KEY || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return
    ctx.waitUntil(sweep(env, null, null, 3))
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
    const cors = corsHeaders(request.headers.get('Origin'), allowed)
    const reply: Json = (b, st) => json(b, st, cors)
    const url = new URL(request.url)
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (request.method === 'GET' && url.pathname === '/health') return reply({ ok: true, service: 'vybe-intelligence' }, 200)
    if (request.method === 'POST' && url.pathname === '/v1/selftest') {
      const k = request.headers.get('x-worker-key') ?? ''
      if (!env.AI_WORKER_KEY || k.length < 32 || k !== env.AI_WORKER_KEY) return reply({ error: 'forbidden' }, 403)
      return reply(await selftest(env), 200)
    }
    const routes = ['/v1/expression', '/v1/assist', '/v1/embed', '/v1/screen']
    if (request.method !== 'POST' || !routes.includes(url.pathname)) return reply({ error: 'not_found' }, 404)
    if (!env.AI_WORKER_KEY || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return reply({ error: 'not_configured' }, 503)

    const auth = request.headers.get('Authorization') ?? ''
    if (!auth.startsWith('Bearer ')) return reply({ error: 'sign_in' }, 401)
    const token = auth.slice(7)

    let body: unknown
    try { body = await request.json() } catch { return reply({ error: 'bad_request' }, 400) }

    // /v1/screen {id}: check one post or comment now (the author's app asks right after posting). Only queued items are
    // checked, each once per claim, so asking again or for someone else's item changes nothing.
    if (url.pathname === '/v1/screen') {
      const id = (body as { id?: unknown })?.id
      if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return reply({ error: 'bad_request' }, 400)
      const r = await sweep(env, token, id, 1)
      return reply(r, 200)
    }

    if (url.pathname === '/v1/expression') {
      const input = parseExpression(body)
      if ('error' in input) return reply({ error: input.error }, 400)
      return metered(env, token, 'expression', input.idem, (b, st) => {
        const o = b as { value?: unknown; neurons?: number; estimated?: boolean }
        return reply(st === 200 ? { text: o.value, neurons: o.neurons, estimated: o.estimated } : b, st)
      }, async (model, maxOut) => {
        const c = await chat(env, model, expressionMessages(input), maxOut, 'expression')
        return { value: c.text, tin: c.tin, tout: c.tout, estimated: c.estimated }
      })
    }

    if (url.pathname === '/v1/assist') {
      const input = parseAssist(body)
      if ('error' in input) return reply({ error: input.error }, 400)
      const def = TASKS[input.task]
      // Context is read with the member's own session BEFORE anything is reserved: if they may not see it, nothing is spent.
      let ctx: unknown = null
      if (def.ctx) {
        const c = await rpc<unknown>(env, token, 'ai_ctx', { p_key: env.AI_WORKER_KEY, p_task: def.ctx, p_id: input.id })
        if (!c.ok) return reply({ error: c.status === 401 ? 'sign_in' : 'unavailable' }, c.status === 401 ? 401 : 502)
        if (c.data == null) return reply({ error: 'no_access', message: REFUSALS.no_access.message }, 403)
        ctx = c.data
      }
      return metered(env, token, def.feature, input.idem, async (b, st) => {
        if (st === 200 && input.task === 'report_triage') {
          const v = (b as { value: { label: string; priority: string }; request_id: string })
          const saved = await rpc<null>(env, token, 'ai_triage_save', { p_key: env.AI_WORKER_KEY, p_report: input.id, p_label: v.value.label, p_priority: v.value.priority, p_request: v.request_id })
          if (!saved.ok) return reply({ error: 'unavailable' }, 502)
        }
        return reply(b, st)
      }, async (model, maxOut) => {
        const c = await chat(env, model, assistMessages(input, ctx), maxOut, def.feature, def.json ? 0.2 : 0.5)
        let value: unknown = c.text
        if (input.task === 'recap_story') value = cleanRecap(readJson(c.text))
        else if (input.task === 'report_triage') value = cleanTriage(readJson(c.text))
        else if (input.task === 'conversation_highlights') value = cleanHighlights(readJson(c.text), ctx)
        return { value, tin: c.tin, tout: c.tout, estimated: c.estimated }
      })
    }

    // /v1/embed: one batch of Discover matching, started by an admin. The database refuses anyone else.
    const idem = typeof (body as { idem?: unknown })?.idem === 'string' ? (body as { idem: string }).idem : ''
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(idem)) return reply({ error: 'bad_request' }, 400)
    const pending = await rpc<{ items: { kind: string; id: string; text: string; hash: string }[]; left: number; done: number } | null>(
      env, token, 'ai_embed_pending', { p_key: env.AI_WORKER_KEY, p_limit: 16 })
    if (!pending.ok) return reply({ error: pending.status === 401 ? 'sign_in' : 'unavailable' }, pending.status === 401 ? 401 : 502)
    if (!pending.data) return reply({ error: 'no_access', message: REFUSALS.no_access.message }, 403)
    const items = pending.data.items
    if (!items.length) return reply({ stored: 0, left: 0, done: pending.data.done }, 200)
    let stored = 0
    const out = await metered(env, token, 'discover_embed', idem, (b, st) => reply(b, st), async model => {
      const res = await env.AI.run(model, { text: items.map(i => i.text) },
        { gateway: { id: env.AI_GATEWAY_ID || 'default', collectLog: false, skipCache: true, metadata: { feature: 'discover_embed' } } })
      const vecs = readVectors(res, items.length)
      if (!vecs) return { value: null, tin: 0, tout: 0, estimated: true }
      const s = await rpc<number>(env, token, 'ai_embed_store', { p_key: env.AI_WORKER_KEY, p_items: items.map((i, n) => ({ kind: i.kind, id: i.id, hash: i.hash, vec: vecs[n] })) })
      if (!s.ok) throw new Error('store_failed')
      stored = s.data
      const chars = items.reduce((n, i) => n + i.text.length, 0)
      return { value: stored, tin: Math.ceil(chars / 4), tout: 0, estimated: true }
    })
    if (out.status !== 200) return out
    return reply({ stored, left: Math.max(0, pending.data.left - stored), done: pending.data.done + stored }, 200)
  },
}
