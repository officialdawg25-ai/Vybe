// The "new VYBE app" card inside an older Android app: small, opens the App Centre, Later keeps it away for a few days,
// and it is not shown on the App Centre itself. Run against a mock build: BASE_URL=... CHROMIUM_PATH=... node scripts/update-banner-check.mjs
import { launch, open } from './media-harness.mjs'
const fakeAndroid = (cfg) => {
  window.androidBridge = { postMessage() {} }
  const listeners = {}
  window.__native = { calls: [], fire: (event, data) => (listeners[`PushNotifications:${event}`] ?? []).forEach(cb => cb(data)) }
  const methods = (...names) => names.map(name => ({ name, rtype: 'promise' })).concat([{ name: 'addListener', rtype: 'callback' }])
  window.Capacitor = {
    PluginHeaders: [
      { name: 'App', methods: methods('getInfo', 'removeAllListeners', 'exitApp') },
      { name: 'StatusBar', methods: methods('setStyle') },
      { name: 'PushNotifications', methods: methods('checkPermissions', 'requestPermissions', 'register', 'unregister', 'removeListener', 'removeAllListeners', 'getDeliveredNotifications') },
    ],
    nativeCallback(plugin, method, opts, cb) { if (method === 'addListener') (listeners[`${plugin}:${opts.eventName}`] ??= []).push(cb); return String(Math.random()) },
    async nativePromise(plugin, method) {
      window.__native.calls.push(`${plugin}.${method}`)
      if (plugin === 'App' && method === 'getInfo') return { version: '0.5.160', build: '160', id: 'com.vybe.app', name: 'VYBE' }
      if (plugin === 'PushNotifications' && method === 'checkPermissions') return { receive: cfg.permission }
      if (plugin === 'PushNotifications' && method === 'requestPermissions') { cfg.permission = cfg.answer ?? 'granted'; return { receive: cfg.permission } }
      if (plugin === 'PushNotifications' && method === 'register') {
        setTimeout(() => cfg.fail ? window.__native.fire('registrationError', { error: cfg.fail }) : window.__native.fire('registration', { value: cfg.token }), 50)
        return {}
      }
      return {}
    },
  }
}

const app = cfg => `(${fakeAndroid})(${JSON.stringify({ token: 't', ...cfg })})`
const b = await launch(); let bad = 0
const ck = (n, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + n); if (!ok) bad++ }
let t = await open(b, '/app', { init: app({ permission: 'granted' }), storage: { 'vybe:push': 'off' } })
const card = t.page.getByRole('region', { name: 'App update' })
await card.waitFor({ timeout: 8000 }).catch(() => {})
ck('an older app sees the small update card', await card.isVisible() && (await card.innerText()).includes('New VYBE app'))
await t.page.screenshot({ path: (process.env.SHOTS ?? '/tmp') + '/banner.png' })
await card.getByRole('button', { name: 'Later' }).click()
await t.page.reload(); await t.page.waitForTimeout(2500)
ck('Later keeps it away after a reload (not just this session)', await t.page.getByRole('region', { name: 'App update' }).count() === 0)
await t.ctx.close()
t = await open(b, '/app', { init: app({ permission: 'granted' }), storage: { 'vybe:push': 'off', 'vybe:native-update-later': `7:${Date.now() - 4 * 864e5}` } })
await t.page.getByRole('region', { name: 'App update' }).waitFor({ timeout: 8000 }).catch(() => {})
ck('after a few days it comes back', await t.page.getByRole('region', { name: 'App update' }).isVisible())
await t.page.getByRole('link', { name: 'Update' }).click(); await t.page.waitForTimeout(800)
ck('Update opens the App Centre and the card goes away there', t.page.url().includes('/download') && await t.page.getByRole('region', { name: 'App update' }).count() === 0)
await t.ctx.close(); await b.close(); process.exit(bad ? 1 : 0)
