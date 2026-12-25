import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 116 (matching counts, profile likes, moments, common ground), through the packaged update production runs.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-125/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { ann: '', bob: '', cat: '', org: '' }
type Row = Record<string, any>
async function as(uid: string, sql: string) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`)
  try { return (await db.query<Row>(sql)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql)).rows }

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of ['ann', 'bob', 'cat'] as const)
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"${n}"}') returning id`))[0].id
  id.org = (await as(id.cat, `insert into public.organizations (name, slug, kind, created_by) values ('Studio', 'studio', 'business', '${id.cat}') returning id`))[0].id
}, 120000)

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(6)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('counts match lists', () => {
  it('following includes followed pages in both', async () => {
    await as(id.ann, `insert into public.follows (follower, target_type, target_id) values ('${id.ann}', 'profile', '${id.bob}'), ('${id.ann}', 'organization', '${id.org}')`)
    const s = (await as(id.bob, `select public.profile_stats('${id.ann}') s`))[0].s
    const list = (await as(id.bob, `select public.profile_connections('${id.ann}', 'following') l`))[0].l
    expect([s.following, list.length]).toEqual([2, 2])
    expect(list.map((x: Row) => x.kind).sort()).toEqual(['page', 'person'])
  })
})

describe('likes and moments', () => {
  it('a profile is liked once, never by its owner, and counted', async () => {
    await as(id.ann, `insert into public.profile_likes (user_id, profile_id) values ('${id.ann}', '${id.bob}')`)
    await expect(as(id.bob, `insert into public.profile_likes (user_id, profile_id) values ('${id.bob}', '${id.bob}')`)).rejects.toThrow()
    await expect(as(id.cat, `insert into public.profile_likes (user_id, profile_id) values ('${id.ann}', '${id.bob}')`)).rejects.toThrow()
    expect((await as(id.ann, `select public.profile_stats('${id.bob}') s`))[0].s).toMatchObject({ likes: 1, i_like: true })
  })
  it('only the author tags their own picture post as a moment', async () => {
    const path = `${id.ann}/r2-11111111-1111-4111-8111-111111111111.jpg`
    await root(`insert into public.media_objects (path, owner, bytes, content_type, source, bucket) values ('${path}', '${id.ann}', 10, 'image/jpeg', 'upload', 'media')`)
    const p = (await as(id.ann, `insert into public.posts (author, body, visibility, media_path, media_type) values ('${id.ann}', 'x', 'public', '${path}', 'image') returning id`))[0].id
    const words = (await as(id.ann, `insert into public.posts (author, body, visibility) values ('${id.ann}', 'words', 'public') returning id`))[0].id
    await expect(as(id.bob, `select public.lifestyle_set('${p}', 'morning')`)).rejects.toThrow(/not found/)
    await expect(as(id.ann, `select public.lifestyle_set('${words}', 'morning')`)).rejects.toThrow(/picture or a video/)
    await as(id.ann, `select public.lifestyle_set('${p}', 'morning')`)
    expect((await root(`select lifestyle from public.posts where id = '${p}'`))[0].lifestyle).toBe('morning')
  })
})
