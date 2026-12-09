// vybe-intelligence: the only place VYBE calls Workers AI.
//
// Every request is accounted in Supabase BEFORE the model runs (ai_reserve) and AFTER (ai_settle). Both calls are made
// with the member's own session plus this Worker's key, so this Worker needs no service-role key, and the app cannot
// reserve or settle on its own (it never has the key). Nothing the member wrote is logged here or kept by AI Gateway
// (collectLog: false); the model is zero-data-retention.
import { corsHeaders, expressionMessages, parseExpression, readModelResult, REFUSALS } from './core'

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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
    const cors = corsHeaders(request.headers.get('Origin'), allowed)
    const url = new URL(request.url)
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (request.method === 'GET' && url.pathname === '/health') return json({ ok: true, service: 'vybe-intelligence' }, 200, cors)
    if (request.method !== 'POST' || url.pathname !== '/v1/expression') return json({ error: 'not_found' }, 404, cors)
    if (!env.AI_WORKER_KEY || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return json({ error: 'not_configured' }, 503, cors)

    const auth = request.headers.get('Authorization') ?? ''
    if (!auth.startsWith('Bearer ')) return json({ error: 'sign_in' }, 401, cors)
    const token = auth.slice(7)

    let body: unknown
    try { body = await request.json() } catch { return json({ error: 'bad_request' }, 400, cors) }
    const input = parseExpression(body)
    if ('error' in input) return json({ error: input.error }, 400, cors)

    const res = await rpc<Reserve>(env, token, 'ai_reserve', { p_key: env.AI_WORKER_KEY, p_feature: 'expression', p_idem: input.idem })
    if (!res.ok) return json({ error: res.status === 401 ? 'sign_in' : 'unavailable' }, res.status === 401 ? 401 : 502, cors)
    const hold = res.data
    if (!hold.ok || !hold.request_id || !hold.model) {
      const why = REFUSALS[hold.reason ?? 'off'] ?? REFUSALS.off
      return json({ error: hold.reason ?? 'off', message: why.message, available: hold.available }, why.status, cors)
    }

    const messages = expressionMessages(input)
    const promptChars = messages.reduce((n, m) => n + m.content.length, 0)
    let text = '', tin = 0, tout = 0, estimated = false, failure: string | null = null
    try {
      const out = await env.AI.run(hold.model, {
        messages, max_tokens: hold.max_out_tokens ?? 400, temperature: 0.4,
        chat_template_kwargs: { enable_thinking: false },
      }, { gateway: { id: env.AI_GATEWAY_ID || 'default', collectLog: false, skipCache: true, metadata: { feature: 'expression' } } })
      const r = readModelResult(out, promptChars)
      text = r.text; tin = r.usage.tokensIn; tout = r.usage.tokensOut; estimated = r.usage.estimated
      if (!text) failure = 'empty'
    } catch (e) {
      failure = e instanceof Error ? e.message.slice(0, 200) : 'model_error'
    }

    const settled = await rpc<{ neurons: number }>(env, token, 'ai_settle', {
      p_key: env.AI_WORKER_KEY, p_request: hold.request_id, p_tokens_in: tin, p_tokens_out: tout,
      p_ok: !failure, p_error: failure ? (estimated ? `${failure} (estimated)` : failure) : null,
    })
    // If settling fails the hold is released after five minutes; the member still gets their text.
    const neurons = settled.ok ? settled.data.neurons : null
    if (failure) return json({ error: 'model', message: 'Writing help couldn’t finish that. Try again.', neurons }, 502, cors)
    return json({ text, neurons, estimated }, 200, cors)
  },
}
