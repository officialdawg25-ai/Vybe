import { Capacitor } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { isNative } from './native'
import { supabase } from './supabase'

/**
 * Android push (migration 63). Push is switched on per phone in Settings; the phone's FCM token is registered for the
 * signed-in member through push_register and switched off again on sign-out or when push is turned off. What to send and
 * to whom stays in the database (notify() → push_outbox → push-send). On the web, and in app installs older than the
 * shell that carries the plugin, push is simply not offered.
 */
const FLAG = 'vybe:push'          // 'on' | 'off' (the member switched it off: never turned on by itself) | unset
const ERR = 'vybe:push-error'     // why the last attempt to register this phone failed, shown in Settings
const read = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const write = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* private mode */ } if (k === ERR) errWatch.forEach(f => f()) }
const errWatch = new Set<() => void>()
/** Calls `f` whenever the last registration result changes (Settings shows it as it happens). Returns the unsubscribe. */
export const onPushError = (f: () => void) => { errWatch.add(f); return () => { errWatch.delete(f) } }
const flag = { get: () => read(FLAG) === 'on', off: () => read(FLAG) === 'off', set: (on: boolean) => write(FLAG, on ? 'on' : 'off') }
/** The reason the last registration failed (Firebase's own code where there is one), or null once it worked. */
export const lastPushError = () => read(ERR)

let token: string | null = null
/**
 * The plugin, wrapped in an object. A Capacitor plugin is a proxy that answers every property, `then` included, so a
 * promise that resolves to the plugin itself asks the phone for "PushNotifications.then()" and fails. That made every
 * push call fail in the Android app: push looked unsupported, the switch and the card never showed, and no phone ever
 * registered. Never return the bare plugin from a promise or an async function.
 */
const plugin = () => import('@capacitor/push-notifications').then(m => ({ P: m.PushNotifications }))

export const pushSupported = () => isNative && Capacitor.isPluginAvailable('PushNotifications')
export const pushWanted = () => pushSupported() && flag.get()

export type PushState = 'unsupported' | 'update' | 'off' | 'on' | 'blocked'
/** The installed Android app is older than the one that carries push (the web code updates itself; the app shell does not). */
export const pushNeedsUpdate = () => isNative && !Capacitor.isPluginAvailable('PushNotifications')
export async function pushState(): Promise<PushState> {
  if (pushNeedsUpdate()) return 'update'
  if (!pushSupported()) return 'unsupported'
  try {
    const p = await (await plugin()).P.checkPermissions()
    if (p.receive === 'denied') return 'blocked'
    return flag.get() && p.receive === 'granted' ? 'on' : 'off'
  } catch { return 'unsupported' }
}

/** Asks Android for the token and records it for this member. Resolves once the database has it. */
async function register(): Promise<void> {
  const { P } = await plugin()
  const version = await import('@capacitor/app').then(m => m.App.getInfo()).then(i => i.version).catch(() => null)
  const got = new Promise<string>((resolve, reject) => {
    const hs: Promise<PluginListenerHandle>[] = []
    const done = () => hs.forEach(h => void h.then(x => x.remove()))
    hs.push(P.addListener('registration', t => { done(); resolve(t.value) }))
    hs.push(P.addListener('registrationError', e => { done(); reject(new Error(`Firebase didn’t register this phone (${e.error || 'no reason given'}).`)) }))
    setTimeout(() => { done(); reject(new Error('The phone did not answer. Check your connection and try again.')) }, 20000)
  })
  try {
    await P.register()
    const t = await got
    const { error } = await supabase.rpc('push_register', { p_token: t, p_platform: 'android', p_app_version: version })
    if (error) throw new Error(`VYBE couldn’t save this phone for notifications (${error.code || error.message}). Try again.`)
    token = t
    write(ERR, null)
  } catch (e) {
    write(ERR, `${(e as Error).message} · ${new Date().toLocaleString()}`)
    throw e
  }
}

/** Sends one test push to this member's phones; the server reports exactly what Firebase answered. */
export interface PushTest { phones: number; sent: number; removed?: number; codes: string[] }
export async function sendTestPush(): Promise<PushTest> {
  const { callFunction } = await import('./functions')
  return callFunction<PushTest>('push-send', { test: true })
}
/** Plain words for a test result. */
export function describeTest(r: PushTest): string {
  if (!r.phones) return 'No phone is registered for your account yet. Turn on push notifications on your phone first.'
  if (r.sent) return `Sent to ${r.sent === 1 ? 'your phone' : `${r.sent} phones`}. Check the notification panel${r.sent < r.phones ? ` (${r.phones - r.sent} other phone${r.phones - r.sent === 1 ? '' : 's'} didn’t take it: ${r.codes.join(', ')})` : ''}.`
  if (r.removed) return `That phone is no longer registered with Firebase (${r.codes.join(', ')}). Turn push notifications off and on again on it.`
  return `Firebase refused the test (${r.codes.join(', ') || 'no reason given'}).`
}

/** Settings switch on: Android permission prompt (13+), then register. Throws a message to show when it can't. */
export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new Error('Update the VYBE app to get push notifications.')
  const { P } = await plugin()
  let p = await P.checkPermissions()
  if (p.receive === 'prompt' || p.receive === 'prompt-with-rationale') p = await P.requestPermissions()
  if (p.receive !== 'granted') throw new Error('Notifications are blocked for VYBE. Allow them in your phone settings (Apps → VYBE → Notifications).')
  await register()
  flag.set(true)
}

/** Settings switch off, and sign-out: this phone stops receiving pushes for this member. */
export async function disablePush(): Promise<void> {
  flag.set(false)
  write(ERR, null)
  if (!pushSupported()) return
  if (token) await supabase.rpc('push_unregister', { p_token: token }).then(() => {}, () => {})
  token = null
  try { await (await plugin()).P.unregister() } catch { /* already gone */ }
}

/** Before signing out: this phone switches to private pushes (no names) for the member leaving, until someone signs in. */
export async function releasePushForSignOut(): Promise<void> {
  if (!pushSupported() || !token) return
  // The phone keeps getting private pushes (no names) until someone signs in again; Settings → off stops them.
  await supabase.rpc('push_sign_out', { p_token: token }).then(() => {}, () => {})
  token = null
}

/** Whether the reminder card may ask: push is off, the member never switched it off, and it was not put off recently. */
const SNOOZE = 'vybe:push-asked'
export const pushAskDue = () => { if (flag.off()) return false; const t = Number(read(SNOOZE) ?? 0); return !(t > Date.now() - 3 * 864e5) }
export const snoozePushAsk = () => write(SNOOZE, String(Date.now()))

/**
 * Mounted once in the signed-in shell:
 *  - Registers this phone by itself when Android already allows VYBE's notifications (Android 12 and older, or allowed
 *    before), unless the member switched push off in Settings. Before this, a phone was only registered after someone
 *    found the switch or the one-time card, so no phone ever was.
 *  - Refreshes the token (it can change), opens the right screen when a push is tapped, and shows a push that arrives
 *    while VYBE is open (Android puts it in the notification panel only when the app is in the background).
 */
export function usePush(uid: string | null | undefined, onForeground?: (title: string, body: string, route: string) => void) {
  const go = useNavigate()
  useEffect(() => {
    if (!uid || !pushSupported()) return
    const hs: PluginListenerHandle[] = []
    let stop = false
    void plugin().then(async ({ P }) => {
      const add = async (h: Promise<PluginListenerHandle>) => { const x = await h; if (stop) void x.remove(); else hs.push(x) }
      await add(P.addListener('pushNotificationActionPerformed', a => {
        const route = String((a.notification.data as { route?: string } | undefined)?.route ?? '')
        go(route.startsWith('/app') ? route : '/app/notifications')
      }))
      // From shell 6 the app itself puts it in the notification panel (presentationOptions), so no second copy here.
      const shell = await import('@capacitor/app').then(m => m.App.getInfo()).then(i => Number(/^\d+\.(\d+)\./.exec(i.version)?.[1] ?? 0)).catch(() => 0)
      await add(P.addListener('pushNotificationReceived', n => {
        if (shell >= 6) return
        const route = String((n.data as { route?: string } | undefined)?.route ?? '/app/notifications')
        onForeground?.(n.title || 'VYBE', n.body || 'You have a new notification', route.startsWith('/app') ? route : '/app/notifications')
      }))
      if (stop || flag.off()) return
      if ((await P.checkPermissions()).receive !== 'granted') return
      await register().then(() => flag.set(true), () => {})
    }).catch(() => {})
    return () => { stop = true; hs.forEach(h => void h.remove()) }
  }, [uid, go, onForeground])
}
