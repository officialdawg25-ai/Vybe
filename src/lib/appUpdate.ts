import { isNative } from './native'

/**
 * Keeping the website and the Android app on the newest version by themselves.
 *
 * The Android app shows the live site, so a deploy reaches it the next time the page loads. A page that stays open (the app
 * kept in the background for days, a browser tab) would keep running the old code, so whenever it comes back to the front
 * (and every 30 minutes while open) it asks for /version.json, which every build writes. When the deployed build differs from
 * the one running, the page reloads itself, at a moment that loses nothing: right away if you are just browsing, or the next
 * time you leave a screen where you could be typing, recording or live (creating a post, a chat, a call, a live stream).
 */
const BUSY = /^\/app\/(create|reels\/new|memories\/new|messages\/.+|live\/.+|stage(\/.*)?|onboarding)\/?$/
let pending = false
let checking = false
let last = 0

async function deployed(): Promise<string | null> {
  try {
    const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!r.ok) return null
    const j = (await r.json()) as { build?: unknown }
    return typeof j.build === 'string' ? j.build : null
  } catch { return null }
}

const busy = () => BUSY.test(window.location.pathname)
  || Boolean(document.querySelector('.pub-row.running, [role="dialog"][aria-modal="true"], .lv, .stg'))
  || [...document.querySelectorAll('video, audio')].some(m => !(m as HTMLMediaElement).paused && !(m as HTMLMediaElement).muted)

function reloadWhenFree() {
  if (!pending) return
  if (busy() || document.visibilityState === 'hidden') return
  window.location.reload()
}

/** `now`: the page just came back to the front, so reloading now interrupts nothing. Otherwise (the half-hourly check) the
 *  reload waits for the next change of screen or the next return to the app. */
export async function checkForUpdate(now: boolean, force = false) {
  if (checking || (!force && Date.now() - last < 60_000)) return
  checking = true; last = Date.now()
  try {
    const b = await deployed()
    if (b && b !== __BUILD_ID__) { pending = true; if (now) reloadWhenFree() }
  } finally { checking = false }
}

/** Starts the checks (once). Skipped on a development server, which has no /version.json. */
export function startUpdateChecks() {
  if (import.meta.env.DEV || typeof window === 'undefined') return
  const onFront = () => { if (document.visibilityState === 'visible') { if (pending) reloadWhenFree(); else void checkForUpdate(true) } }
  document.addEventListener('visibilitychange', onFront)
  window.addEventListener('focus', onFront)
  window.addEventListener('popstate', () => setTimeout(reloadWhenFree, 0))
  // In-app navigation (history.pushState) is when a "busy" screen is left.
  const push = history.pushState.bind(history)
  history.pushState = (...a: Parameters<History['pushState']>) => { push(...a); setTimeout(reloadWhenFree, 0) }
  window.setInterval(() => void checkForUpdate(false), 30 * 60_000)
  if (isNative) void import('@capacitor/app').then(({ App }) => App.addListener('resume', () => void checkForUpdate(true, true))).catch(() => {})
  // Back online after being offline: whatever was deployed meanwhile is picked up now.
  window.addEventListener('online', () => void checkForUpdate(true, true))
  setTimeout(() => void checkForUpdate(false, true), 15_000)
}

/**
 * A page left open across a deploy still points at the previous build's code files, which the new deploy no longer has, so
 * opening a screen that was not loaded yet fails ("Failed to fetch dynamically imported module"). Vite reports that as
 * vite:preloadError: load the new build instead (at most once a minute, so a real outage cannot cause a reload loop).
 */
export function recoverFromStaleCode() {
  if (typeof window === 'undefined') return
  window.addEventListener('vite:preloadError', e => {
    let lastTry = 0
    try { lastTry = Number(sessionStorage.getItem('vybe:stale-reload') ?? 0) } catch { /* private mode */ }
    if (Date.now() - lastTry < 60_000) return
    try { sessionStorage.setItem('vybe:stale-reload', String(Date.now())) } catch { /* private mode */ }
    e.preventDefault()
    window.location.reload()
  })
}

/* ---------------------------------------------------------------- the installed app's native layer */
export const APK_URL = 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-latest/vybe.apk'
export interface NativeInfo { version: string; build: string; shell: number; needed: boolean }
/**
 * Web changes reach the app by themselves. Only a change to the app's native layer (permissions, plugins, icons) needs a new
 * APK: the installed app's version is 0.<shell>.<build>, and when its shell is older than the newest one (native-shell.json)
 * it is asked to install the update. Null outside the app.
 */
export async function nativeInfo(): Promise<NativeInfo | null> {
  if (!isNative) return null
  try {
    const { App } = await import('@capacitor/app')
    const i = await App.getInfo()
    const m = /^\d+\.(\d+)\./.exec(i.version)
    const shell = m ? Number(m[1]) : 0
    return { version: i.version, build: i.build, shell, needed: shell < __NATIVE_SHELL__ }
  } catch { return null }
}
