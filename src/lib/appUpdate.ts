import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { isNative } from './native'
import { manifestProblem, nativeVerdict, overall, webVerdict, type NativeVerdict, type ReleaseManifest, type Status, type WebVerdict } from './releaseManifest'

/**
 * Keeping the website and the Android app on the newest version by themselves.
 *
 * The Android app shows the live site, so a deploy reaches it the next time the page loads. A page that stays open (the app
 * kept in the background for days, a browser tab) would keep running the old code, so whenever it comes back to the front
 * (and every 30 minutes while open) it asks for /version.json, which every build writes. When the deployed build differs from
 * the one running, the page reloads itself, at a moment that loses nothing: right away if you are just browsing, or the next
 * time you leave a screen where you could be typing, recording or live (creating a post, a chat, a call, a live stream).
 */
// Screens where a reload could lose something: writing, recording, live, calls, paying, booking and scanning tickets.
const BUSY = /^\/app\/(create|reels\/new|memories\/new|messages\/.+|live\/.+|stage(\/.*)?|onboarding|book\/.+|book-artist\/.+|checkout\/.+|scan\/.+|bookings\/.+)\/?$/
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
  || Boolean(document.querySelector('.pub-row.running, [role="dialog"][aria-modal="true"], .lv, .stg, [data-update-hold]'))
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

/* ---------------------------------------------------------------- the App Centre's check (authoritative, never assumed) */
export interface CheckResult {
  at: number
  status: Status
  web: WebVerdict
  native: NativeVerdict | null                    // null outside the Android app
  manifest: ReleaseManifest | null
  manifestStale: boolean                         // served from the edge's last good copy because GitHub didn't answer
  deployed: { build: string; built_at: string | null } | null
}
interface Saved { lastCheckAt: number | null; lastSuccessAt: number | null; lastStatus: Status | null }
export interface UpdateState extends Saved { checking: boolean; result: CheckResult | null }

const SAVE_KEY = 'vybe:app-centre'
const load = (): Saved => { try { const j = JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null'); if (j && typeof j === 'object') return { lastCheckAt: j.lastCheckAt ?? null, lastSuccessAt: j.lastSuccessAt ?? null, lastStatus: j.lastStatus ?? null } } catch { /* private mode */ } return { lastCheckAt: null, lastSuccessAt: null, lastStatus: null } }
let state: UpdateState = { ...load(), checking: false, result: null }
const subs = new Set<() => void>()
const set = (p: Partial<UpdateState>) => { state = { ...state, ...p }; subs.forEach(f => f()) }
export const updateStore = { get: () => state, subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } } }

const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false

async function deployedInfo(): Promise<{ build: string; built_at: string | null } | null> {
  const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
  if (!r.ok) throw new Error(`version ${r.status}`)
  const j = (await r.json()) as { build?: unknown; built_at?: unknown }
  if (typeof j.build !== 'string') throw new Error('version shape')
  return { build: j.build, built_at: typeof j.built_at === 'string' ? j.built_at : null }
}

async function releaseInfo(): Promise<{ manifest: ReleaseManifest; stale: boolean }> {
  const r = await fetch('/api/app/release', { cache: 'no-cache', headers: { accept: 'application/json' } })
  if (!r.ok) throw new Error(`release ${r.status}`)
  const j = (await r.json()) as { manifest?: unknown; stale?: unknown }
  const problem = manifestProblem(j.manifest)
  if (problem) throw Object.assign(new Error(`release ${problem}`), { invalid: true })
  return { manifest: j.manifest as ReleaseManifest, stale: j.stale === true }
}

let inflight: Promise<CheckResult> | null = null
/**
 * One real check: what is deployed (version.json) and, in the Android app, the newest app release (/api/app/release).
 * Concurrent calls share one request. A failed request is a failed check ("couldn't verify"), never "up to date".
 */
export function runUpdateCheck(): Promise<CheckResult> {
  if (inflight) return inflight
  set({ checking: true })
  inflight = (async () => {
    const native = isNative ? await nativeInfo() : null
    const [d, m] = await Promise.allSettled([deployedInfo(), isNative ? releaseInfo() : Promise.resolve(null)])
    const why = offline() ? 'offline' as const : 'unavailable' as const
    const deployed = d.status === 'fulfilled' ? d.value : null
    const web = webVerdict(__BUILD_ID__, deployed?.build ?? null, why)
    const manifest = m.status === 'fulfilled' ? m.value?.manifest ?? null : null
    const nv = isNative ? nativeVerdict(native?.version ?? null, manifest, m.status === 'rejected' && (m.reason as { invalid?: boolean })?.invalid ? 'invalid' : why) : null
    const status = overall(nv, web)
    if (web.kind === 'ready') pending = true
    const at = Date.now()
    const result: CheckResult = { at, status, web, native: nv, manifest, manifestStale: m.status === 'fulfilled' && Boolean(m.value?.stale), deployed }
    const ok = status !== 'offline' && status !== 'unavailable'
    const saved: Saved = { lastCheckAt: at, lastSuccessAt: ok ? at : state.lastSuccessAt, lastStatus: status }
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(saved)) } catch { /* private mode */ }
    set({ ...saved, result, checking: false })
    return result
  })().finally(() => { inflight = null; if (state.checking) set({ checking: false }) })
  return inflight
}

/** Restart VYBE on the newest deployed build (the over-the-air update): asked for by the person, so it happens now. */
export const restartNow = () => window.location.reload()

/* ---------------------------------------------------------------- installing a new app (shell 3 and later) */
interface AppUpdateNative {
  info(): Promise<{ packageName: string; versionName: string; versionCode: number; signer: string; canInstall: boolean; sdk: number; osVersion: string }>
  download(o: { url: string; sha256: string; versionCode: number }): Promise<{ verified: boolean; bytes: number }>
  cancel(): Promise<void>
  install(o: { sha256: string; versionCode: number }): Promise<{ started?: boolean; needsPermission?: boolean }>
  addListener(e: 'progress', f: (p: { received: number; total: number }) => void): Promise<PluginListenerHandle>
}
const AppUpdate = registerPlugin<AppUpdateNative>('AppUpdate')
/**
 * The first shell whose installer works. Shells 3 and 4 have the installer but read the version number wrongly, so they
 * refuse every download ("This download isn't from VYBE's releases"): they download the new app in the browser instead.
 */
export const SELF_INSTALL_SHELL = 5
/** True when this kind of app has the installer plugin at all (shell 3+). Use canSelfInstall to know it works. */
export const inAppInstall = () => isNative && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AppUpdate')
/** True when this installed app can download, verify and open the installer itself. Older apps use the browser. */
export const canSelfInstall = (shell: number | null | undefined) => inAppInstall() && (shell ?? 0) >= SELF_INSTALL_SHELL
export async function nativeDetails() { return inAppInstall() ? AppUpdate.info().catch(() => null) : null }

/** Downloads the release's APK and has the app verify it (checksum, package, version, VYBE's signing key). */
export async function downloadUpdate(m: ReleaseManifest, onProgress: (received: number, total: number) => void) {
  const h = await AppUpdate.addListener('progress', p => onProgress(p.received, p.total))
  try { return await AppUpdate.download({ url: m.apk.url, sha256: m.apk.sha256, versionCode: m.version_code }) } finally { void h.remove() }
}
export const cancelDownload = () => AppUpdate.cancel()
export const installUpdate = (m: ReleaseManifest) => AppUpdate.install({ sha256: m.apk.sha256, versionCode: m.version_code })
