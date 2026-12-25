import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { forgetLive, liveRefs, onLiveChange, stopShare, untilText, updateShare, watchFix, type Fix, type LiveRef } from '../../lib/livemap'
import { errMsg, toast } from '../../ui'
import './livemap.css'

const MIN_GAP_MS = 15_000, MIN_MOVE_M = 25
const metres = (a: Fix, b: Fix) => {
  const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r
  return Math.hypot(x, y) * 6_371_000
}

/**
 * Shown on every screen while a live share started on this device is running: what is shared, until when, and a Stop
 * button. Updates are sent only while VYBE is on screen (it pauses when the app is in the background or closed) and at
 * most every 15 seconds unless the person moved. When the server says the share ended or expired, it stops.
 */
export default function LiveShareBar() {
  const [refs, setRefs] = useState<LiveRef[]>(liveRefs)
  const [visible, setVisible] = useState(document.visibilityState === 'visible')
  const [problem, setProblem] = useState<string | null>(null)
  const last = useRef<{ fix: Fix; sent: number } | null>(null)
  useEffect(() => onLiveChange(() => setRefs(liveRefs())), [])
  useEffect(() => { const t = window.setInterval(() => setRefs(liveRefs()), 30_000); return () => window.clearInterval(t) }, [])
  useEffect(() => {
    const f = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f)
  }, [])
  const active = refs.length > 0
  useEffect(() => {
    if (!active || !visible) return
    return watchFix(async fix => {
      setProblem(null)
      const prev = last.current
      if (prev && Date.now() - prev.sent < MIN_GAP_MS && metres(prev.fix, fix) < MIN_MOVE_M) return
      last.current = { fix, sent: Date.now() }
      for (const r of liveRefs()) {
        try { if (!(await updateShare(r.id, fix))) forgetLive(r.id) } catch { /* offline: the next reading tries again; friends see it as "last updated" */ }
      }
    }, e => setProblem(e.message))
  }, [active, visible])

  if (!active) return null
  const until = refs.reduce((a, r) => (r.expires_at > a ? r.expires_at : a), refs[0].expires_at)
  const stop = async () => {
    try { await stopShare(); forgetLive(); toast('Stopped. Your location is no longer shared.') } catch (e) { toast(errMsg(e)) }
  }
  return (
    <div className="lm-bar" role="status" aria-live="polite">
      <span className="lm-dot" aria-hidden />
      <span className="grow">{problem ? `Live location paused: ${problem}` : `Sharing your live location until ${untilText(until)}`}</span>
      <Link to="/app/find" className="linklike">Manage</Link>
      <button onClick={() => void stop()}>Stop</button>
    </div>
  )
}
