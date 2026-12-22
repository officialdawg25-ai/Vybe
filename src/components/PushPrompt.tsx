import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Bell, X } from 'lucide-react'
import { enablePush, pushAskDue, pushState, snoozePushAsk } from '../lib/push'
import { toast } from '../ui'

/**
 * Push used to be offered only by a switch deep in Settings, so in production no phone had ever registered (push_devices
 * was empty) and nobody received a push. This asks in the Android app only, when push is off for this phone and Android
 * has not blocked it. "Not now" puts it off for three days (once, it used to hide it for good); switching push off in
 * Settings stops it asking. Phones that already allow notifications are registered without asking (lib/push usePush).
 */
export function PushPrompt() {
  const [show, setShow] = useState<false | 'off' | 'update'>(false)
  const [busy, setBusy] = useState(false)
  const { pathname } = useLocation()
  useEffect(() => {
    if (!pushAskDue()) return
    let live = true
    // A moment after the app opens, so the first screen is not competing with a question.
    const t = window.setTimeout(() => { void pushState().then(s => { if (live) setShow(s === 'off' || s === 'update' ? s : false) }) }, 2500)
    return () => { live = false; window.clearTimeout(t) }
  }, [])
  // A small card floating above the bottom bar, on Home only: it never pushes the billboard or the feed down, and never
  // sits over a chat box, Reels or Live controls.
  if (!show || pathname !== '/app') return null
  const close = () => { snoozePushAsk(); setShow(false) }
  const on = async () => {
    setBusy(true)
    try { await enablePush(); toast('Push notifications are on for this phone.'); setShow(false) }
    catch (e) { toast((e as Error).message); close() }
    finally { setBusy(false) }
  }
  return (
    <div className="pushp" role="region" aria-label="Phone notifications">
      <span className="nup-i" aria-hidden><Bell size={18} /></span>
      <p><b>Get notifications</b><span>{show === 'update' ? 'Needs the latest VYBE app' : 'Messages, requests and plans'}</span></p>
      {show === 'update'
        ? <Link className="btn sm primary" to="/download" onClick={close}>Update</Link>
        : <button className="btn sm primary" disabled={busy} onClick={() => void on()}>Turn on</button>}
      <button className="icon-btn" aria-label="Not now" disabled={busy} onClick={close}><X size={18} /></button>
    </div>
  )
}
