import { useEffect, useState, type RefObject } from 'react'

/**
 * Landing-page motion. One number per animated element, `--p` (0 → 1, registered with @property in landing.css), says how far
 * the element has travelled through the viewport; every effect is a transform or opacity computed from it in CSS.
 *
 *  - Where the browser has scroll-driven animations (`animation-timeline: view()`), CSS sets `--p` itself, off the main thread
 *    in Chromium, and this file does nothing per frame.
 *  - Elsewhere one passive scroll listener, throttled to animation frames, updates only the elements IntersectionObserver
 *    reports on screen: all reads first, then all writes, so it never forces layout twice in a frame.
 *
 * `html[data-motion]` picks a profile: `full`, `lite` (Save-Data, or a phone with ≤ 4 cores and ≤ 4 GB: no parallax layers,
 * no pinned sequences) or `off` (prefers-reduced-motion: everything static and visible). Content never depends on motion.
 */
export type MotionMode = 'full' | 'lite' | 'off'

export function motionMode(): MotionMode {
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'off'
    const nav = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number }
    if (nav.connection?.saveData) return 'lite'
    if ((nav.hardwareConcurrency ?? 8) <= 4 && (nav.deviceMemory ?? 8) <= 4) return 'lite'
  } catch { /* old browser: keep the default */ }
  return 'full'
}

const clamp = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n)

/** `data-scroll="view"`: 0 as the element's top enters at the bottom, 1 as its bottom leaves at the top.
 *  `data-scroll="pin"`: for a tall container with a sticky child, 0 when its top reaches the top of the viewport, 1 when its
 *  bottom reaches the bottom (the stretch during which the child is pinned). */
function progress(kind: string | undefined, r: DOMRect, vh: number) {
  if (kind === 'pin') return clamp(-r.top / Math.max(1, r.height - vh))
  return clamp((vh - r.top) / (vh + r.height))
}

export function useLandingMotion(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const html = document.documentElement
    const apply = () => { html.dataset.motion = motionMode() }
    apply()
    const rm = window.matchMedia('(prefers-reduced-motion: reduce)')
    rm.addEventListener('change', apply)
    const native = typeof CSS !== 'undefined' && CSS.supports?.('animation-timeline: view()')
    const el = root.current
    let cleanup = () => {}
    if (!native && el) {
      const all = Array.from(el.querySelectorAll<HTMLElement>('[data-scroll]'))
      const onScreen = new Set<HTMLElement>()
      let raf = 0
      const frame = () => {
        raf = 0
        if (html.dataset.motion === 'off') return
        const vh = window.innerHeight
        const items = Array.from(onScreen)
        const values = items.map(n => progress(n.dataset.scroll, n.getBoundingClientRect(), vh))
        items.forEach((n, i) => n.style.setProperty('--p', values[i].toFixed(4)))
      }
      const request = () => { if (!raf) raf = requestAnimationFrame(frame) }
      const io = new IntersectionObserver(entries => {
        for (const e of entries) (e.isIntersecting ? onScreen.add(e.target as HTMLElement) : onScreen.delete(e.target as HTMLElement))
        request()
      }, { rootMargin: '25% 0px' })
      all.forEach(n => io.observe(n))
      window.addEventListener('scroll', request, { passive: true })
      window.addEventListener('resize', request, { passive: true })
      cleanup = () => { io.disconnect(); window.removeEventListener('scroll', request); window.removeEventListener('resize', request); cancelAnimationFrame(raf) }
    }
    return () => { cleanup(); rm.removeEventListener('change', apply); delete html.dataset.motion }
  }, [root])
}

/**
 * Index of the step nearest the middle of the viewport, for pinned storytelling (the sticky phone follows the text).
 * Starts at 0, which is also what the prerendered page shows.
 */
export function useActiveStep(container: RefObject<HTMLElement | null>, selector: string) {
  const [active, setActive] = useState(0)
  useEffect(() => {
    const el = container.current
    if (!el) return
    const steps = Array.from(el.querySelectorAll<HTMLElement>(selector))
    const io = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) setActive(steps.indexOf(e.target as HTMLElement))
    }, { rootMargin: '-45% 0px -45% 0px' })
    steps.forEach(s => io.observe(s))
    return () => io.disconnect()
  }, [container, selector])
  return active
}

/**
 * Instrumentation without tracking: a click on any `[data-cta]` inside the page raises a `vybe:landing` DOM event with the
 * CTA's name. Nothing leaves the browser. A consented, anonymous collector can listen for it later (see the report, §11).
 */
export function useCtaEvents(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current
    if (!el) return
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest<HTMLElement>('[data-cta]')
      if (a) window.dispatchEvent(new CustomEvent('vybe:landing', { detail: { type: 'cta', name: a.dataset.cta } }))
    }
    el.addEventListener('click', onClick)
    return () => el.removeEventListener('click', onClick)
  }, [root])
}
