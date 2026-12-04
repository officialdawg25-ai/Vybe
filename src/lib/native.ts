import { Capacitor } from '@capacitor/core'

/** True inside the Android app (Capacitor). The web build behaves exactly as before. */
export const isNative = Capacitor.isNativePlatform()

/** The public web address of VYBE. Inside the app the page itself is served from https://localhost, so anything shared with
 *  other people (post, profile and event links) or sent by email (sign-up and reset links) must use the real website instead. */
export const PUBLIC_ORIGIN = isNative ? (import.meta.env.VITE_PUBLIC_ORIGIN as string | undefined) ?? 'https://vybe.officialdawg25.workers.dev' : typeof window === 'undefined' ? '' : window.location.origin

/** App-only behaviour: Android back button follows in-app history (and leaves the app from the home screen), the status bar
 *  matches the theme, and links to other websites open in the phone's browser instead of replacing the app. */
export async function initNative() {
  if (!isNative) return
  document.documentElement.classList.add('native')
  const [{ App }, { StatusBar, Style }] = await Promise.all([import('@capacitor/app'), import('@capacitor/status-bar')])
  void App.addListener('backButton', ({ canGoBack }) => {
    const root = ['/', '/app', '/app/', '/signin'].includes(window.location.pathname)
    if (canGoBack && !root) window.history.back(); else void App.exitApp()
  })
  const dark = () => window.matchMedia('(prefers-color-scheme: dark)').matches || document.documentElement.dataset.theme === 'dark'
  const paint = () => { void StatusBar.setStyle({ style: dark() ? Style.Dark : Style.Light }).catch(() => {}) }
  paint()
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint)
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  document.addEventListener('click', e => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a) return
    let url: URL
    try { url = new URL(a.href, window.location.href) } catch { return }
    if (url.origin === window.location.origin || !/^https?:$/.test(url.protocol)) return
    e.preventDefault()
    // Navigating the web view to another site makes Capacitor hand it to the system browser.
    window.location.href = url.toString()
  }, true)
}
