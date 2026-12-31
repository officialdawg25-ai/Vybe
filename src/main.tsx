import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import { App } from './App'
import { Toaster } from './ui'
import { ShareHost } from './lib/shareSheet'
import { LiveShareHost } from './lib/liveShareHost'
import { loadSoundSettings, unlockAudioOnGesture } from './lib/sounds'
import { initNative } from './lib/native'
import { recoverFromStaleCode, startUpdateChecks } from './lib/appUpdate'
import './lib/fieldMetrics'
import './lib/engagement'
import { startMediaHealth } from './lib/mediaHealth'
import { startNetworkIntelligence } from './lib/velocity/network'
import { ConnectionBanner, registerServiceWorker } from './lib/offlineMode'
import { installBlankPosters } from './lib/videoStill'
import './styles.css'

// The prerendered landing markup (scripts/prerender-landing.mjs) is only for "/": Landing removes it there, other routes drop it now.
if (location.pathname !== '/') document.getElementById('prerender')?.remove()

unlockAudioOnGesture()
void loadSoundSettings()
void initNative()
startUpdateChecks()
recoverFromStaleCode()
startNetworkIntelligence()
startMediaHealth()
registerServiceWorker()
// Something breaking on any screen, member app or administration, reaches the error list (lib/errorReport).
void import('./lib/errorReport').then(m => m.watchErrors(), () => {})

// No video anywhere ever shows the WebView's grey play screen while it loads (lib/videoStill).
installBlankPosters()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
        <Toaster />
        <ShareHost />
        <LiveShareHost />
        <ConnectionBanner />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
