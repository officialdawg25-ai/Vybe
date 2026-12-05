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
  setTimeout(() => void checkForUpdate(false, true), 15_000)
}
