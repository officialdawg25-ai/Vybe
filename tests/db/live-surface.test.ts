import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 112 (casual lives and STAGE shows), through the packaged update that production runs.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-120/run-me.sql', import.meta.url), 'utf8')

let db: PGlite, me = ''
const asMe = async (sql: string) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${me}', false);`)
  try { return (await db.query<Record<string, unknown>>(sql)).rows } finally { await db.exec('reset role') }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  me = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('host@example.com', '{"username":"host"}') returning id`)).rows[0].id
}, 120000)

describe('where a stream shows', () => {
  it('the packaged update runs again safely and every check is true', async () => {
    const out = await db.exec(update)
    const rows = out.at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(3)
    expect(rows.every(r => r.ok)).toBe(true)
  })
  it('a member chooses it when going live; Home is the default; nothing else is accepted', async () => {
    await asMe(`insert into public.live_streams (host, title) values ('${me}', 'casual')`)
    await asMe(`insert into public.live_streams (host, title, surface) values ('${me}', 'show', 'stage')`)
    expect((await asMe(`select title, surface from public.live_streams order by title`))).toEqual([{ title: 'casual', surface: 'home' }, { title: 'show', surface: 'stage' }])
    await expect(asMe(`insert into public.live_streams (host, title, surface) values ('${me}', 'x', 'elsewhere')`)).rejects.toThrow()
  })
})
