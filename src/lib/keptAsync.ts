import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { errMsg } from '../ui'
import { OFFLINE_KEYS, readJson, writeJson } from './offlineMode'

/**
 * useAsync with a memory: the last answer for this screen is painted on the first frame (this session, else this device),
 * and the server is asked again in the background; when the fresh answer arrives it replaces the kept one in place.
 * So a screen opened again, or the app opened again, shows what was there instead of a spinner and rails popping in.
 *
 * - Kept per account, for one account at a time; the device copy is removed on sign-out (it is one of OFFLINE_KEYS), and
 *   an answer kept for another account is never shown (entries are keyed by account).
 * - Only plain JSON answers belong here (no Sets or Maps), and only lists that anyone in the account could already see.
 * - A kept answer older than MAX_AGE is not shown. A failed refresh keeps the kept answer on screen and reports `stale`;
 *   with nothing kept, the error is reported as useAsync does.
 */
const MAX_AGE = 7 * 864e5
const MAX_KEYS = 24
const MAX_CHARS = 400_000
type Entry = { at: number; v: unknown }
type Book = { uid: string; e: Record<string, Entry> }
const mem = new Map<string, Entry>()
let book: Book | null | undefined

function load(uid: string): Book {
  if (book === undefined) book = readJson<Book>(OFFLINE_KEYS.kept)
  if (!book || book.uid !== uid) { book = { uid, e: {} }; mem.clear() }
  return book
}
export function keptValue<T>(uid: string | null | undefined, key: string): T | null {
  if (!uid) return null
  const k = `${uid}:${key}`
  const hit = mem.get(k) ?? load(uid).e[key]
  return hit && Date.now() - hit.at < MAX_AGE ? hit.v as T : null
}
export function keepValue(uid: string | null | undefined, key: string, v: unknown) {
  if (!uid) return
  const entry = { at: Date.now(), v }
  mem.set(`${uid}:${key}`, entry)
  const b = load(uid)
  b.e[key] = entry
  const keys = Object.keys(b.e)
  if (keys.length > MAX_KEYS) for (const k of keys.sort((x, y) => b.e[x].at - b.e[y].at).slice(0, keys.length - MAX_KEYS)) delete b.e[k]
  const text = JSON.stringify(b)
  if (text.length <= MAX_CHARS) writeJson(OFFLINE_KEYS.kept, b)
}
export function useKeptAsync<T>(key: string, fn: () => Promise<T>, deps: unknown[]) {
  const { uid } = useAuth()
  const [data, setData] = useState<T | null>(() => keptValue<T>(uid, key))
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [stale, setStale] = useState(false)
  const seq = useRef(0)
  const shown = useRef(data)
  shown.current = data
  const lastKey = useRef(key)
  const run = useCallback(() => {
    const id = ++seq.current
    const kept = keptValue<T>(uid, key)
    // Another place or filter: show what was kept for that one (or nothing), never the previous one's answer.
    if (lastKey.current !== key) { lastKey.current = key; shown.current = kept; setData(kept); setStale(false) }
    else if (kept !== null && shown.current === null) { shown.current = kept; setData(kept) }
    setLoading(true)
    fn().then(
      d => { if (id !== seq.current) return; setData(d); setError(null); setStale(false); setLoading(false); keepValue(uid, key, d) },
      e => {
        if (id !== seq.current) return
        setLoading(false)
        if (shown.current !== null || kept !== null) setStale(true)
        else setError(errMsg(e))
      },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, key, ...deps])
  useEffect(run, [run])
  return { data, setData, error, loading, stale, reload: run }
}
