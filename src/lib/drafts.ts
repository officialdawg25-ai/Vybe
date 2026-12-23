import { useEffect, useSyncExternalStore } from 'react'
import { supabase } from './supabase'

/**
 * Unsent messages. A draft is written to this device on every keystroke, so closing the app, losing the connection or
 * signing out never loses it; it goes away only when the message is sent or the author clears the box.
 * Chats that are not end-to-end encrypted also keep a private server copy (migration 111) so it follows the member to
 * another device. Encrypted chats never send their draft anywhere.
 */
export interface Draft { body: string; at: number }
type Drafts = Record<string, Draft>

const KEY = (uid: string) => `vybe:drafts:${uid}`
const subs = new Set<() => void>()
const cache = new Map<string, Drafts>()

function all(uid: string): Drafts {
  let d = cache.get(uid)
  if (!d) {
    try { d = JSON.parse(localStorage.getItem(KEY(uid)) ?? '{}') as Drafts } catch { d = {} }
    cache.set(uid, d)
  }
  return d
}
function put(uid: string, next: Drafts) {
  cache.set(uid, next)
  try { localStorage.setItem(KEY(uid), JSON.stringify(next)) } catch { /* storage full or blocked: kept for this visit */ }
  subs.forEach(f => f())
}

export const readDraft = (uid: string, conv: string) => all(uid)[conv]?.body ?? ''

const timers = new Map<string, number>()
let serverMissing = false
const noTable = (e: { code?: string; message: string }) => /message_drafts|PGRST205|42P01/.test(`${e.code} ${e.message}`)

async function push(uid: string, conv: string, body: string) {
  if (serverMissing) return
  const q = body.trim()
    ? supabase.from('message_drafts').upsert({ user_id: uid, conversation_id: conv, body: body.slice(0, 4000), updated_at: new Date().toISOString() }, { onConflict: 'user_id,conversation_id' })
    : supabase.from('message_drafts').delete().eq('user_id', uid).eq('conversation_id', conv)
  const { error } = await q
  if (error && noTable(error)) serverMissing = true
}

/** `server` is false for encrypted chats (and while we don't yet know): any server copy is removed instead. */
export function writeDraft(uid: string, conv: string, body: string, server: boolean) {
  const next = { ...all(uid) }
  if (body.trim()) next[conv] = { body, at: Date.now() }
  else delete next[conv]
  put(uid, next)
  window.clearTimeout(timers.get(conv))
  if (!server) return
  if (!body.trim()) void push(uid, conv, '')
  else timers.set(conv, window.setTimeout(() => void push(uid, conv, body), 1200))
}

/** Removes a server copy, e.g. once a chat turns out to be encrypted. The device keeps its own. */
export const forgetServerDraft = (uid: string, conv: string) => { window.clearTimeout(timers.get(conv)); void push(uid, conv, '') }

/** Brings in drafts written on another device; whichever copy is newer wins. */
export async function pullDrafts(uid: string) {
  if (serverMissing) return
  const { data, error } = await supabase.from('message_drafts').select('conversation_id,body,updated_at').eq('user_id', uid).limit(200)
  if (error) { if (noTable(error)) serverMissing = true; return }
  const next = { ...all(uid) }
  let changed = false
  for (const r of (data ?? []) as { conversation_id: string; body: string; updated_at: string }[]) {
    const at = Date.parse(r.updated_at)
    if (!next[r.conversation_id] || next[r.conversation_id].at < at) { next[r.conversation_id] = { body: r.body, at }; changed = true }
  }
  if (changed) put(uid, next)
}

const EMPTY: Drafts = {}
export function useDrafts(uid: string | null): Drafts {
  const d = useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => (uid ? all(uid) : EMPTY))
  useEffect(() => { if (uid) void pullDrafts(uid) }, [uid])
  return d
}
