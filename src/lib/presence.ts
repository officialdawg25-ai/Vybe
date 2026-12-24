import { useEffect, useSyncExternalStore } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'

/**
 * Who is online, for friends only (migration 32). While the app is open and visible, a member announces themselves on
 * their own private Realtime channel `online:<id>`; the server lets only their accepted friends listen there. Friends'
 * dots come from listening to those friends' channels (a bounded number, the ones on screen).
 */
const PREF = 'vybe:show-active'
/** Per device: "Show when I'm active". On by default. */
export const showActive = () => { try { return localStorage.getItem(PREF) !== '0' } catch { return true } }
export const setShowActive = (on: boolean) => { try { localStorage.setItem(PREF, on ? '1' : '0') } catch { /* storage unavailable */ } window.dispatchEvent(new Event(PREF)) }

/** Announce this member while the tab is visible (and they allow it). Mounted once, in the app shell. */
export function useAnnouncePresence(uid: string | null) {
  self = uid   // set while rendering, so it is known before any screen below starts watching
  useEffect(() => {
    if (!uid) return
    let ch: RealtimeChannel | null = null
    const on = () => {
      if (ch || !showActive() || document.visibilityState !== 'visible') return
      ch = supabase.channel(`online:${uid}`, { config: { private: true, presence: { key: uid } } })
      ch.subscribe(status => { if (status === 'SUBSCRIBED') void ch?.track({ at: Date.now() }) })
    }
    const off = () => { if (ch) { void supabase.removeChannel(ch); ch = null } }
    const sync = () => (document.visibilityState === 'visible' && showActive() ? on() : off())
    sync()
    document.addEventListener('visibilitychange', sync); window.addEventListener(PREF, sync)
    return () => { document.removeEventListener('visibilitychange', sync); window.removeEventListener(PREF, sync); off() }
  }, [uid])
}

/* ---------------------------------------------------------------- watching friends */
const online = new Set<string>()
const watching = new Map<string, { ch: RealtimeChannel | null; n: number }>()
const closing = new Map<string, Promise<unknown>>()
let self: string | null = null
let version = 0
const subs = new Set<() => void>()
const emit = () => { version++; subs.forEach(f => f()) }
const MAX_WATCH = 40

/* One channel exists per topic, and asking for it again returns the same one. Adding listeners to a channel that is
 * already subscribed throws (and took the whole screen down), so: never our own, and never one that is still closing. */
function listen(id: string) {
  const w = watching.get(id); if (!w || w.ch) return
  const wait = closing.get(id)
  if (wait) { void wait.then(() => listen(id)); return }
  if (supabase.getChannels().some(c => c.topic === `realtime:online:${id}`)) return
  const ch = supabase.channel(`online:${id}`, { config: { private: true } })
  ch.on('presence', { event: 'sync' }, () => {
    const here = Object.keys(ch.presenceState()).includes(id)
    if (here !== online.has(id)) { here ? online.add(id) : online.delete(id); emit() }
  }).subscribe()
  w.ch = ch
}
export function watch(id: string) {
  if (id === self) return
  const w = watching.get(id); if (w) { w.n++; return }
  if (watching.size >= MAX_WATCH) return
  watching.set(id, { ch: null, n: 1 })
  listen(id)
}
export function unwatch(id: string) {
  const w = watching.get(id); if (!w) return
  if (--w.n > 0) return
  watching.delete(id)
  if (w.ch) {
    const done: Promise<unknown> = Promise.resolve(supabase.removeChannel(w.ch)).finally(() => { if (closing.get(id) === done) closing.delete(id) })
    closing.set(id, done)
  }
  if (online.delete(id)) emit()
}

/** Online status for these people (friends; anyone else simply never shows as online). */
export function useOnline(ids: string[]): (id: string) => boolean {
  const key = ids.slice(0, MAX_WATCH).join(',')
  useEffect(() => {
    const list = key ? key.split(',') : []
    list.forEach(watch)
    return () => list.forEach(unwatch)
  }, [key])
  useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => version)
  return (id: string) => online.has(id)
}
