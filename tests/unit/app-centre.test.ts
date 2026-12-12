import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { compareVersions, manifestProblem, nativeVerdict, overall, shellOf, webVerdict, type ReleaseManifest } from '../../src/lib/releaseManifest'
import { RELEASE_SOURCE, handleRelease } from '../../worker/index'
import { RELEASE_NOTES } from '../../src/lib/releaseNotes'

const M: ReleaseManifest = {
  schema: 1, platform: 'android', package: 'com.vybe.app', channel: 'production', version: '0.3.150', version_code: 150, shell: 3,
  min_supported_shell: 1, mandatory_reason: null, native_changes: 'App Centre installer.', commit: 'a'.repeat(40), published_at: '2026-12-12T05:00:00Z',
  signed: true, signer_sha256: 'b'.repeat(64), apk: { url: 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-0.3.150/vybe-0.3.150.apk', sha256: 'c'.repeat(64), size: 6_000_000 },
}

describe('version intelligence', () => {
  it('compares versions as numbers, not text', () => {
    expect(compareVersions('0.2.110', '0.2.103')).toBe(1)
    expect(compareVersions('0.2.103', '0.2.110')).toBe(-1)
    expect(compareVersions('0.10.0', '0.9.99')).toBe(1)
    expect(compareVersions('0.2.103', '0.2.103')).toBe(0)
    expect(shellOf('0.2.103')).toBe(2)
    expect(shellOf('garbage')).toBe(0)
  })
  it('a newer build with the same native layer is not an app update (no needless APK downloads)', () => {
    expect(nativeVerdict('0.3.140', M)).toEqual({ kind: 'current' })
    expect(nativeVerdict('0.3.160', M)).toEqual({ kind: 'current' })
  })
  it('an older native layer is recommended, below the minimum it is required with a reason', () => {
    expect(nativeVerdict('0.2.103', M)).toEqual({ kind: 'recommended', reason: 'App Centre installer.' })
    const strict = { ...M, min_supported_shell: 3, mandatory_reason: 'A security fix in the app itself.' }
    expect(nativeVerdict('0.2.103', strict)).toEqual({ kind: 'required', reason: 'A security fix in the app itself.' })
  })
  it('a failed check is never reported as up to date', () => {
    expect(overall(nativeVerdict('0.3.150', null, 'offline'), webVerdict('b1', 'b1'))).toBe('offline')
    expect(overall(nativeVerdict('0.3.150', null, 'unavailable'), webVerdict('b1', 'b1'))).toBe('unavailable')
    expect(overall(null, webVerdict('b1', null, 'unavailable'))).toBe('unavailable')
    expect(overall(nativeVerdict('0.3.150', M), webVerdict('b1', 'b1'))).toBe('up-to-date')
    expect(overall(null, webVerdict('b1', 'b1'))).toBe('up-to-date')
  })
  it('a newer deployed build means a restart, not a download; required app updates come first', () => {
    expect(overall(nativeVerdict('0.3.150', M), webVerdict('b1', 'b2'))).toBe('restart')
    expect(overall(nativeVerdict('0.2.103', M), webVerdict('b1', 'b1'))).toBe('native-recommended')
    expect(overall(nativeVerdict('0.2.103', { ...M, min_supported_shell: 3, mandatory_reason: 'x' }), webVerdict('b1', 'b2'))).toBe('native-required')
  })
})

describe('release manifest validation', () => {
  it('accepts a well-formed manifest and rejects one pointing anywhere else', () => {
    expect(manifestProblem(M)).toBeNull()
    expect(manifestProblem({ ...M, apk: { ...M.apk, url: 'https://evil.example/vybe.apk' } })).toBe('apk not from VYBE releases')
    expect(manifestProblem({ ...M, apk: { ...M.apk, url: 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-0.3.149/vybe.apk' } })).toBe('apk not from VYBE releases')
    expect(manifestProblem({ ...M, package: 'com.fake' })).toBe('wrong app or channel')
    expect(manifestProblem({ ...M, version_code: 151 })).toBe('bad version code')
    expect(manifestProblem({ ...M, apk: { ...M.apk, sha256: 'xyz' } })).toBe('bad apk file')
    expect(manifestProblem({ ...M, min_supported_shell: 2 })).toBe('a required update needs a reason')
    expect(manifestProblem(null)).toBe('not an object')
  })
})

class MemCache { m = new Map<string, Response>(); async match(k: string) { return this.m.get(k)?.clone() } async put(k: string, r: Response) { this.m.set(k, r.clone()) } }
const req = (h: Record<string, string> = {}) => new Request('https://vybe.test/api/app/release', { headers: h })

describe('/api/app/release (worker)', () => {
  it('reads the manifest from VYBE releases, validates it and keeps it at the edge', async () => {
    const cache = new MemCache() as unknown as Cache
    const get = vi.fn(async () => new Response(JSON.stringify(M)))
    const r = await handleRelease(req(), cache, get as unknown as typeof fetch, 1_000_000)
    expect(r.status).toBe(200)
    const j = await r.json()
    expect(j.manifest.version).toBe('0.3.150'); expect(j.stale).toBe(false)
    expect(get).toHaveBeenCalledWith(RELEASE_SOURCE, expect.anything())
    await handleRelease(req(), cache, get as unknown as typeof fetch, 1_000_000 + 60_000)
    expect(get).toHaveBeenCalledTimes(1)                                  // served from the edge within 5 minutes
  })
  it('answers 304 when the app already has it', async () => {
    const cache = new MemCache() as unknown as Cache
    const get = async () => new Response(JSON.stringify(M))
    const first = await handleRelease(req(), cache, get as unknown as typeof fetch, 1)
    const again = await handleRelease(req({ 'if-none-match': first.headers.get('etag')! }), cache, get as unknown as typeof fetch, 2)
    expect(again.status).toBe(304)
  })
  it('never invents an answer: 503 with nothing kept, the last good copy marked stale otherwise', async () => {
    const cache = new MemCache() as unknown as Cache
    const down = async () => { throw new Error('network') }
    expect((await handleRelease(req(), cache, down as unknown as typeof fetch, 1)).status).toBe(503)
    await handleRelease(req(), cache, (async () => new Response(JSON.stringify(M))) as unknown as typeof fetch, 10)
    const stale = await handleRelease(req(), cache, down as unknown as typeof fetch, 10 + 10 * 60_000)
    expect(stale.status).toBe(200); expect((await stale.json()).stale).toBe(true)
  })
  it('rejects a manifest that fails validation instead of serving it', async () => {
    const bad = async () => new Response(JSON.stringify({ ...M, apk: { ...M.apk, url: 'https://evil.example/x.apk' } }))
    expect((await handleRelease(req(), new MemCache() as unknown as Cache, bad as unknown as typeof fetch, 1)).status).toBe(503)
  })
})

describe('release discipline', () => {
  it('native files and native-shell.json agree (a native change without a shell bump fails here and in CI)', () => {
    expect(() => execFileSync('node', ['scripts/native-shell.mjs'], { stdio: 'pipe' })).not.toThrow()
  })
  it('release notes are dated, newest first, and say how they reached phones', () => {
    const dates = RELEASE_NOTES.map(n => n.date)
    expect([...dates].sort().reverse()).toEqual(dates)
    for (const n of RELEASE_NOTES) { expect(n.date).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(['live', 'app', 'server']).toContain(n.delivery) }
  })
})
