import { useEffect, useRef, useState } from 'react'

/** How far (px, after resistance) the page must be pulled before letting go refreshes. */
export const PULL_TRIGGER = 64
/** Coming back to the app after at least this long in the background re-checks the feed. */
export const RESUME_REFRESH_MS = 5 * 60_000

/** Pull distance after resistance: half the finger's travel, never past 110 px. */
export const resist = (dy: number) => (dy <= 0 ? 0 : Math.min(110, dy * 0.5))

/**
 * Pull-to-refresh on the page itself (the feed scrolls the window): a downward drag that starts at the very top. It ignores
 * drags that start inside a dialog, a horizontal carousel or a text field, and only touches (a mouse never triggers it).
 * Also calls `onRefresh` when the app returns from at least RESUME_REFRESH_MS in the background, and when the connection
 * comes back.
 * Returns the current pull distance (for the indicator) and whether a pull is past the trigger.
 */
export function usePullToRefresh(onRefresh: () => void, enabled = true): { pull: number; armed: boolean } {
  const [pull, setPull] = useState(0)
  const cb = useRef(onRefresh); cb.current = onRefresh
  useEffect(() => {
    if (!enabled) return
    let y0: number | null = null, x0 = 0, cur = 0
    const ignore = (t: EventTarget | null) => t instanceof Element && Boolean(t.closest('[role="dialog"], .igp-track.many, input, textarea, select, [contenteditable="true"], .no-pull'))
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1 || window.scrollY > 0 || ignore(e.target)) { y0 = null; return }
      y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; cur = 0
    }
    const move = (e: TouchEvent) => {
      if (y0 == null) return
      const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0)
      if (window.scrollY > 0 || dx > Math.abs(dy)) { y0 = null; cur = 0; setPull(0); return }
      cur = resist(dy); setPull(cur)
    }
    const end = () => {
      if (y0 == null) return
      y0 = null
      if (cur >= PULL_TRIGGER) cb.current()
      cur = 0; setPull(0)
    }
    let hiddenAt = 0
    const vis = () => {
      if (document.hidden) hiddenAt = Date.now()
      else if (hiddenAt && Date.now() - hiddenAt >= RESUME_REFRESH_MS) { hiddenAt = 0; cb.current() }
    }
    window.addEventListener('touchstart', start, { passive: true })
    window.addEventListener('touchmove', move, { passive: true })
    window.addEventListener('touchend', end); window.addEventListener('touchcancel', end)
    document.addEventListener('visibilitychange', vis)
    // Back online after being offline: re-check once (the feed keeps showing what it has meanwhile).
    const online = () => cb.current()
    window.addEventListener('online', online)
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('touchstart', start); window.removeEventListener('touchmove', move)
      window.removeEventListener('touchend', end); window.removeEventListener('touchcancel', end)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [enabled])
  return { pull, armed: pull >= PULL_TRIGGER }
}
