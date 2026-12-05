// AWS Signature Version 4 query-string presigning (S3 API), used for Cloudflare R2.
// Pure TypeScript over WebCrypto so Deno (edge functions) and Node (tests) run the same code.
// Reference: https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
const enc = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)))
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, enc.encode(data))
}
/** RFC 3986 encoding as S3 expects: everything but A–Z a–z 0–9 - _ . ~ is percent-encoded. */
export const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

export interface PresignInput {
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE' | 'POST'
  host: string                 // e.g. <account>.r2.cloudflarestorage.com
  path: string                 // e.g. /bucket/key (unencoded)
  accessKeyId: string
  secretAccessKey: string
  region?: string              // R2: "auto"
  service?: string             // "s3"
  expires: number              // seconds, 1..604800
  now: Date
  headers?: Record<string, string>   // extra headers the caller MUST send with exactly these values (signed)
  query?: Record<string, string>     // extra query parameters, e.g. { cors: '' } for the bucket CORS sub-resource
}

export async function presign(i: PresignInput): Promise<string> {
  const region = i.region ?? 'auto', svc = i.service ?? 's3'
  const amzDate = i.now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')   // 20130524T000000Z
  const day = amzDate.slice(0, 8)
  const scope = `${day}/${region}/${svc}/aws4_request`
  const hdrs: Record<string, string> = { host: i.host }
  for (const [k, v] of Object.entries(i.headers ?? {})) hdrs[k.toLowerCase()] = v.trim()
  const names = Object.keys(hdrs).sort()
  const signedHeaders = names.join(';')
  const q: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${i.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.max(1, Math.min(604800, Math.floor(i.expires)))),
    'X-Amz-SignedHeaders': signedHeaders,
    ...(i.query ?? {}),
  }
  const query = Object.keys(q).sort().map(k => `${rfc3986(k)}=${rfc3986(q[k])}`).join('&')
  const uri = i.path.split('/').map(rfc3986).join('/')
  const canonical = [i.method, uri, query, names.map(n => `${n}:${hdrs[n]}\n`).join(''), signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256(canonical)].join('\n')
  let key = await hmac(enc.encode(`AWS4${i.secretAccessKey}`), day)
  for (const part of [region, svc, 'aws4_request']) key = await hmac(key, part)
  const signature = hex(await hmac(key, toSign))
  return `https://${i.host}${uri}?${query}&X-Amz-Signature=${signature}`
}
