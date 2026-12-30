import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

// The native layer the newest app has (native-shell.json, also used by the Android build to name its version).
const NATIVE_SHELL: number = JSON.parse(readFileSync(new URL('./native-shell.json', import.meta.url), 'utf8')).shell

// Each build gets an id. The page carries it (__BUILD_ID__) and the build writes it to /version.json, so an open page (the
// website or the Android app, which shows the live site) can tell that a newer version was deployed and reload itself.
const BUILD_ID = process.env.WORKERS_CI_COMMIT_SHA?.slice(0, 12) || process.env.GITHUB_SHA?.slice(0, 12) || Date.now().toString(36)
const BUILT_AT = new Date().toISOString()
const buildVersion = (): Plugin => ({
  name: 'vybe-build-version',
  // build: what an open page compares with its own; built_at and shell: shown in the App Centre's app details.
  generateBundle() { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID, built_at: BUILT_AT, shell: NATIVE_SHELL }) }) },
})

export default defineConfig({
  plugins: [react(), buildVersion()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID), __BUILT_AT__: JSON.stringify(BUILT_AT), __NATIVE_SHELL__: JSON.stringify(NATIVE_SHELL) },
  build: {
    target: 'es2022', sourcemap: false,
    // One file for all the icons instead of one per icon: Discover alone pulled in ~20 tiny icon files, each a request that
    // queued behind the others on a slow phone connection.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'icons', test: /node_modules[\\/]lucide-react(?!.*icons[\\/](bot|clipboard-list|life-buoy|shopping-bag)\.)/ }] } } },
  },
  test: { include: ['tests/**/*.test.ts'], hookTimeout: 60_000 },
})
