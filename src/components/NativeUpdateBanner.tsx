import { useEffect, useState } from 'react'
import { Download, X } from 'lucide-react'
import { APK_URL, nativeInfo } from '../lib/appUpdate'

/**
 * Inside the Android app only, and only when its native layer is older than the newest app (permissions, plugins or icons
 * changed): everything else updates by itself through the live site. The link opens the APK in the phone's browser; Android
 * installs it over the current app (same signature), keeping the member signed in.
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
      <p><b>A new version of the VYBE app is ready.</b> Install it to keep everything working.</p>
      <a className="btn primary sm" href={APK_URL}><Download size={16} aria-hidden /> Update</a>
      <button className="icon-btn" aria-label="Later" onClick={later}><X size={18} /></button>
    </div>
  )
}
