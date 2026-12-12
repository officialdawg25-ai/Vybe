// The installed Android app's native layer, and when it changes.
//
// The app shows the live site, so web changes reach every installed app without a reinstall. Only a change to the
// native layer (android/ project files, capacitor.config.ts, the Capacitor packages that run inside the app) needs a new
// APK. native-shell.json carries the shell number (part of the app's version: 0.<shell>.<build>) and a fingerprint of
// those files. Installed apps with an older shell are told a new app is recommended (see src/lib/appUpdate.ts).
//
//   node scripts/native-shell.mjs           check: fails when the native files changed but the shell was not bumped
//   node scripts/native-shell.mjs --bump    bumps the shell and records the new fingerprint (commit the result)
//   node scripts/native-shell.mjs --print   prints the current fingerprint
//
// Before this check existed, three releases changed native code without a bump, so the app said "latest" to phones that
// lacked those changes. The check runs on every pull request (checks.yml).
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = new URL('../native-shell.json', import.meta.url)
const NATIVE_PACKAGES = ['@capacitor/android', '@capacitor/app', '@capacitor/core', '@capacitor/push-notifications', '@capacitor/status-bar']

export function fingerprint(root = process.cwd()) {
  const files = execFileSync('git', ['ls-files', '--', 'android', 'capacitor.config.ts'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean)
    .filter(f => !f.endsWith('.gitignore') && !f.includes('/androidTest/') && !f.includes('/src/test/'))
    .sort()
  const h = createHash('sha256')
  for (const f of files) {
    h.update(`${f}\0`)
    h.update(readFileSync(`${root}/${f}`).toString('binary').replace(/\r\n/g, '\n'))
    h.update('\0')
  }
  const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'))
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  h.update(JSON.stringify(NATIVE_PACKAGES.map(n => [n, deps[n] ?? null])))
  return h.digest('hex').slice(0, 32)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = JSON.parse(readFileSync(FILE, 'utf8'))
  const now = fingerprint()
  const arg = process.argv[2]
  if (arg === '--print') { console.log(now); process.exit(0) }
  if (arg === '--bump') {
    if (cfg.fingerprint === now) { console.log(`Native files unchanged (shell ${cfg.shell}); nothing to bump.`); process.exit(0) }
    cfg.shell += 1; cfg.fingerprint = now
    writeFileSync(FILE, `${JSON.stringify(cfg, null, 2)}\n`)
    console.log(`Shell bumped to ${cfg.shell}. Add a line for it to native_changes in native-shell.json, then commit.`)
    process.exit(0)
  }
  if (cfg.fingerprint !== now) {
    console.error(`The app's native files changed but native-shell.json was not bumped (shell ${cfg.shell}).`)
    console.error('Installed apps would be told they are up to date without these changes. Run: node scripts/native-shell.mjs --bump')
    process.exit(1)
  }
  if (!Number.isInteger(cfg.min_supported) || cfg.min_supported < 1 || cfg.min_supported > cfg.shell) {
    console.error('native-shell.json: min_supported must be a whole number from 1 to the current shell.'); process.exit(1)
  }
  if (cfg.min_supported > 1 && !cfg.min_supported_reason) {
    console.error('native-shell.json: a minimum supported shell above 1 needs min_supported_reason (shown to the people it blocks).'); process.exit(1)
  }
  console.log(`Native shell ${cfg.shell} matches the native files (minimum supported ${cfg.min_supported}).`)
}
