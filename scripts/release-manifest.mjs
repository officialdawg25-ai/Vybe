// Writes release.json for an Android build (run by android.yml after the APK is built and checked), and validates it with
// the same rules the app and the Worker use (src/lib/releaseManifest.ts). Fails the build rather than publish a manifest
// the App Centre would reject.
//
//   node --experimental-strip-types scripts/release-manifest.mjs --apk out/vybe-0.3.150.apk --version 0.3.150 --code 150 \
//     --tag android-0.3.150 --commit <sha> --signed true --cert <sha256 hex or empty>
//   node --experimental-strip-types scripts/release-manifest.mjs --self-test
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { MANIFEST_SCHEMA, PACKAGE_ID, RELEASE_URL_PREFIX, manifestProblem } from '../src/lib/releaseManifest.ts'

const shellCfg = JSON.parse(readFileSync(new URL('../native-shell.json', import.meta.url), 'utf8'))

export function build({ apk, version, code, commit, signed, cert, now = new Date().toISOString(), sha256, size }) {
  const shell = Number(version.split('.')[1])
  const min = shellCfg.min_supported ?? 1
  return {
    schema: MANIFEST_SCHEMA, platform: 'android', package: PACKAGE_ID, channel: 'production',
    version, version_code: Number(code), shell,
    min_supported_shell: min, mandatory_reason: min > 1 ? shellCfg.min_supported_reason : null,
    native_changes: shellCfg.native_changes?.[String(shell)] ?? null,
    commit, published_at: now, signed, signer_sha256: signed ? cert.replace(/:/g, '').toLowerCase() : null,
    apk: { url: `${RELEASE_URL_PREFIX}${version}/${basename(apk)}`, sha256, size },
  }
}

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]?.startsWith('--') ? 'true' : all[i + 1] ?? 'true']] : a), []))

if (args['self-test']) {
  const good = build({ apk: 'out/vybe-0.3.150.apk', version: '0.3.150', code: '150', commit: 'a'.repeat(40), signed: true, cert: 'AB'.repeat(32), sha256: 'c'.repeat(64), size: 6_000_000 })
  const cases = [
    [good, null],
    [{ ...good, apk: { ...good.apk, url: 'https://evil.example/vybe.apk' } }, 'apk not from VYBE releases'],
    [{ ...good, package: 'com.other.app' }, 'wrong app or channel'],
    [{ ...good, version_code: 151 }, 'bad version code'],
    [{ ...good, min_supported_shell: 3, mandatory_reason: null }, 'a required update needs a reason'],
    [{ ...good, signer_sha256: null }, 'bad signer'],
  ]
  for (const [m, want] of cases) {
    const got = manifestProblem(m)
    if (got !== want) { console.error(`self-test: expected ${want}, got ${got}`); process.exit(1) }
  }
  console.log(`release manifest self-test passed (${cases.length} cases); this shell's notes: ${good.native_changes ?? 'none'}`)
  process.exit(0)
}

const bytes = readFileSync(args.apk)
const m = build({ apk: args.apk, version: args.version, code: args.code, commit: args.commit, signed: args.signed === 'true', cert: args.cert ?? '',
  sha256: createHash('sha256').update(bytes).digest('hex'), size: statSync(args.apk).size })
const problem = manifestProblem(m)
if (problem) { console.error(`release.json would be rejected: ${problem}`); process.exit(1) }
process.stdout.write(`${JSON.stringify(m, null, 2)}\n`)
