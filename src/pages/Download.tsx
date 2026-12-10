import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Download as DownloadIcon, MonitorSmartphone, Smartphone } from 'lucide-react'
import { Lockup } from '../brand/Logo'
import { isNative } from '../lib/native'
import { APK_URL, checkForUpdate, nativeInfo, type NativeInfo } from '../lib/appUpdate'

interface InstallPrompt extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

/**
 * Get the app: the Android app as a file downloaded in Chrome (or any browser), or VYBE installed from the browser as an app
 * on any phone or computer. Both show the same live VYBE, so they update by themselves after each release.
 */
export default function Download() {
  useEffect(() => { document.title = 'Get the VYBE app' }, [])
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null)
  const [installed, setInstalled] = useState(false)
  const [info, setInfo] = useState<NativeInfo | null>(null)
  const [checked, setChecked] = useState<'idle' | 'checking' | 'latest'>('idle')
  const android = /Android/i.test(navigator.userAgent)
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent)
  useEffect(() => {
    const onPrompt = (e: Event) => { e.preventDefault(); setPrompt(e as InstallPrompt) }
    const onInstalled = () => { setInstalled(true); setPrompt(null) }
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    if (matchMedia('(display-mode: standalone)').matches) setInstalled(true)
    void nativeInfo().then(setInfo)
    return () => { window.removeEventListener('beforeinstallprompt', onPrompt); window.removeEventListener('appinstalled', onInstalled) }
  }, [])
  const install = async () => { if (!prompt) return; await prompt.prompt(); const r = await prompt.userChoice; if (r.outcome === 'accepted') setInstalled(true); setPrompt(null) }

  return (
    <div className="dl">
      <header className="dl-top"><Link to="/" aria-label="VYBE home"><Lockup height={18} /></Link></header>
      <main className="dl-main" id="main">
        <h1>Get the VYBE app</h1>
        {isNative ? (
          <>
            <p className="dl-lead">You’re using the VYBE app{info ? ` (version ${info.version})` : ''}. It updates itself: every new release of VYBE arrives while you’re online, without reinstalling.</p>
            {info?.needed ? (
              <section className="dl-card first" aria-labelledby="dl-up">
                <Smartphone size={28} aria-hidden />
                <h2 id="dl-up">Install the new app version</h2>
                <p>This release changes the app itself, so it needs a one-time install. It installs over this app and keeps you signed in.</p>
                <a className="btn primary lg" href={APK_URL}><DownloadIcon size={18} aria-hidden /> Download the update</a>
              </section>
            ) : (
              <p className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="btn" disabled={checked === 'checking'} onClick={async () => { setChecked('checking'); await checkForUpdate(true, true); setChecked('latest') }}>{checked === 'checking' ? 'Checking…' : 'Check for updates'}</button>
                {checked === 'latest' && <span className="t-meta" role="status">You have the latest version.</span>}
              </p>
            )}
          </>
        ) : (
          <p className="dl-lead">One account, the same VYBE on your phone and on the web. The app updates itself after every release.</p>
        )}

        {!isNative && (
          <section className={`dl-card${android ? ' first' : ''}`} aria-labelledby="dl-android">
            <Smartphone size={28} aria-hidden />
            <h2 id="dl-android">Android</h2>
            <p>Download the app in Chrome (or any browser) and open the file to install it.</p>
            <a className="btn primary lg" href={APK_URL} download><DownloadIcon size={18} aria-hidden /> Download for Android</a>
            <ol className="dl-steps">
              <li>Tap <b>Download for Android</b>. If Chrome asks, choose <b>Download anyway</b>.</li>
              <li>Open the downloaded <b>vybe.apk</b> and tap <b>Install</b>. The first time, Android asks you to allow installs from Chrome: turn it on and go back.</li>
              <li>If Android says the app can’t be installed, uninstall the old VYBE app first, then install this one. You stay signed in on the web.</li>
            </ol>
          </section>
        )}

        {!isNative && (
          <section className="dl-card" aria-labelledby="dl-web">
            <MonitorSmartphone size={28} aria-hidden />
            <h2 id="dl-web">{ios ? 'iPhone and iPad' : 'Install from your browser'}</h2>
            {installed ? <p>VYBE is installed on this device. Open it from your home screen or app list.</p>
              : prompt ? <>
                <p>Add VYBE to this {android || ios ? 'phone' : 'computer'} as an app: its own icon, full screen, no browser bar.</p>
                <button className="btn lg" onClick={() => void install()}><DownloadIcon size={18} aria-hidden /> Install VYBE</button>
              </>
              : ios ? <p>In Safari, tap the <b>Share</b> button, then <b>Add to Home Screen</b>.</p>
              : <p>In Chrome, open the menu (⋮) and choose <b>Install app</b> or <b>Add to Home screen</b>.</p>}
          </section>
        )}

        <p className="dl-foot"><Link to="/app">Open VYBE</Link> · <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link></p>
      </main>
    </div>
  )
}
