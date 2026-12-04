import type { CapacitorConfig } from '@capacitor/cli'

// The Android and iOS apps show the live VYBE website (the same responsive build, one codebase, one account system), so
// every deploy to production reaches installed apps the next time they open: no reinstall for app updates. Native parts
// (back button, status bar, camera permissions) still come from the installed app; only a change to those needs a new APK.
// dist/ is still bundled: offline.html is shown when the site cannot be reached (no connection), with a Try again link.
const APP_URL = process.env.VYBE_APP_URL ?? 'https://vybe.officialdawg25.workers.dev'
const config: CapacitorConfig = {
  appId: 'com.vybe.app',
  appName: 'VYBE',
  webDir: 'dist',
  server: { url: `${APP_URL}/app`, errorPath: 'offline.html' },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    StatusBar: { overlaysWebView: false },
  },
}

export default config
