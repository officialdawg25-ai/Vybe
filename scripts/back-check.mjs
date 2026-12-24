// Android Back in a simulated app (Capacitor's bridge answered in the page): an open photo, the dock fan and a sheet close
// instead of VYBE closing; a screen opened directly goes up to its parent; only Home with nothing open leaves the app.
// Run: bash scripts/media-fixtures.sh <dir>; mock build; vite preview :4174; MEDIA_DIR=<dir> CHROMIUM_PATH=… node scripts/back-check.mjs
import { launch, open, post, AUTHOR } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const android = () => {
  window.androidBridge = { postMessage() {} }
  const listeners = {}
  window.__native = { exits: 0, back: canGoBack => (listeners['App:backButton'] ?? []).forEach(cb => cb({ canGoBack })) }
  const methods = (...names) => names.map(name => ({ name, rtype: 'promise' })).concat([{ name: 'addListener', rtype: 'callback' }])
  window.Capacitor = {
    PluginHeaders: [{ name: 'App', methods: methods('getInfo', 'exitApp') }, { name: 'StatusBar', methods: methods('setStyle') }],
    nativeCallback(plugin, method, opts, cb) { if (method === 'addListener') (listeners[`${plugin}:${opts.eventName}`] ??= []).push(cb); return String(Math.random()) },
    async nativePromise(plugin, method) { if (method === 'exitApp') window.__native.exits++; return plugin === 'App' ? { version: '0.5.160', build: '160' } : {} },
  }
}
const photo = post('cccccccc-0000-4000-8000-0000000000b1', { media: [{ path: `${AUTHOR}/square.jpg`, type: 'image' }] })
const w = { posts: [photo], init: `(${android})()` }
const back = async (t, can = true) => { await t.page.evaluate(c => window.__native.back(c), can); await t.page.waitForTimeout(500) }
const at = t => new URL(t.page.url()).pathname
const exits = t => t.page.evaluate(() => window.__native.exits)

const browser = await launch()
let t = await open(browser, '/app', w)
await t.page.waitForTimeout(2000)
await t.page.locator('.igp-slide img').first().click(); await t.page.waitForTimeout(700)
const viewer = t.page.getByRole('dialog', { name: 'Photo' })
check('a photo opens full screen over Home', await viewer.isVisible())
await back(t)
check('Back closes the photo', await viewer.count() === 0)
check('…and VYBE stays open on Home', await exits(t) === 0 && at(t) === '/app', `${await exits(t)} exits, ${at(t)}`)
await t.page.locator('.dock-v').click(); await t.page.waitForTimeout(400)
await back(t)
check('Back closes the dock fan', await t.page.locator('.dock-item').count() === 0 && await exits(t) === 0)
await back(t)
check('Back on Home with nothing open leaves the app', await exits(t) === 1)
check('no page errors', !t.errors.length, t.errors.join(' | '))
await t.ctx.close()

t = await open(browser, `/app/posts/${photo.id}`, w)
await t.page.waitForTimeout(2000)
await back(t, false)
check('a post opened from a link goes up to Home, not out of the app', at(t) === '/app' && await exits(t) === 0, `${at(t)} ${await exits(t)}`)
await t.ctx.close()
await browser.close()
console.log(failed ? `${failed} check(s) failed` : 'all back checks passed'); process.exit(failed ? 1 : 0)
