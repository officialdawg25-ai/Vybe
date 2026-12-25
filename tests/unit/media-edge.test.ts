import { describe, expect, it } from 'vitest'
import worker, { handleMedia, sign, type Env } from '../../worker/index.ts'

const KEY = 'edge-test-key-'.repeat(3)
const NOW = Date.parse('2026-12-04T10:20:00Z')
const OBJ = 'media/aaaaaaaa-0000-4000-8000-000000000001/r2-x.jpg'
const BYTES = new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 256))

function env(files: Record<string, { bytes: Uint8Array; type: string }> = { [OBJ]: { bytes: BYTES, type: 'image/jpeg' } }, key: string | null = KEY) {
  const reads: string[] = []
  const MEDIA = {
    async head(k: string) {
      const f = files[k]; if (!f) return null
      return { size: f.bytes.length, httpEtag: '"e1"', httpMetadata: { contentType: f.type } }
    },
    async get(k: string, o?: { range?: { offset: number; length?: number } }) {
      const f = files[k]; if (!f) return null
      // As real R2 does (workerd): a zero-length range throws "The requested range is not satisfiable (10039)".
      if (o?.range && o.range.length === 0) throw new Error('get: The requested range is not satisfiable (10039)')
      reads.push(k)
      const off = o?.range?.offset ?? 0, len = o?.range?.length ?? f.bytes.length - off
      return { size: f.bytes.length, httpEtag: '"e1"', httpMetadata: { contentType: f.type }, body: new Response(f.bytes.slice(off, off + len)).body! }
    },
  }
  return { e: { MEDIA, MEDIA_CDN_KEY: key ?? undefined, ASSETS: { fetch: async () => new Response('app') } } as unknown as Env, reads }
}
class MemCache { m = new Map<string, Response>(); async match(r: Request) { return this.m.get(r.url)?.clone() } async put(r: Request, res: Response) { this.m.set(r.url, new Response(await res.arrayBuffer(), res)) } }
const link = async (key = OBJ, e = NOW / 1000 + 3600, k = KEY) => `https://vybe.example/m/${key}?e=${e}&s=${await sign(k, key, e)}`
const get = async (url: string, o: { env?: Env; cache?: MemCache | null; headers?: Record<string, string> } = {}) =>
  handleMedia(new Request(url, { headers: o.headers }), o.env ?? env().e, (o.cache ?? null) as unknown as Cache, NOW)

describe('media edge (worker/index.ts)', () => {
  it('serves a file only with a valid, unexpired signature for that exact file', async () => {
    const ok = await get(await link())
    expect(ok.status).toBe(200)
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(BYTES)
    expect(ok.headers.get('content-type')).toBe('image/jpeg')
    expect(ok.headers.get('cache-control')).toMatch(/^private, max-age=\d+$/)
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
    expect(ok.headers.get('content-security-policy')).toContain('sandbox')
    expect((await get(await link(OBJ, NOW / 1000 - 1))).status).toBe(403)                       // expired
    expect((await get(await link(OBJ, NOW / 1000 + 7 * 3600))).status).toBe(403)                // too far ahead
    expect((await get(await link(OBJ, NOW / 1000 + 3600, 'another key'))).status).toBe(403)    // wrong key
    const other = 'media/aaaaaaaa-0000-4000-8000-000000000001/r2-y.jpg'
    expect((await get((await link()).replace(OBJ, other))).status).toBe(403)                     // signature is for another file
    expect((await get(`https://vybe.example/m/${OBJ}`)).status).toBe(403)
  })
  it('nothing is served before the key is installed', async () => {
    expect((await get(await link(), { env: env(undefined, null).e })).status).toBe(404)
  })
  it('only media/ keys, and only the types VYBE accepts at upload: never anything that could run as a page', async () => {
    const html = 'media/aaaaaaaa-0000-4000-8000-000000000001/r2-z.jpg'
    const { e } = env({ [html]: { bytes: new TextEncoder().encode('<script>'), type: 'text/html' } })
    expect((await get(await link(html), { env: e })).status).toBe(404)
    expect((await get(await link('attachments/aaaaaaaa-0000-4000-8000-000000000001/f.pdf'))).status).toBe(404)
    expect([403, 404]).toContain((await get(await link('media/../evidence/x'))).status)          // the URL is normalised first: refused either way
  })
  it('byte ranges for video seeking', async () => {
    const r = await get(await link(), { headers: { range: 'bytes=100-199' } })
    expect(r.status).toBe(206)
    expect(r.headers.get('content-range')).toBe('bytes 100-199/1000')
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(BYTES.slice(100, 200))
    expect((await get(await link(), { headers: { range: 'bytes=5000-' } })).status).toBe(416)
  })
  it('keeps the file in the edge cache, reachable only through the signature check', async () => {
    const cache = new MemCache(), { e, reads } = env()
    const first = await get(await link(), { env: e, cache })
    expect(first.headers.get('x-vybe-cache')).toBe('miss'); await first.arrayBuffer()
    const n = reads.length
    const second = await get(await link(), { env: e, cache })
    expect(second.headers.get('x-vybe-cache')).toBe('hit')
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(BYTES)
    expect(reads.length).toBe(n)                                                                   // not read from R2 again
    expect(second.headers.get('cache-control')).toMatch(/^private/)                                // the browser never sees "public"
    expect((await get(`https://vybe.example/m/${OBJ}?e=${NOW / 1000 + 60}&s=forged`, { env: e, cache })).status).toBe(403)
  })
  it('the probe answers 204 for the right key; everything else is the app', async () => {
    expect((await get(await link('_probe'))).status).toBe(204)
    expect((await get(await link('_probe', NOW / 1000 + 60, 'wrong'))).status).toBe(403)
    // The probe reads the bucket too: a binding that throws must not pass as healthy (it answered 204 while every real read failed).
    const broken = env().e; (broken.MEDIA as unknown as { head: () => Promise<never> }).head = async () => { throw new Error('binding down') }
    const res = await worker.fetch(new Request(await link('_probe', Math.floor(Date.now() / 1000) + 60)), broken)
    expect(res.status).toBe(502)
    expect(await (await worker.fetch(new Request('https://vybe.example/app/reels'), env().e)).text()).toBe('app')
  })
})

describe('app pages without the landing page (worker/index.ts appShell)', async () => {
  const { appShell } = await import('../../worker/index.ts')
  const { readFileSync, existsSync } = await import('node:fs')
  const sample = `<html><head><title>VYBE</title>
      <link rel="preload" href="/assets/bricolage-grotesque-latin-wght-normal-X.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="stylesheet" href="/assets/Landing-abc.css" />
  </head><body>
    <div id="prerender"><div class="lx"><div>nested</div><p>landing</p></div></div>
    <div id="root"></div><script type="module" src="/assets/index-1.js"></script></body></html>`
  it('drops the landing stylesheet, its font preload and the prerendered markup; keeps the rest', () => {
    const out = appShell(sample)
    expect(out).not.toContain('Landing-'); expect(out).not.toContain('prerender'); expect(out).not.toContain('bricolage')
    expect(out).toContain('<div id="root"></div><script type="module" src="/assets/index-1.js"></script>')
    expect(out).toContain('<title>VYBE</title>')
  })
  it('anything unexpected is served unchanged', () => {
    expect(appShell('<html>broken</html>')).toBe('<html>broken</html>')
  })
  it.runIf(existsSync('dist/index.html'))('works on the real built page', () => {
    const html = readFileSync('dist/index.html', 'utf8'), out = appShell(html)
    expect(out).not.toContain('Landing-'); expect(out).not.toContain('id="prerender"')
    expect(out).toContain('<div id="root"></div>')
    expect(html.length - out.length).toBeGreaterThan(5000)
  })
})

describe('a built file that a release removed', () => {
  const env = (type: string) => ({ ASSETS: { fetch: async () => new Response('<html>', { headers: { 'content-type': type } }) } }) as unknown as Env
  it('is not found, never the home page under its name', async () => {
    const res = await worker.fetch(new Request('https://vybe.test/assets/Reels-old.js'), env('text/html; charset=utf-8'))
    expect([res.status, res.headers.get('cache-control')]).toEqual([404, 'no-store'])
  })
  it('is served as it is when it exists', async () => {
    expect((await worker.fetch(new Request('https://vybe.test/assets/Reels-new.js'), env('text/javascript'))).status).toBe(200)
  })
})
