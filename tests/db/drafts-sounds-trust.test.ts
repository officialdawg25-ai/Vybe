import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Migration 111: upload path rules, saved drafts, admin sounds, highlights, recommendations and trust counts.
const dir = new URL('../../supabase/migrations/', import.meta.url)
const STUBS = readFileSync(new URL('./rls.test.ts', import.meta.url), 'utf8').match(/const STUBS = `([\s\S]*?)`/)![1]

let db: PGlite
const ids = { a: '', b: '', c: '' }
let conv = ''

async function as<T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`)
  try { return (await db.query<T>(sql, params)).rows } finally { await db.exec('reset role') }
}
const fails = (uid: string, sql: string, params: unknown[] = []) => expect(as(uid, sql, params)).rejects.toThrow()

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
  for (const f of files) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  await db.exec(readFileSync(new URL(files.find(f => f.includes('000111'))!, dir), 'utf8'))   // re-runnable
  const mk = async (name: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${name}@example.com`, JSON.stringify({ username: name, display_name: name })])).rows[0].id
  ids.a = await mk('amy'); ids.b = await mk('ben'); ids.c = await mk('cat')
  await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [ids.a, ids.b])
  conv = (await db.query<{ id: string }>(`insert into public.conversations (created_by) values ($1) returning id`, [ids.a])).rows[0].id
  await db.query(`insert into public.conversation_members (conversation_id, user_id) values ($1, $2), ($1, $3)`, [conv, ids.a, ids.b])
  await db.query(`insert into public.creator_profiles (user_id) values ($1)`, [ids.a])
}, 120000)

describe('upload path rules', () => {
  it('accept R2 and Stream names', async () => {
    const art = `${ids.a}/r2-${ids.b}.jpg`, video = `${ids.a}/stream-${'a'.repeat(32)}`
    await db.query(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [art])
    for (const [table, col] of [['music_releases', 'artwork_path'], ['creator_brand_kits', 'logo_path'], ['portfolio_items', 'media_path']]) {
      const def = (await db.query<{ d: string }>(`select pg_get_constraintdef(oid) d from pg_constraint where conname = $1`, [`${table}_${col}_check`])).rows[0].d
      expect(def).toContain('r2-')
    }
    const ok = (await db.query<{ ok: boolean }>(`select ($1 ~ '(\\.(mp4|webm|mov)|/stream-[0-9a-f]{32})$') ok`, [video])).rows[0].ok
    expect(ok).toBe(true)
  })
})

describe('drafts', () => {
  it('are kept per member and private', async () => {
    await as(ids.a, `insert into public.message_drafts (conversation_id, body) values ($1, 'half a thought')`, [conv])
    expect(await as(ids.a, `select body from public.message_drafts`)).toHaveLength(1)
    expect(await as(ids.b, `select body from public.message_drafts`)).toHaveLength(0)
    await fails(ids.c, `insert into public.message_drafts (conversation_id, body) values ($1, 'not mine')`, [conv])
  })
})

describe('sounds', () => {
  it('only an administrator can change them', async () => {
    await fails(ids.a, `insert into public.app_sounds (name, enabled) values ('like', false)`)
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [ids.c])
    await as(ids.c, `insert into public.app_sounds (name, preset, volume) values ('like', 'success', 60)`)
    expect(await as(ids.a, `select preset from public.app_sounds`)).toEqual([{ preset: 'success' }])
    await fails(ids.c, `insert into public.app_sounds (name, data) values ('send', 'https://example.com/a.mp3')`)
  })
})

describe('recommendations', () => {
  it('are written by friends, shown only once the creator publishes them', async () => {
    await fails(ids.c, `select public.recommendation_write($1, 'Stranger', 'This person was absolutely wonderful to work with.')`, [ids.a])
    await fails(ids.a, `insert into public.creator_recommendations (subject, author, body, status) values ($1, $2, 'self made', 'published')`, [ids.a, ids.b])
    await as(ids.a, `select public.recommendation_request($1)`, [ids.b])
    await as(ids.b, `select public.recommendation_write($1, 'Bandmate', 'Reliable, prepared and a joy to share a stage with.')`, [ids.a])
    expect(await as(ids.c, `select * from public.creator_recommendations`)).toHaveLength(0)
    const [r] = await as<{ id: string }>(ids.a, `select id from public.creator_recommendations`)
    await fails(ids.b, `select public.recommendation_decide($1, true)`, [r.id])
    await as(ids.a, `select public.recommendation_decide($1, true)`, [r.id])
    expect(await as(ids.c, `select relationship from public.creator_recommendations`)).toEqual([{ relationship: 'Bandmate' }])
    const [t] = await as<{ t: { recommendations: number; completed_bookings: number } }>(ids.c, `select public.creator_trust($1) t`, [ids.a])
    expect(t.t).toMatchObject({ recommendations: 1, completed_bookings: 0 })
  })
})
