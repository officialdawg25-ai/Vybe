// VYBE App Centre in a real browser: every status comes from a real (mocked) answer, a failed check is never "up to date",
// and in a simulated Android app the right next step is offered (restart, browser download, in-app verified install).
// Run against a mock build (see project notes):  CHROMIUM_PATH=... node scripts/app-centre-check.mjs
import { readFileSync } from 'node:fs'
import { launch, open } from './media-harness.mjs'

const SHOTS = process.env.SHOTS
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const shot = async (page, n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true }) }
const RUNNING = JSON.parse(readFileSync('dist/version.json', 'utf8')).build

const manifest = (o = {}) => ({
  schema: 1, platform: 'android', package: 'com.vybe.app', channel: 'production', version: '0.3.150', version_code: 150, shell: 3,
  min_supported_shell: 1, mandatory_reason: null, native_changes: 'App Centre: download and install a new VYBE app from inside the app.', commit: 'a'.repeat(40),
  published_at: '2026-12-12T05:00:00Z', signed: true, signer_sha256: 'b'.repeat(64),
  apk: { url: 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-0.3.150/vybe-0.3.150.apk', sha256: 'c'.repeat(64), size: 6_085_862 }, ...o,
})

/** A pretend Android app: Capacitor's bridge answered in the page. `plugin` adds the shell-3 AppUpdate plugin. */
const fakeAndroid = (cfg) => {
  window.androidBridge = { postMessage() {} }
  const listeners = {}
  window.__native = { calls: [] }
  const headers = [
    { name: 'App', methods: [{ name: 'getInfo', rtype: 'promise' }, { name: 'addListener', rtype: 'callback' }, { name: 'removeAllListeners', rtype: 'promise' }, { name: 'exitApp', rtype: 'promise' }] },
    { name: 'StatusBar', methods: [{ name: 'setStyle', rtype: 'promise' }] },
  ]
  if (cfg.plugin) headers.push({ name: 'AppUpdate', methods: ['info', 'download', 'cancel', 'install', 'removeListener'].map(name => ({ name, rtype: 'promise' })).concat([{ name: 'addListener', rtype: 'callback' }]) })
  window.Capacitor = {
    PluginHeaders: headers,
    nativeCallback(plugin, method, opts, cb) { if (method === 'addListener') (listeners[`${plugin}:${opts.eventName}`] ??= []).push(cb); return String(Math.random()) },
    async nativePromise(plugin, method, opts) {
      window.__native.calls.push(`${plugin}.${method}`)
      if (plugin === 'App' && method === 'getInfo') return { version: cfg.version, build: cfg.version.split('.')[2], id: 'com.vybe.app', name: 'VYBE' }
      if (plugin === 'AppUpdate' && method === 'info') return { packageName: 'com.vybe.app', versionName: cfg.version, versionCode: Number(cfg.version.split('.')[2]), signer: 'b'.repeat(64), canInstall: false, sdk: 34, osVersion: '14' }
      if (plugin === 'AppUpdate' && method === 'download') {
        for (const [r, t] of [[1_000_000, 6_085_862], [3_000_000, 6_085_862], [6_085_862, 6_085_862]]) { await new Promise(res => setTimeout(res, 250)); for (const cb of listeners['AppUpdate:progress'] ?? []) cb({ received: r, total: t }) }
        window.__native.downloaded = opts
        return { verified: true, bytes: 6_085_862 }
      }
      if (plugin === 'AppUpdate' && method === 'install') return { needsPermission: true }
      return {}
    },
  }
}

const routes = (o) => async ctx => {
  await ctx.route('**/version.json*', async r => { if (o.delay) await new Promise(res => setTimeout(res, o.delay)); return o.version === 'fail' ? r.fulfill({ status: 500, body: 'no' }) : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ build: o.version ?? RUNNING, built_at: '2026-12-12T05:00:00Z', shell: 3 }) }) })
  await ctx.route('**/api/app/release', r => { (o.seen ??= []).push(1); return o.release === 'fail' ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }) : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ manifest: o.release ?? manifest(), fetched_at: new Date().toISOString(), stale: false }) }) })
}
const status = async page => { await page.locator('.ac-state:not(.checking)').waitFor({ timeout: 8000 }).catch(() => {}); return (await page.locator('.ac-state b').innerText().catch(() => '')).trim() }

const browser = await launch()

// 1. website, newest build
let t = await open(browser, '/download', { routes: routes({ delay: 700 }) })
check('website: a successful check with the same build says Up to date', await status(t.page) === 'Up to date')
check('the App Centre identity and introduction are shown', await t.page.getByRole('heading', { name: 'VYBE App Centre' }).isVisible() && await t.page.getByText('Your VYBE, always evolving.').isVisible())
check('website still offers the Android download and browser install', await t.page.getByRole('link', { name: /Download for Android/ }).isVisible())
check('the three newest release notes are listed with the newest open', await t.page.locator('.ac-note').count() === 3 && await t.page.locator('.ac-note[open]').count() === 1)
await t.page.getByRole('button', { name: /See all \d+ updates/ }).click()
check('See all lists every release note', await t.page.locator('.ac-note').count() >= 5)
await shot(t.page, 'appcentre-web')
// repeated taps while checking send one request
let versionHits = 0
t.page.on('request', r => { if (r.url().includes('/version.json')) versionHits++ })
const btn = t.page.getByRole('button', { name: /Check for updates/ })
await btn.click(); await t.page.waitForTimeout(100); await btn.click({ timeout: 300, force: true }).catch(() => {}); await t.page.waitForTimeout(1200)
check('tapping Check for updates again while it runs does not send a second check', versionHits === 1, String(versionHits))
check('no page errors', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// 2. website, a newer build deployed
t = await open(browser, '/download', { routes: routes({ version: 'newer-build' }) })
check('a newer deployed build means Update ready with Restart, no download', await status(t.page) === 'Update ready' && await t.page.getByRole('button', { name: 'Restart VYBE' }).isVisible())
await t.ctx.close()

// 3. the check fails
t = await open(browser, '/download', { routes: routes({ version: 'fail' }) })
check('a failed check says it couldn’t check, never Up to date', await status(t.page) === 'Couldn’t check for updates' && await t.page.getByText('Up to date').count() === 0)
await shot(t.page, 'appcentre-failed')
await t.ctx.close()

// 4. offline (no mocked routes: a route would still answer while the page is offline)
t = await open(browser, '/download', {})
await status(t.page); await t.ctx.setOffline(true)
await t.page.getByRole('button', { name: /Check for updates/ }).click(); await t.page.waitForTimeout(600)
check('offline: says so and that the version was not verified', await status(t.page) === 'You’re offline')
await t.ctx.close()

// 5. Android app 0.2.103 (no in-app installer), newest app has shell 3
t = await open(browser, '/download', { init: `(${fakeAndroid})(${JSON.stringify({ version: '0.2.103' })})`, routes: routes({}) })
check('Android 0.2.103: a newer native layer is offered as a new app, with why', await status(t.page) === 'New app available' && await t.page.getByText(/What changes: App Centre/).isVisible())
const dl = t.page.getByRole('link', { name: 'Download new VYBE app' })
check('an old app gets the versioned download from VYBE releases (opens in the browser)', (await dl.getAttribute('href')) === manifest().apk.url && await t.page.getByText(/too old to install updates by itself/).isVisible())
check('installed and latest versions are shown', await t.page.getByText('0.2.103 (build 103)').isVisible() && await t.page.getByText('0.3.150', { exact: true }).first().isVisible())
await shot(t.page, 'appcentre-android-old')
await t.ctx.close()

// 6. Android 0.3.150, a newer build with the same shell: no download
t = await open(browser, '/download', { init: `(${fakeAndroid})(${JSON.stringify({ version: '0.3.150', plugin: true })})`, routes: routes({ release: manifest({ version: '0.3.160', version_code: 160, apk: { ...manifest().apk, url: 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-0.3.160/vybe-0.3.160.apk' } }) }) })
check('same native layer, newer build: Up to date, no download offered', await status(t.page) === 'Up to date' && await t.page.getByRole('link', { name: 'Download new VYBE app' }).count() === 0 && await t.page.getByRole('button', { name: 'Download new VYBE app' }).count() === 0)
await t.ctx.close()

// 7a. Android 0.4.157: has the installer, but shells 3-4 read the version number wrongly and refuse every download, so
// they get the browser download instead of a button that can only fail.
const m5 = manifest({ version: '0.5.160', version_code: 160, shell: 5, native_changes: 'The App Centre installer works.', apk: { ...manifest().apk, url: 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-0.5.160/vybe-0.5.160.apk' } })
t = await open(browser, '/download', { init: `(${fakeAndroid})(${JSON.stringify({ version: '0.4.157', plugin: true })})`, routes: routes({ release: m5 }) })
check('shell 4 app (faulty installer): offered the browser download, not the in-app button', await status(t.page) === 'New app available' && (await t.page.getByRole('link', { name: 'Download new VYBE app' }).getAttribute('href')) === m5.apk.url && await t.page.getByRole('button', { name: 'Download new VYBE app' }).count() === 0 && await t.page.getByText(/installer has a fault, fixed in this update/).isVisible())
await t.ctx.close()

// 7. Android 0.5.150 with the working installer, newest has shell 6: verified in-app install
const m4 = manifest({ version: '0.6.170', version_code: 170, shell: 6, native_changes: 'Something native.', apk: { ...manifest().apk, url: 'https://github.com/officialdawg25-ai/Vybe/releases/download/android-0.6.170/vybe-0.6.170.apk' } })
t = await open(browser, '/download', { init: `(${fakeAndroid})(${JSON.stringify({ version: '0.5.150', plugin: true })})`, routes: routes({ release: m4 }) })
check('shell 5 app: the update downloads inside the app', await status(t.page) === 'New app available' && await t.page.getByRole('button', { name: 'Download new VYBE app' }).isVisible())
await t.page.getByRole('button', { name: 'Download new VYBE app' }).click()
await t.page.waitForTimeout(400)
const prog = await t.page.getByRole('progressbar', { name: 'Downloading the new app' }).getAttribute('aria-valuenow').catch(() => null)
check('download progress is the real bytes reported by the app', prog !== null && Number(prog) > 0 && Number(prog) < 100, String(prog))
await shot(t.page, 'appcentre-downloading')
await t.page.getByText(/Downloaded and verified/).waitFor({ timeout: 4000 }).catch(() => {})
const sent = await t.page.evaluate(() => window.__native.downloaded)
check('the app is asked to verify against the release’s checksum and version code', sent?.sha256 === m4.apk.sha256 && sent?.versionCode === 170 && sent?.url === m4.apk.url, JSON.stringify(sent))
check('after verification it offers Install', await t.page.getByText(/Downloaded and verified/).isVisible() && await t.page.getByRole('button', { name: 'Install' }).isVisible())
await t.page.getByRole('button', { name: 'Install' }).click(); await t.page.waitForTimeout(200)
check('when Android needs permission, it explains instead of claiming success', await t.page.getByText(/Allow from this source/).isVisible())
await shot(t.page, 'appcentre-permission')
await t.page.locator('.ac-more summary', { hasText: 'App information' }).click()
check('app information shows only the version and last check, with technical lines behind Copy', await t.page.getByText('Shell 5').count() === 0 && await t.page.getByText('Native runtime').count() === 0 && await t.page.getByRole('button', { name: 'Copy details for support' }).isVisible() && !(await t.page.content()).includes('sb-mock-auth-token'))
await t.ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
await t.page.getByRole('button', { name: 'Copy details for support' }).click(); await t.page.waitForTimeout(200)
const copied = await t.page.evaluate(() => navigator.clipboard.readText()).catch(() => '')
check('the copied support details include the shell and signing match, nothing secret', /shell 5/.test(copied) && /Signing matches/.test(copied) && !copied.includes('sb-mock'), copied.replace(/\n/g, ' | '))
await shot(t.page, 'appcentre-info')
check('no page errors in the simulated app', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// 8. below the minimum supported
t = await open(browser, '/download', { init: `(${fakeAndroid})(${JSON.stringify({ version: '0.2.103' })})`, routes: routes({ release: manifest({ min_supported_shell: 3, mandatory_reason: 'A security fix in the app itself.' }) }) })
check('below the minimum: App update required, with the verified reason', await status(t.page) === 'App update required' && await t.page.getByText('A security fix in the app itself.').isVisible())
await t.ctx.close()

// 9. release service down inside the app
t = await open(browser, '/download', { init: `(${fakeAndroid})(${JSON.stringify({ version: '0.3.150', plugin: true })})`, routes: routes({ release: 'fail' }) })
check('Android: release service down means Couldn’t check, not Up to date', await status(t.page) === 'Couldn’t check for updates' && await t.page.getByText('Couldn’t verify').count() >= 1)
await t.ctx.close()

// 10. report a problem and the legal links
t = await open(browser, '/download', { routes: routes({}), tables: { app_problem_reports: [{ id: 'abcdef12-0000-4000-8000-000000000001' }] } })
await status(t.page)
await t.page.getByRole('button', { name: 'Report a problem' }).click()
check('report a problem shows exactly which app details are attached', await t.page.getByText(/^Sent: platform web/).isVisible())
await t.page.getByLabel('Describe it').fill('The feed froze after a minute')
await t.page.getByRole('button', { name: 'Send' }).click(); await t.page.waitForTimeout(400)
const w = (t.seen.writes ?? []).find(x => x.table === 'app_problem_reports')
check('the report is stored with only the listed details, no tokens', w?.body?.body === 'The feed froze after a minute' && w.body.diagnostics?.platform === 'web' && !JSON.stringify(w.body).match(/token|email|access/i), JSON.stringify(w))
check('it confirms, and says where the answer will be', await t.page.getByText(/under Your requests/).isVisible())
await shot(t.page, 'appcentre-report')
await t.page.getByRole('button', { name: 'Done' }).click()
await t.page.getByRole('link', { name: 'Terms of Service' }).click(); await t.page.waitForTimeout(300)
check('Terms of Service opens the real terms page', new URL(t.page.url()).pathname === '/terms')
await t.ctx.close()

// 11. a narrow phone and large text
t = await open(browser, '/download', { routes: routes({}), viewport: { width: 320, height: 640 } })
await status(t.page)
await t.page.addStyleTag({ content: 'html { font-size: 130% !important }' })
const over = await t.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
check('small screen with large text: nothing runs off the side', !over)
await shot(t.page, 'appcentre-small')
await t.ctx.close()

await browser.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
