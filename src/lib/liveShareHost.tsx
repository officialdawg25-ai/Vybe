import { lazy, Suspense, useEffect, useState } from 'react'

// The "you're sharing your location" bar. Its code loads only while this device has a live share running, so nobody
// else pays for it at start-up. The key holds only share ids and end times (see lib/livemap).
const KEY = 'vybe:live-shares'
const LiveShareBar = lazy(() => import('../components/livemap/LiveShareBar'))
const running = () => { try { return Boolean(localStorage.getItem(KEY)) } catch { return false } }

export function LiveShareHost() {
  const [on, setOn] = useState(running)
  useEffect(() => {
    const check = () => setOn(running())
    addEventListener('vybe:live-shares', check)
    return () => removeEventListener('vybe:live-shares', check)
  }, [])
  if (!on) return null
  return <Suspense fallback={null}><LiveShareBar /></Suspense>
}
