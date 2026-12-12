/**
 * VYBE release intelligence: the release manifest's schema, its validation, version comparison and the decision the
 * App Centre shows. Pure functions with no imports, shared by the app, the Worker (worker/index.ts, which serves the
 * manifest) and CI (scripts/release-manifest.mjs, which writes it), so all three apply exactly the same rules.
 *
 * Kinds of release, and what each needs on a phone:
 *   backend / database / configuration  nothing: the server changes, the installed app keeps working (additive changes)
 *   web (the app's screens and code)     a restart of VYBE: the Android app shows the live site, so this is the
 *                                        over-the-air path; it is picked up by itself at a safe moment
 *   native (android/ project, plugins)   a new APK, recommended: the shell number in native-shell.json goes up
 *   critical (security / compatibility)  a new APK, required: min_supported goes up, with a reason people are shown
 */

export const MANIFEST_SCHEMA = 1
export const PACKAGE_ID = 'com.vybe.app'
export const RELEASE_URL_PREFIX = 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-'

export interface ReleaseManifest {
  schema: 1
  platform: 'android'
  package: string
  channel: 'production'
  version: string                 // 0.<shell>.<build>
  version_code: number            // Android versionCode (the CI run number)
  shell: number                   // native runtime this APK carries
  min_supported_shell: number     // apps below this must update (a verified reason is in mandatory_reason)
  mandatory_reason: string | null
  native_changes: string | null   // what this shell changed, in words
  commit: string
  published_at: string            // ISO time the CI run wrote it
  signed: boolean                 // release-signed: installs over the previous app and keeps its data
  signer_sha256: string | null    // the signing certificate's SHA-256 (lowercase hex), when signed
  apk: { url: string; sha256: string; size: number }
}

const HEX64 = /^[0-9a-f]{64}$/
const VERSION = /^0\.(\d{1,4})\.(\d{1,9})$/

/** Null when the manifest is well formed and points only at VYBE's own release files; otherwise why not. */
export function manifestProblem(m: unknown): string | null {
  if (!m || typeof m !== 'object') return 'not an object'
  const x = m as Record<string, unknown>
  const apk = x.apk as Record<string, unknown> | undefined
  if (x.schema !== MANIFEST_SCHEMA) return 'unknown schema'
  if (x.platform !== 'android' || x.package !== PACKAGE_ID || x.channel !== 'production') return 'wrong app or channel'
  if (typeof x.version !== 'string' || !VERSION.test(x.version)) return 'bad version'
  const [, shell, build] = VERSION.exec(x.version)!
  if (!Number.isInteger(x.version_code) || (x.version_code as number) <= 0 || String(x.version_code) !== build) return 'bad version code'
  if (!Number.isInteger(x.shell) || x.shell !== Number(shell)) return 'bad shell'
  if (!Number.isInteger(x.min_supported_shell) || (x.min_supported_shell as number) < 1 || (x.min_supported_shell as number) > (x.shell as number)) return 'bad minimum'
  if ((x.min_supported_shell as number) > 1 && (typeof x.mandatory_reason !== 'string' || !x.mandatory_reason.trim())) return 'a required update needs a reason'
  if (x.mandatory_reason !== null && typeof x.mandatory_reason !== 'string') return 'bad reason'
  if (x.native_changes !== null && typeof x.native_changes !== 'string') return 'bad notes'
  if (typeof x.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(x.commit)) return 'bad commit'
  if (typeof x.published_at !== 'string' || Number.isNaN(Date.parse(x.published_at))) return 'bad date'
  if (typeof x.signed !== 'boolean') return 'bad signed'
  if (x.signed ? typeof x.signer_sha256 !== 'string' || !HEX64.test(x.signer_sha256) : x.signer_sha256 !== null) return 'bad signer'
  if (!apk || typeof apk.url !== 'string' || typeof apk.sha256 !== 'string' || !Number.isInteger(apk.size)) return 'bad apk'
  if (!apk.url.startsWith(`${RELEASE_URL_PREFIX}${x.version}/`) || apk.url.includes('..') || !apk.url.endsWith('.apk')) return 'apk not from VYBE releases'
  if (!HEX64.test(apk.sha256) || (apk.size as number) < 100_000 || (apk.size as number) > 200 * 1024 * 1024) return 'bad apk file'
  return null
}

/** Numeric, part by part: 0.2.110 is newer than 0.2.103 (and 0.10.0 newer than 0.9.9), never compared as text. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(n => Number.parseInt(n, 10) || 0), pb = b.split('.').map(n => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d) return d < 0 ? -1 : 1 }
  return 0
}

/** The shell an installed app carries, from its version name (0.<shell>.<build>); 0 when it can't be read. */
export function shellOf(version: string | null | undefined): number {
  const m = /^\d+\.(\d+)\./.exec(version ?? '')
  return m ? Number(m[1]) : 0
}

export type NativeVerdict =
  | { kind: 'current' }                                            // this app's native layer is the newest
  | { kind: 'recommended'; reason: string | null }                 // a newer native layer exists; the app keeps working
  | { kind: 'required'; reason: string }                           // below the minimum supported: must update
  | { kind: 'unknown'; why: 'offline' | 'unavailable' | 'invalid' } // couldn't be verified: never reported as current

/**
 * What the installed app's native layer needs, from the authoritative manifest. A newer build number with the same shell
 * carries no native changes (the screens come from the live site), so it is never offered: no needless APK downloads.
 */
export function nativeVerdict(installedVersion: string | null, m: ReleaseManifest | null, failure?: 'offline' | 'unavailable' | 'invalid'): NativeVerdict {
  if (!m) return { kind: 'unknown', why: failure ?? 'unavailable' }
  const shell = shellOf(installedVersion)
  if (shell < m.min_supported_shell) return { kind: 'required', reason: m.mandatory_reason ?? 'This version of the app is no longer supported.' }
  if (shell < m.shell) return { kind: 'recommended', reason: m.native_changes }
  return { kind: 'current' }
}

export type WebVerdict = { kind: 'current' } | { kind: 'ready'; build: string } | { kind: 'unknown'; why: 'offline' | 'unavailable' }
export function webVerdict(running: string, deployed: string | null, failure?: 'offline' | 'unavailable'): WebVerdict {
  if (!deployed) return { kind: 'unknown', why: failure ?? 'unavailable' }
  return deployed === running ? { kind: 'current' } : { kind: 'ready', build: deployed }
}

export type Status = 'up-to-date' | 'restart' | 'native-recommended' | 'native-required' | 'offline' | 'unavailable'
/**
 * One status for the App Centre. "Up to date" only when every check that applies succeeded and found nothing newer.
 * A required app update comes first; then a restart that would bring new screens; then a recommended app update.
 */
export function overall(native: NativeVerdict | null, web: WebVerdict): Status {
  if (native?.kind === 'required') return 'native-required'
  if (web.kind === 'ready') return 'restart'
  if (native?.kind === 'recommended') return 'native-recommended'
  const failed = [web, native].filter((v): v is Extract<NativeVerdict | WebVerdict, { kind: 'unknown' }> => v?.kind === 'unknown')
  if (failed.length) return failed.every(f => f.why === 'offline') ? 'offline' : 'unavailable'
  return 'up-to-date'
}
