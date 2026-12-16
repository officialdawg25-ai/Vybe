import type { Deps } from './http.ts'

/**
 * Firebase Cloud Messaging HTTP v1 without the Admin SDK: a service-account JWT (RS256, WebCrypto) is exchanged for a
 * one-hour Google access token, cached in memory for 55 minutes. The service account comes from the
 * FCM_SERVICE_ACCOUNT_JSON Edge Function secret and is never logged or returned.
 */
export interface ServiceAccount { project_id: string; client_email: string; private_key: string; token_uri?: string }

export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw) return null
  try {
    const sa = JSON.parse(raw) as Partial<ServiceAccount> & { type?: string }
    if (!sa.client_email || !sa.private_key?.includes('PRIVATE KEY') || !sa.project_id) return null
    return { project_id: sa.project_id, client_email: sa.client_email, private_key: sa.private_key, token_uri: sa.token_uri }
  } catch { return null }
}

const b64url = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b as ArrayBuffer)
  let s = ''; for (const x of bytes) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function importKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '')
  const der = Uint8Array.from(atob(body), c => c.charCodeAt(0))
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
}

export async function signJwt(sa: ServiceAccount, nowSec: number): Promise<string> {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: nowSec, exp: nowSec + 3600 }))
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await importKey(sa.private_key), new TextEncoder().encode(`${head}.${claims}`))
  return `${head}.${claims}.${b64url(sig)}`
}

const cache: { token?: string; until?: number; who?: string } = {}
export const resetTokenCache = () => { delete cache.token; delete cache.until; delete cache.who }

export async function accessToken(sa: ServiceAccount, deps: Deps): Promise<string> {
  const now = deps.now?.() ?? Date.now()
  if (cache.token && cache.who === sa.client_email && (cache.until ?? 0) > now) return cache.token
  const assertion = await signJwt(sa, Math.floor(now / 1000))
  const r = await deps.fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${assertion}` })
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number }
  if (!r.ok || !j.access_token) throw new Error(`Google token exchange failed (HTTP ${r.status})`)
  cache.token = j.access_token; cache.who = sa.client_email; cache.until = now + Math.min(55 * 60, (j.expires_in ?? 3600) - 60) * 1000
  return j.access_token
}

export interface PushMessage { title: string; body: string; route: string }
/** VYBE's notification channel in the Android app (shell 6+). Older apps don't have it, and Firebase falls back to its own. */
export const ANDROID_CHANNEL = 'vybe_activity'
/** 'sent' | 'dead' (token no longer valid: switch it off) | 'retry' (quota / server error) | 'error' (our request was wrong). */
export type SendResult = 'sent' | 'dead' | 'retry' | 'error'

export async function sendToToken(sa: ServiceAccount, projectId: string, token: string, m: PushMessage, deps: Deps): Promise<{ result: SendResult; code?: string }> {
  const auth = await accessToken(sa, deps)
  const r = await deps.fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`, {
    method: 'POST', headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token, notification: { title: m.title, body: m.body }, data: { route: m.route },
      android: { priority: 'high', notification: { channel_id: ANDROID_CHANNEL } } } }),
  })
  if (r.ok) return { result: 'sent' }
  const e = (await r.json().catch(() => ({}))) as { error?: { status?: string; details?: { errorCode?: string }[] } }
  const code = e.error?.details?.find(d => d.errorCode)?.errorCode ?? e.error?.status ?? `HTTP_${r.status}`
  if (code === 'UNREGISTERED' || r.status === 404 || (code === 'INVALID_ARGUMENT' && r.status === 400)) return { result: 'dead', code }
  if (r.status === 401) resetTokenCache()
  if (r.status === 429 || r.status >= 500 || r.status === 401) return { result: 'retry', code }
  return { result: 'error', code }
}
