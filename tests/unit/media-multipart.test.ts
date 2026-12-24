import { describe, expect, it } from 'vitest'
import { handleMediaUrl, PART_BYTES } from '../../supabase/functions/_shared/handlers/mediaurl.ts'
import type { Deps } from '../../supabase/functions/_shared/http.ts'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const ENV = { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', SUPABASE_ANON_KEY: 'anon', CLOUDFLARE_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'AKID', R2_SECRET_ACCESS_KEY: 'secret', R2_BUCKET: 'vybe', APP_ORIGIN: 'https://vybe.example' }

function world(parts: { n: number; size: number }[] = []) {
  const posted: string[] = []
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), method = init.method ?? 'GET'
    if (url.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: ME }))
    const u = new URL(url)
    if (u.searchParams.has('cors')) return new Response('<CORSConfiguration><CORSRule><AllowedOrigin>https://vybe.example</AllowedOrigin></CORSRule></CORSConfiguration>')
    if (u.searchParams.has('uploads') && method === 'POST') return new Response('<R><UploadId>upload-abc123</UploadId></R>')
    if (u.searchParams.has('uploadId') && method === 'GET') return new Response(`<R>${parts.map(p => `<Part><PartNumber>${p.n}</PartNumber><ETag>"e${p.n}"</ETag><Size>${p.size}</Size></Part>`).join('')}</R>`)
    if (u.searchParams.has('uploadId') && method === 'POST') { posted.push(String(init.body)); return new Response('<CompleteMultipartUploadResult/>') }
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  const deps: Deps = { env: ENV, fetch: f, now: () => Date.parse('2026-12-04T10:00:00Z') }
  const call = async (body: Record<string, unknown>) => { const r = await handleMediaUrl(new Request('https://x/media-url', { method: 'POST', headers: { authorization: 'Bearer good' }, body: JSON.stringify(body) }), deps); return { status: r.status, body: await r.json() } }
  return { call, posted }
}
const bytes = PART_BYTES * 2 + 100, path = `${ME}/r2-11111111-2222-4333-8444-555555555555.zip`
const ids = { path, uploadId: 'upload-abc123', bytes, kind: 'file' }

describe('uploads in parts', () => {
  it('starts only for the same types and sizes as a single upload, under the caller’s folder', async () => {
    const r = await world().call({ action: 'multipart-start', type: 'application/zip', bytes, kind: 'file', name: 'a.zip' })
    expect(r.body).toMatchObject({ uploadId: 'upload-abc123', partSize: PART_BYTES })
    expect(r.body.path.startsWith(`${ME}/r2-`)).toBe(true)
    expect((await world().call({ action: 'multipart-start', type: 'image/png', bytes: 30 * 1024 * 1024 })).status).toBe(413)
    expect((await world().call({ action: 'multipart-start', type: 'image/svg+xml', bytes: 100 })).status).toBe(400)
  })
  it('hands out part links only for what is missing, never for someone else’s file', async () => {
    const w = world([{ n: 1, size: PART_BYTES }, { n: 2, size: 5 }])
    const r = await w.call({ action: 'multipart-parts', ...ids })
    expect(r.body.done).toEqual([1])
    expect(Object.keys(r.body.urls)).toEqual(['2', '3'])
    expect(r.body.urls['2']).toContain('partNumber=2')
    expect((await w.call({ action: 'multipart-parts', ...ids, path: path.replace(ME, OTHER) })).status).toBe(403)
  })
  it('joins the file only when every part is there', async () => {
    expect((await world([{ n: 1, size: PART_BYTES }]).call({ action: 'multipart-complete', ...ids })).status).toBe(409)
    const w = world([{ n: 1, size: PART_BYTES }, { n: 2, size: PART_BYTES }, { n: 3, size: 100 }])
    expect((await w.call({ action: 'multipart-complete', ...ids })).status).toBe(200)
    expect(w.posted[0]).toContain('<PartNumber>3</PartNumber><ETag>"e3"</ETag>')
  })
})
