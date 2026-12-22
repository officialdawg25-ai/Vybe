import { useEffect, useState } from 'react'

/**
 * No grey "play" screen, ever.
 *
 * Android's WebView paints its own default poster (a grey box with a big play symbol) on any <video> that has no `poster`
 * while the first frame is still on its way. Two things here make sure members never see it:
 *
 * 1. BLANK_POSTER, a transparent 1×1 picture, is given to every video that has no poster of its own (installBlankPosters
 *    watches the whole app, so no screen can forget it). The card's own colour or picture shows through instead.
 * 2. Brand videos (billboard slides and Discover tiles: public files, no member data) have their first frame kept on the
 *    device as a small JPEG once it has played here. From then on that frame is the video's poster, so the slide or tile
 *    paints its real picture on the very first frame of every visit, before a byte of the video has loaded.
 *    A frame can only be read from a same-origin copy (the device's copy of the clip); anything else is skipped quietly.
 */
export const BLANK_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

export function installBlankPosters(root: Document = document) {
  if (typeof MutationObserver === 'undefined') return
  const fix = (n: Node) => {
    if (!(n instanceof Element)) return
    const vids = n instanceof HTMLVideoElement ? [n] : n.querySelectorAll ? Array.from(n.querySelectorAll('video')) : []
    for (const v of vids) if (!v.getAttribute('poster')) v.setAttribute('poster', BLANK_POSTER)
  }
  fix(root.documentElement)
  new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'attributes') fix(m.target)
      else m.addedNodes.forEach(fix)
    }
  }).observe(root.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['poster'] })
}

const KEY = 'vybe:video-stills:v1'
const MAX = 16                       // a handful of brand clips; the oldest still is dropped first
const WIDTH = 480                    // enough for a full-width billboard behind its shade, ~25–40 KB each
type Store = { k: string; d: string }[]
const strip = (url: string) => url.split('?')[0]
let mem: Map<string, string> | null = null
function load(): Map<string, string> {
  if (mem) return mem
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Store
    mem = new Map(Array.isArray(v) ? v.filter(x => x && typeof x.k === 'string' && typeof x.d === 'string' && x.d.startsWith('data:image/')).map(x => [x.k, x.d]) : [])
  } catch { mem = new Map() }
  return mem
}
function save(m: Map<string, string>) {
  const list: Store = [...m].slice(-MAX).map(([k, d]) => ({ k, d }))
  for (let n = list.length; n > 0; n--) {
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(-n))); return } catch { /* storage full: keep fewer */ }
  }
}

/** The kept first frame of a clip, at once (null when it has not played on this device yet). */
export const peekStill = (url?: string | null): string | null => (url ? load().get(strip(url)) ?? null : null)

const listeners = new Set<() => void>()
/** Keeps the frame on screen now as the clip's still, once (it is only taken again if the clip's address changes). */
export function keepStill(video: HTMLVideoElement, url: string) {
  const k = strip(url), m = load()
  if (m.has(k) || !video.videoWidth) return
  try {
    const c = document.createElement('canvas')
    c.width = Math.min(WIDTH, video.videoWidth)
    c.height = Math.round(c.width * (video.videoHeight / video.videoWidth))
    c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height)
    const d = c.toDataURL('image/jpeg', 0.72)          // throws on a cross-origin stream: that clip waits for its device copy
    if (!d.startsWith('data:image/jpeg')) return
    m.set(k, d); save(m)
    listeners.forEach(f => f())
  } catch { /* not readable here */ }
}

/** The clip's kept still, updated when it is first taken. */
export function useStill(url?: string | null): string | null {
  const [s, setS] = useState(() => peekStill(url))
  useEffect(() => {
    setS(peekStill(url))
    if (!url) return
    const f = () => setS(peekStill(url))
    listeners.add(f); return () => { listeners.delete(f) }
  }, [url])
  return s
}

/** Takes a clip's still from the device's copy (same-origin, so readable), off screen. Used right after the copy is kept. */
export function stillFromBlob(url: string, blob: Blob): Promise<void> {
  if (peekStill(url) || typeof document === 'undefined') return Promise.resolve()
  return new Promise(resolve => {
    const v = document.createElement('video'), o = URL.createObjectURL(blob)
    const done = () => { window.clearTimeout(t); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(o); resolve() }
    const t = window.setTimeout(done, 8000)
    v.muted = true; v.playsInline = true; v.preload = 'auto'
    v.onloadeddata = () => { keepStill(v, url); done() }
    v.onerror = done
    v.src = o
  })
}
