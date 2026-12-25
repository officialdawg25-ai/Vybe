import { lazy, Suspense, useEffect, useState } from 'react'

/** What is being shared: a VYBE link, a short line about it, and optionally a picture to show at the top of the sheet. */
export interface ShareTarget { url: string; text?: string; title?: string; image?: string | null; kind?: 'post' | 'reel' | 'photo' | 'video' | 'link' }

let show: ((t: ShareTarget | null) => void) | null = null

/** Opens VYBE's share sheet (chats, groups, communities, pages, copy, other apps). Falls back to copying when it is not mounted. */
export function openShare(t: ShareTarget): 'opened' | 'copied' {
  if (show) { show(t); return 'opened' }
  void navigator.clipboard?.writeText(t.url).catch(() => {})
  return 'copied'
}

const ShareSheet = lazy(() => import('../components/ShareSheet'))

/** Mounted once beside the toaster. Loads the sheet's code the first time something is shared. */
export function ShareHost() {
  const [t, setT] = useState<ShareTarget | null>(null)
  useEffect(() => { show = setT; return () => { show = null } }, [])
  if (!t) return null
  return <Suspense fallback={null}><ShareSheet target={t} onClose={() => setT(null)} /></Suspense>
}
