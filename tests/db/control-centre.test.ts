import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 115 (feature switches, human review before suspension, post archive), through the packaged update production runs.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]
const update = readFileSync(new URL('../../supabase/manual/update-123/run-me.sql', import.meta.url), 'utf8')

let db: PGlite
const id = { admin: '', ann: '', bob: '' }
type Row = Record<string, any>
async function as(uid: string | null, sql: string) {
  await db.exec(`set role ${uid ? 'authenticated' : 'service_role'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try { return (await db.query<Row>(sql)).rows } finally { await db.exec('reset role') }
}
const root = async (sql: string) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<Row>(sql)).rows }
const post = async (who: string, body: string) => (await as(who, `insert into public.posts (author, body, visibility) values ('${who}', '${body}', 'public') returning id`))[0].id as string
const flip = (key: string, on: boolean) => as(id.admin, `select public.admin_set_feature('${key}', ${on})`)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await db.exec('create role service_role nologin bypassrls; grant usage on schema public, auth, storage to service_role;')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const n of ['admin', 'ann', 'bob'] as const)
    id[n] = (await root(`insert into auth.users (email, raw_user_meta_data) values ('${n}@example.com', '{"username":"${n}"}') returning id`))[0].id
  await root(`insert into public.staff (user_id, role) values ('${id.admin}', 'admin')`)
}, 120000)

describe('the packaged update', () => {
  it('runs again safely and every check is true', async () => {
    const rows = (await db.exec(update)).at(-1)!.rows as { item: string; ok: boolean }[]
    expect(rows).toHaveLength(5)
    expect(rows.filter(r => !r.ok)).toEqual([])
  })
})

describe('feature switches', () => {
  it('only an administrator can flip one', async () => {
    await expect(as(id.ann, `select public.admin_set_feature('posting', false)`)).rejects.toThrow(/forbidden/)
  })
  it('off stops people, not the server, and on restores it', async () => {
    await flip('posting', false)
    await expect(post(id.ann, 'no')).rejects.toThrow(/switched off/)
    await root(`insert into public.posts (author, body, visibility) values ('${id.ann}', 'system', 'public')`)
    await flip('posting', true)
    expect(await post(id.ann, 'yes')).toBeTruthy()
  })
  it('reels can be off while ordinary posts work', async () => {
    await flip('reels', false)
    expect(await post(id.ann, 'still fine')).toBeTruthy()
    await expect(root(`select set_config('request.jwt.claim.sub', '${id.ann}', false)`).then(() => db.query(`insert into public.posts (author, body, visibility, is_reel) values ('${id.ann}', 'r', 'public', true)`))).rejects.toThrow(/switched off/)
    await flip('reels', true)
  })
})

describe('archive', () => {
  it('hides a published post from everyone, its author included, until restored', async () => {
    const p = await post(id.ann, 'archive me')
    const seen = async (who: string) => (await as(who, `select id from public.posts where id = '${p}'`)).length
    await expect(as(id.bob, `select public.post_archive('${p}', true)`)).rejects.toThrow(/not found/)
    await as(id.ann, `select public.post_archive('${p}', true)`)
    expect([await seen(id.ann), await seen(id.bob), await seen(id.admin)]).toEqual([0, 0, 0])
    expect((await as(id.ann, `select public.my_archived_posts() a`))[0].a.map((x: Row) => x.id)).toEqual([p])
    expect((await as(id.bob, `select public.my_archived_posts() a`))[0].a).toEqual([])
    await as(id.ann, `select public.post_archive('${p}', false)`)
    expect([await seen(id.ann), await seen(id.bob)]).toEqual([1, 1])
  })
})
