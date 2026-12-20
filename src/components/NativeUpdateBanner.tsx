import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { X } from 'lucide-react'
import { VMark } from '../brand/Logo'
import { nativeInfo } from '../lib/appUpdate'

const KEY = 'vybe:native-update-later'
const QUIET_DAYS = 3

/** "Later" hides the reminder for a few days for this app release; a newer release asks again. */
function snoozed(): boolean {
  try {
    const [shell, at] = (localStorage.getItem(KEY) ?? '').split(':').map(Number)
    return shell === __NATIVE_SHELL__ && Date.now() - at < QUIET_DAYS * 864e5
  } catch { return false }
}

/**
 * Inside the Android app only, and only when its native layer is older than the newest app (permissions, plugins or icons
 * changed): everything else updates by itself through the live site. A small card that opens the App Centre, where the
 * release is checked, explained and installed. Not shown on the App Centre itself.
 */
export function NativeUpdateBanner() {
  const [show, setShow] = useState(false)
  const { pathname } = useLocation()
  useEffect(() => {
    let live = true
    if (!snoozed()) void nativeInfo().then(i => { if (live && i?.needed) setShow(true) })
    return () => { live = false }
  }, [])
  if (!show || pathname.startsWith('/download')) return null
  const later = () => { try { localStorage.setItem(KEY, `${__NATIVE_SHELL__}:${Date.now()}`) } catch { /* private mode */ } setShow(false) }
  return (
    <div className="nup" role="region" aria-label="App update">
      <span className="nup-i" aria-hidden><VMark size={20} /></span>
      <p><b>New VYBE app</b><span>Update when you’re ready</span></p>
      <Link className="btn primary sm" to="/download" onClick={() => setShow(false)}>Update</Link>
      <button className="icon-btn" aria-label="Later" onClick={later}><X size={18} /></button>
    </div>
  )
}
