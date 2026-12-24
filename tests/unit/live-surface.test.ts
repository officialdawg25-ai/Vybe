import { describe, expect, it } from 'vitest'
import { onSurface } from '../../src/lib/liveSurface'

/** A stand-in for a query: records its filters and answers as told. */
function query(log: string[], error: { code: string } | null = null) {
  const q = {
    eq: (c: string, v: string) => { log.push(`${c}=${v}`); return q },
    neq: (c: string, v: string) => { log.push(`${c}!=${v}`); return q },
    or: (f: string) => { log.push(f); return q },
    then: <T,>(done: (r: { data: unknown; error: { code: string } | null }) => T) => Promise.resolve({ data: [], error: log.length ? error : null }).then(done),
  }
  return q
}

describe('where a live shows', () => {
  it('keeps paid shows out of Home and puts them in STAGE', async () => {
    const home: string[] = [], stage: string[] = []
    await onSurface('home', () => query(home) as never)
    await onSurface('stage', () => query(stage) as never)
    expect(home).toEqual(['surface=home', 'access!=paid'])
    expect(stage).toEqual(['surface.eq.stage,access.eq.paid'])
  })
  it('shows everything on a database that has no such column yet', async () => {
    let asked = 0
    const r: { error: unknown } = await onSurface('home', () => { asked++; return query([], { code: '42703' }) as never })
    expect(asked).toBe(2)
    expect(r.error).toBeNull()
  })
})
