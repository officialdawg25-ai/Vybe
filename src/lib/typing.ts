import { useCallback, useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'

/**
 * "typing…". Members of a conversation broadcast on its private `typing:<id>` topic (migration 111 lets only members
 * join). Only the sender's id travels: never a single character of what is being written.
 */
const SHOW_MS = 4000, SEND_EVERY = 2000

type Signal = { user?: string; on?: boolean }
interface Room { ch: RealtimeChannel | null; closing: boolean; errors: number; listeners: Set<(p: Signal) => void> }
/**
 * One channel per conversation, shared by every screen that is interested. Supabase hands back the existing channel for a
 * topic it already has (and refuses new listeners once it is subscribed), and removing one takes a moment, so the chat
 * and the inbox must never each open their own.
 */
const rooms = new Map<string, Room>()

function open(conv: string, room: Room) {
  try {
    const ch = supabase.channel(`typing:${conv}`, { config: { private: true } })
    ch.on('broadcast', { event: 'typing' }, ({ payload }) => room.listeners.forEach(f => f(payload as Signal)))
      .subscribe(status => {
        // A database without the typing rule refuses the join: stop asking after a few tries.
        if (status === 'CHANNEL_ERROR' && ++room.errors === 3) void supabase.removeChannel(ch)
      })
    room.ch = ch
  } catch { room.ch = null }          // no typing signal is better than a broken screen
}

export function join(conv: string, listener: (p: Signal) => void) {
  let room = rooms.get(conv)
  if (!room) { room = { ch: null, closing: false, errors: 0, listeners: new Set() }; rooms.set(conv, room) }
  room.listeners.add(listener)
  if (!room.ch && !room.closing) open(conv, room)
  const r = room
  return () => {
    r.listeners.delete(listener)
    if (r.listeners.size || r.closing) return
    if (!r.ch) return void rooms.delete(conv)
    r.closing = true
    void supabase.removeChannel(r.ch).finally(() => {
      r.ch = null; r.closing = false; r.errors = 0
      if (r.listeners.size) open(conv, r); else rooms.delete(conv)
    })
  }
}

/** For each of these conversations, who is typing right now. */
export function useTyping(ids: string[], uid: string | null) {
  const [who, setWho] = useState<Record<string, string[]>>({})
  const sent = useRef(new Map<string, number>())
  const key = [...new Set(ids)].slice(0, 30).join(',')

  useEffect(() => {
    if (!uid || !key) return
    const timers = new Map<string, number>()
    const drop = (conv: string, user: string) => {
      window.clearTimeout(timers.get(`${conv}:${user}`))
      setWho(w => (w[conv]?.includes(user) ? { ...w, [conv]: w[conv].filter(x => x !== user) } : w))
    }
    const leave = key.split(',').map(conv => join(conv, p => {
      if (!p.user || p.user === uid) return
      if (!p.on) return drop(conv, p.user)
      const user = p.user
      setWho(w => (w[conv]?.includes(user) ? w : { ...w, [conv]: [...(w[conv] ?? []), user] }))
      window.clearTimeout(timers.get(`${conv}:${user}`))
      timers.set(`${conv}:${user}`, window.setTimeout(() => drop(conv, user), SHOW_MS))
    }))
    const signalled = sent.current
    return () => {
      timers.forEach(t => window.clearTimeout(t))
      leave.forEach(f => f()); signalled.clear(); setWho({})
    }
  }, [key, uid])

  /** Call on every change of the message box; it sends at most one signal every two seconds. */
  const signal = useCallback((conv: string, on: boolean) => {
    const ch = rooms.get(conv)?.ch
    if (!ch || !uid || ch.state !== 'joined') return
    const last = sent.current.get(conv) ?? 0
    if (on ? Date.now() - last < SEND_EVERY : !last) return
    if (on) sent.current.set(conv, Date.now()); else sent.current.delete(conv)
    void ch.send({ type: 'broadcast', event: 'typing', payload: { user: uid, on } })
  }, [uid])

  return { who, signal }
}
