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
const FLAG = 'vybe:push'
const flag = { get: () => { try { return localStorage.getItem(FLAG) === 'on' } catch { return false } },
  set: (on: boolean) => { try { if (on) localStorage.setItem(FLAG, 'on'); else localStorage.removeItem(FLAG) } catch { /* private mode */ } } }

let token: string | null = null
const plugin = () => import('@capacitor/push-notifications').then(m => m.PushNotifications)

export const pushSupported = () => isNative && Capacitor.isPluginAvailable('PushNotifications')
export const pushWanted = () => pushSupported() && flag.get()

export type PushState = 'unsupported' | 'update' | 'off' | 'on' | 'blocked'
/** The installed Android app is older than the one that carries push (the web code updates itself; the app shell does not). */
export const pushNeedsUpdate = () => isNative && !Capacitor.isPluginAvailable('PushNotifications')
export async function pushState(): Promise<PushState> {
  if (pushNeedsUpdate()) return 'update'
  if (!pushSupported()) return 'unsupported'
  try {
    const p = await (await plugin()).checkPermissions()
    if (p.receive === 'denied') return 'blocked'
    return flag.get() && p.receive === 'granted' ? 'on' : 'off'
  } catch { return 'unsupported' }
}

/** Asks Android for the token and records it for this member. Resolves once the database has it. */
async function register(): Promise<void> {
  const P = await plugin()
  const version = await import('@capacitor/app').then(m => m.App.getInfo()).then(i => i.version).catch(() => null)
  const got = new Promise<string>((resolve, reject) => {
    const hs: Promise<PluginListenerHandle>[] = []
    const done = () => hs.forEach(h => void h.then(x => x.remove()))
    hs.push(P.addListener('registration', t => { done(); resolve(t.value) }))
    hs.push(P.addListener('registrationError', e => { done(); reject(new Error(e.error || 'Could not register this phone')) }))
    setTimeout(() => { done(); reject(new Error('The phone did not answer. Check your connection and try again.')) }, 20000)
  })
  await P.register()
  const t = await got
  const { error } = await supabase.rpc('push_register', { p_token: t, p_platform: 'android', p_app_version: version })
  if (error) throw new Error('Could not turn on push notifications. Try again.')
  token = t
}

/** Settings switch on: Android permission prompt (13+), then register. Throws a message to show when it can't. */
export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new Error('Update the VYBE app to get push notifications.')
  const P = await plugin()
  let p = await P.checkPermissions()
  if (p.receive === 'prompt' || p.receive === 'prompt-with-rationale') p = await P.requestPermissions()
  if (p.receive !== 'granted') throw new Error('Notifications are blocked for VYBE. Allow them in your phone settings (Apps → VYBE → Notifications).')
  await register()
  flag.set(true)
}

/** Settings switch off, and sign-out: this phone stops receiving pushes for this member. */
export async function disablePush(): Promise<void> {
  flag.set(false)
  if (!pushSupported()) return
  if (token) await supabase.rpc('push_unregister', { p_token: token }).then(() => {}, () => {})
  token = null
  try { await (await plugin()).unregister() } catch { /* already gone */ }
}

/** Before signing out: this phone switches to private pushes (no names) for the member leaving, until someone signs in. */
export async function releasePushForSignOut(): Promise<void> {
  if (!pushSupported() || !token) return
  // The phone keeps getting private pushes (no names) until someone signs in again; Settings → off stops them.
  await supabase.rpc('push_sign_out', { p_token: token }).then(() => {}, () => {})
  token = null
}

/** Mounted once in the signed-in shell: refreshes the token (it can change) and opens the right screen when a push is tapped. */
export function usePush(uid: string | null | undefined) {
  const go = useNavigate()
  useEffect(() => {
    if (!uid || !pushSupported()) return
    let off: PluginListenerHandle | undefined, stop = false
    void plugin().then(async P => {
      const h = await P.addListener('pushNotificationActionPerformed', a => {
        const route = String((a.notification.data as { route?: string } | undefined)?.route ?? '')
        go(route.startsWith('/app') ? route : '/app/notifications')
      })
      if (stop) { void h.remove(); return }
      off = h
      if (flag.get() && (await P.checkPermissions()).receive === 'granted') await register().catch(() => {})
    }).catch(() => {})
    return () => { stop = true; void off?.remove() }
  }, [uid, go])
}
