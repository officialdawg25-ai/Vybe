// vybe-intelligence: the only place VYBE calls Workers AI.
//
// Every request is accounted in Supabase BEFORE the model runs (ai_reserve) and AFTER (ai_settle). Both calls are made
// with the member's own session plus this Worker's key, so this Worker needs no service-role key, and the app cannot
// reserve or settle on its own (it never has the key). Nothing the member wrote is logged here or kept by AI Gateway
// (collectLog: false); the model is zero-data-retention.
import {
  assistMessages, cleanRecap, cleanTriage, corsHeaders, expressionMessages, parseAssist, parseExpression, readJson, readModelResult, readVectors, REFUSALS, TASKS,
} from './core'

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

async function rpc<T>(env: Env, token: string, fn: string, args: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  const r = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
    const cors = corsHeaders(request.headers.get('Origin'), allowed)
    const reply: Json = (b, st) => json(b, st, cors)
    const url = new URL(request.url)
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (request.method === 'GET' && url.pathname === '/health') return reply({ ok: true, service: 'vybe-intelligence' }, 200)
    const routes = ['/v1/expression', '/v1/assist', '/v1/embed']
    if (request.method !== 'POST' || !routes.includes(url.pathname)) return reply({ error: 'not_found' }, 404)
    if (!env.AI_WORKER_KEY || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return reply({ error: 'not_configured' }, 503)

    const auth = request.headers.get('Authorization') ?? ''
    if (!auth.startsWith('Bearer ')) return reply({ error: 'sign_in' }, 401)
    const token = auth.slice(7)

    let body: unknown
    try { body = await request.json() } catch { return reply({ error: 'bad_request' }, 400) }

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
