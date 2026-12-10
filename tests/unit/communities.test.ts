import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }))
const C = await import('../../src/lib/communities')
const sql = readFileSync(new URL('../../supabase/migrations/20261219000061_communities_spaces.sql', import.meta.url), 'utf8')

describe('communities: the app follows the database rules', () => {
  it('role ranks match community_rank()', () => {
    const body = sql.slice(sql.indexOf('function public.community_rank'), sql.indexOf('end $$', sql.indexOf('function public.community_rank')))
    const db = Object.fromEntries([...body.matchAll(/when '(\w+)' then (\d+)/g)].map(m => [m[1], Number(m[2])]))
    expect(db).toEqual(C.RANK)
    expect(C.ROLES.map(r => r.id).sort()).toEqual(Object.keys(db).sort())
  })

  it('role, kind and space-role lists match the table checks', () => {
    const list = (re: RegExp) => { const m = sql.match(re); expect(m).toBeTruthy(); return [...m![1].matchAll(/'(\w+)'/g)].map(x => x[1]).sort() }
    expect(list(/role in \(('owner'[^)]*)\)/)).toEqual(C.ROLES.map(r => r.id).sort())
    expect(list(/kind in \(('live'[^)]*)\)/)).toEqual(C.SPACE_KINDS.map(k => k.id).sort())
    expect(list(/role in \(('admin', 'moderator', 'host'[^)]*)\)/)).toEqual(C.SPACE_ROLES.map(r => r.id).sort())
  })

  it('people can only give roles below their own, and never owner', () => {
    expect(C.assignable(null)).toEqual([])
    expect(C.assignable('member')).toEqual(['guest'])
    expect(C.assignable('moderator')).toEqual(['host', 'contributor', 'member', 'guest'])
    expect(C.assignable('admin')).not.toContain('admin')
    expect(C.assignable('owner')).toContain('admin')
    for (const r of C.ROLES.map(x => x.id)) expect(C.assignable(r)).not.toContain('owner')
  })

  it('labels never fall back to blank text', () => {
    expect(C.roleLabel('host')).toBe('Host')
    expect(C.roleLabel(undefined)).toBe('Member')
    expect(C.personName(null)).toBe('Someone')
    expect(C.personName({ id: '1', username: 'neo', display_name: '', avatar_path: null })).toBe('neo')
  })

  it('a missing database update is explained, not shown as a raw error', () => {
    expect(C.needsUpdate({ message: 'Could not find the function public.community_home(p_community) in the schema cache', code: 'PGRST202' })).toMatch(/update 65/)
    expect(C.needsUpdate(new Error('Only admins can do that.'))).toBe('Only admins can do that.')
  })

  it('the audit trail reads as a sentence about the right person', () => {
    const subject = { id: 'u', username: 'thandi', display_name: 'Thandi', avatar_path: null }
    expect(C.auditText({ action: 'community.role_changed', detail: { from: 'member', to: 'moderator' }, subject } as never)).toBe('changed Thandi from Member to Moderator')
    expect(C.auditText({ action: 'community.invited', detail: { role: 'host' }, subject: null } as never)).toBe('invited someone as Host')
  })
})
