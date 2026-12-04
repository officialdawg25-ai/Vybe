import type { CapacitorConfig } from '@capacitor/cli'

// The Android app wraps the same responsive web build (dist/) the website serves, so there is one codebase and one account
// system. The web files ship inside the app; data still comes from the production Supabase project, as on the web.
const config: CapacitorConfig = {
  appId: 'com.vybe.app',
  appName: 'VYBE',
  webDir: 'dist',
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
