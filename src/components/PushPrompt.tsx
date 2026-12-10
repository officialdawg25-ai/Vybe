import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bell, X } from 'lucide-react'
import { enablePush, pushState } from '../lib/push'
import { toast } from '../ui'

/**
 * Push used to be offered only by a switch deep in Settings, so in production no phone had ever registered (push_devices
 * was empty) and nobody received a push. This asks once, in the Android app only, when push is off for this phone and
 * Android has not blocked it. "Not now" is remembered on this phone; Settings still has the switch either way.
 */
const ASKED = 'vybe:push-asked'
const asked = () => { try { return localStorage.getItem(ASKED) === '1' } catch { return true } }
const remember = () => { try { localStorage.setItem(ASKED, '1') } catch { /* private mode: asked again next visit */ } }

export function PushPrompt() {
  const [show, setShow] = useState<false | 'off' | 'update'>(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (asked()) return
    let live = true
    // A moment after the app opens, so the first screen is not competing with a question.
    const t = window.setTimeout(() => { void pushState().then(s => { if (live) setShow(s === 'off' || s === 'update' ? s : false) }) }, 2500)
    return () => { live = false; window.clearTimeout(t) }
  }, [])
  if (!show) return null
  const close = () => { remember(); setShow(false) }
  const on = async () => {
    setBusy(true)
    try { await enablePush(); toast('Push notifications are on for this phone.'); close() }
    catch (e) { toast((e as Error).message); close() }
    finally { setBusy(false) }
  }
  return (
    <div className="card row" role="region" aria-label="Phone notifications" style={{ gap: 12, alignItems: 'center', margin: '8px 0' }}>
      <Bell size={22} aria-hidden />
      <div style={{ flex: 1, minWidth: 0 }}>
        <strong>Get notified on this phone</strong>
        <div className="t-meta">{show === 'update' ? 'This needs the latest VYBE app. Install it over this one; you stay signed in.' : 'Messages, friend requests, reactions and plans, even when VYBE is closed. You choose which kinds in Settings.'}</div>
      </div>
      {show === 'update'
        ? <Link className="btn sm primary" to="/download" onClick={close}>Update app</Link>
        : <button className="btn sm primary" disabled={busy} onClick={() => void on()}>Turn on</button>}
      <button className="icon-btn" aria-label="Not now" disabled={busy} onClick={close}><X size={18} /></button>
    </div>
  )
}
