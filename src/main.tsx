import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import { App } from './App'
import { Toaster } from './ui'
import { unlockAudioOnGesture } from './lib/sounds'
import { initNative } from './lib/native'
import { recoverFromStaleCode, startUpdateChecks } from './lib/appUpdate'
import './lib/fieldMetrics'
import './lib/engagement'
import { startMediaHealth } from './lib/mediaHealth'
import { ConnectionBanner, registerServiceWorker } from './lib/offlineMode'
import './styles.css'

unlockAudioOnGesture()
void initNative()
startUpdateChecks()
recoverFromStaleCode()
startMediaHealth()
registerServiceWorker()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
        <Toaster />
        <ConnectionBanner />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
