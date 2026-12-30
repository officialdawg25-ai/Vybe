import { useEffect } from 'react'
import { isNative } from './native'
import { supabase } from './supabase'

/** Marks today as active for the signed-in person (update 132): the day, the kind of device and the time, nothing about what they did. */
const EVERY = 5 * 60_000
let last = 0
const os = () => { const u = navigator.userAgent; return /Android/i.test(u) ? 'android' : /iPhone|iPad|iPod/i.test(u) ? 'ios' : /Windows/i.test(u) ? 'windows' : /Mac OS/i.test(u) ? 'macos' : /Linux/i.test(u) ? 'linux' : 'other' }

export function useActivityPing() {
  useEffect(() => {
    const ping = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < EVERY - 5000) return
      last = Date.now()
      void supabase.rpc('activity_ping', { p_platform: isNative ? (os() === 'ios' ? 'ios' : 'android') : 'web', p_os: os() }).then(() => {}, () => {})
    }
    ping()
    const t = setInterval(ping, EVERY)
    document.addEventListener('visibilitychange', ping)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', ping) }
  }, [])
}
