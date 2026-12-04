import { useEffect, useRef } from 'react'

/**
 * Full-screen layers (the photo viewer) as a step in history, so every way of going back closes the layer and nothing else:
 * the browser's back button, the Android back button (lib/native calls history.back()), a back swipe, and the layer's own
 * close button / Escape / swipe down. Opening adds one history entry at the same address (the page underneath never
 * navigates, so it keeps its scroll position and state); closing removes that entry again.
 *
 * Returns `close()`: use it for the layer's own close controls. It goes back one entry and the resulting popstate closes
 * the layer, so there is exactly one path to closing and no entry is left behind.
 */
const KEY = '__vybeLayer'
let seq = 0
let orphan: number | null = null                 // an entry whose layer unmounted without going back (see cleanup)

const current = () => (window.history.state as Record<string, unknown> | null)?.[KEY]

export function useBackClose(onClose: () => void): () => void {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const token = useRef<number | null>(null)
  const closing = useRef(false)
  useEffect(() => {
    // React (StrictMode) can unmount and remount at once: re-use the entry the previous mount added instead of adding another.
    if (orphan != null && current() === orphan) { token.current = orphan; orphan = null }
    else { token.current = ++seq; window.history.pushState({ ...(window.history.state ?? {}), [KEY]: token.current }, '') }
    const mine = token.current
    const onPop = () => { if (current() !== mine && !closing.current) { closing.current = true; closeRef.current() } }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      // Closed some other way (the post was removed, the page re-rendered without it): take the entry back out, unless a
      // remount adopts it first (checked after the current task, before any user input can arrive).
      if (!closing.current && current() === mine) {
        orphan = mine
        queueMicrotask(() => { if (orphan === mine) { orphan = null; if (current() === mine) window.history.back() } })
      }
    }
  }, [])
  return () => {
    if (closing.current) return
    if (current() === token.current) window.history.back()          // popstate → onClose
    else { closing.current = true; closeRef.current() }             // entry already gone (should not happen): close directly
  }
}
