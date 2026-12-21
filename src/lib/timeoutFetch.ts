/** A fetch for supabase-js that stops waiting on a dead or captive connection instead of the browser's
 *  multi-minute default. Only database (/rest/v1) and function (/functions/v1) calls get a deadline; storage
 *  uploads, auth and realtime are left alone. Nothing is retried here: the caller's own error and Retry UI runs.
 *  Functions that move money or do long work are exempt, so a slow answer is never mistaken for a failure. */
export const REST_TIMEOUT_MS = 30_000
export const FUNCTION_TIMEOUT_MS = 60_000
const NO_DEADLINE = new Set(['media-process', 'refund-process', 'payout-account'])

export function deadlineFor(url: string): number | null {
  let path: string
  try { path = new URL(url).pathname } catch { return null }
  if (path.includes('/rest/v1/')) return REST_TIMEOUT_MS
  const fn = /\/functions\/v1\/([^/?]+)/.exec(path)?.[1]
  if (fn) return NO_DEADLINE.has(fn) ? null : FUNCTION_TIMEOUT_MS
  return null
}

export function withDeadline(base: typeof fetch = (...a) => fetch(...a), timeout: (ms: number) => AbortSignal = ms => AbortSignal.timeout(ms)): typeof fetch {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const ms = deadlineFor(url)
    if (ms == null || typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') return base(input, init)
    const deadline = timeout(ms)
    const own = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const signal = own && typeof AbortSignal.any === 'function' ? AbortSignal.any([own, deadline]) : own ?? deadline
    return base(input, { ...init, signal })
  }
}
