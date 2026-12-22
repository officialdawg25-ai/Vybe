// Android push in a simulated app (Capacitor's bridge answered in the page, Firebase faked): a phone that already allows
// notifications is registered by itself, a phone switched off stays off, the reminder comes back after "Not now" only
// later, a failed registration says why in Settings, the test button reports the server's real answer, and a push that
// arrives while VYBE is open is shown.
// Run against a mock build (see project notes):  CHROMIUM_PATH=... node scripts/push-check.mjs
import { launch, open } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const SHOTS = process.env.SHOTS
const shot = async (page, n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${n}.png` }) }
const TOKEN = 'fcm-token-for-this-test-phone-0123456789'

/** cfg.permission: what Android says ('granted' | 'prompt' | 'denied'); cfg.fail: Firebase refuses with this code. */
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
const app = (cfg) => `(${fakeAndroid})(${JSON.stringify({ token: TOKEN, ...cfg })})`
const registered = t => t.seen.rpc.filter(r => r.fn === 'push_register')
const wait = ms => new Promise(r => setTimeout(r, ms))

const browser = await launch()

// 1. Android already allows VYBE's notifications (Android 12 and older, or allowed before): registered without asking.
let t = await open(browser, '/app', { init: app({ permission: 'granted' }) })
await wait(3500)
const reg = registered(t)
check('a phone that already allows notifications is registered by itself', reg.length >= 1 && reg[0].args?.p_token === TOKEN && reg[0].args?.p_platform === 'android', JSON.stringify(reg))
check('it records the installed app version with the phone', reg[0]?.args?.p_app_version === '0.5.160')
check('no reminder card when push is already on', await t.page.getByText('Get notifications').count() === 0)
// 2. a push arriving while VYBE is open is shown in the app (Android does not put it in the panel then)
await t.page.evaluate(() => window.__native.fire('pushNotificationReceived', { title: 'VYBE', body: 'Thandi sent you a friend request', data: { route: '/app/notifications' } }))
check('a push that arrives while VYBE is open is shown', await t.page.getByText('Thandi sent you a friend request').first().isVisible({ timeout: 2000 }).catch(() => false))
await shot(t.page, 'push-foreground')
// 3. tapping a push opens where it points
await t.page.evaluate(() => window.__native.fire('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { route: '/app/notifications' } } }))
await t.page.waitForURL(/\/app\/notifications/, { timeout: 4000 }).catch(() => {})
check('tapping a push opens its screen', new URL(t.page.url()).pathname === '/app/notifications', t.page.url())
check('no page errors (granted phone)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// 4. switched off in Settings earlier: stays off, even though Android allows it
t = await open(browser, '/app', { init: app({ permission: 'granted' }), storage: { 'vybe:push': 'off' } })
await wait(3500)
check('a phone switched off in Settings is never registered by itself', registered(t).length === 0)
check('and the reminder does not ask again', await t.page.getByText('Get notifications').count() === 0)
await t.ctx.close()

// 5. Android 13+ has not been asked yet: the card asks; Turn on → Android's prompt → registered
t = await open(browser, '/app', { init: app({ permission: 'prompt', answer: 'granted' }) })
const card = t.page.getByText('Get notifications')
await card.waitFor({ timeout: 6000 }).catch(() => {})
check('a phone that has not been asked sees the reminder card', await card.isVisible())
check('it is not registered before the member says yes', registered(t).length === 0)
await shot(t.page, 'push-card')
check('the reminder floats above the bottom bar instead of pushing the page down', await t.page.locator('.pushp').evaluate(e => getComputedStyle(e).position === 'fixed' && e.getBoundingClientRect().bottom <= innerHeight - 60))
await t.page.goto(t.page.url().replace(/\/app.*$/, '/app/reels')); await t.page.waitForTimeout(3500)
check('it is shown on Home only, never over Reels, chats or Live', await t.page.getByText('Get notifications').count() === 0)
await t.page.goto(t.page.url().replace(/\/app.*$/, '/app')); await t.page.getByText('Get notifications').waitFor({ timeout: 6000 }).catch(() => {})
await t.page.getByRole('button', { name: 'Turn on' }).click()
await wait(800)
check('Turn on asks Android, then registers the phone', (await t.page.evaluate(() => window.__native.calls)).includes('PushNotifications.requestPermissions') && registered(t).length === 1)
await t.ctx.close()

// 6. "Not now" puts it off for a few days, not for good
t = await open(browser, '/app', { init: app({ permission: 'prompt' }) })
await t.page.getByText('Get notifications').waitFor({ timeout: 6000 }).catch(() => {})
await t.page.getByRole('button', { name: 'Not now' }).click()
const snoozed = Number(await t.page.evaluate(() => localStorage.getItem('vybe:push-asked')))
check('Not now remembers when it was put off', snoozed > Date.now() - 60_000)
await t.ctx.close()
t = await open(browser, '/app', { init: app({ permission: 'prompt' }), storage: { 'vybe:push-asked': String(Date.now() - 4 * 864e5) } })
await t.page.getByText('Get notifications').waitFor({ timeout: 6000 }).catch(() => {})
check('after a few days the reminder comes back (it used to hide for good)', await t.page.getByText('Get notifications').isVisible())
await t.ctx.close()
t = await open(browser, '/app', { init: app({ permission: 'prompt' }), storage: { 'vybe:push-asked': String(Date.now() - 3600_000) } })
await wait(3500)
check('within those days it stays quiet', await t.page.getByText('Get notifications').count() === 0)
await t.ctx.close()

// 7. Firebase refuses to register the phone: Settings says exactly why instead of staying silent
t = await open(browser, '/app/settings?s=notifications', { init: app({ permission: 'granted', fail: 'AUTHENTICATION_FAILED' }) })
await t.page.getByText(/Last attempt: Firebase didn’t register this phone \(AUTHENTICATION_FAILED\)/).waitFor({ timeout: 8000 }).catch(() => {})
check('a failed registration shows Firebase’s reason in Settings', await t.page.getByText(/Last attempt: Firebase didn’t register this phone \(AUTHENTICATION_FAILED\)/).isVisible())
check('and nothing is saved as registered', registered(t).length === 0)
await shot(t.page, 'push-error')
await t.ctx.close()

// 8. the test button: waits five seconds, then reports the server's real answer
t = await open(browser, '/app/settings?s=notifications', { init: app({ permission: 'granted' }), storage: { 'vybe:push': 'on' }, fn: { 'push-send': () => [{ phones: 1, sent: 1, removed: 0, codes: [] }] } })
const testBtn = t.page.getByRole('button', { name: 'Send a test notification' })
await testBtn.waitFor({ timeout: 8000 }).catch(() => {})
check('with push on, Settings offers a test notification', await testBtn.isVisible())
await testBtn.click()
check('it counts down so the member can leave VYBE first', await t.page.getByRole('button', { name: /Sending in \d/ }).isVisible())
await t.page.getByText(/Sent to your phone/).waitFor({ timeout: 9000 }).catch(() => {})
const call = (t.seen.fn ?? []).find(f => f.name === 'push-send')
check('the test asks the server to push to this member’s phones', call?.body?.test === true, JSON.stringify(call))
check('it reports what the server said', await t.page.getByText(/Sent to your phone\. Check the notification panel/).isVisible())
await shot(t.page, 'push-test')
await t.ctx.close()
t = await open(browser, '/app/settings?s=notifications', { init: app({ permission: 'granted' }), storage: { 'vybe:push': 'on' }, fn: { 'push-send': () => [{ phones: 0, sent: 0, codes: [] }] } })
await t.page.getByRole('button', { name: 'Send a test notification' }).click({ timeout: 8000 }).catch(() => {})
await t.page.getByText(/No phone is registered/).waitFor({ timeout: 9000 }).catch(() => {})
check('with no phone on the server, it says so instead of claiming success', await t.page.getByText(/No phone is registered for your account yet/).isVisible())
check('no page errors (settings)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall passed')
process.exit(failed ? 1 : 0)
