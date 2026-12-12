import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Download, X } from 'lucide-react'
import { nativeInfo } from '../lib/appUpdate'

/**
 * Inside the Android app only, and only when its native layer is older than the newest app (permissions, plugins or icons
 * changed): everything else updates by itself through the live site. It opens the App Centre, which checks the release,
 * says what changed and downloads, verifies and installs it (or, on older apps, opens the download in the browser).
 */
export function NativeUpdateBanner() {
  const [show, setShow] = useState(false)
  useEffect(() => {
    let live = true
    let dismissed = false
    try { dismissed = sessionStorage.getItem('vybe:native-update-later') === '1' } catch { /* private mode */ }
    if (!dismissed) void nativeInfo().then(i => { if (live && i?.needed) setShow(true) })
    return () => { live = false }
  }, [])
  if (!show) return null
  const later = () => { try { sessionStorage.setItem('vybe:native-update-later', '1') } catch { /* private mode */ } setShow(false) }
  return (
    <div className="nup" role="region" aria-label="App update">
      <p><b>A new VYBE app is available.</b> Your app keeps working; the new one adds what needs the app itself.</p>
      <Link className="btn primary sm" to="/download" onClick={later}><Download size={16} aria-hidden /> See what’s new</Link>
      <button className="icon-btn" aria-label="Later" onClick={later}><X size={18} /></button>
    </div>
  )
}
