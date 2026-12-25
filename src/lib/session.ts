import { supabase } from './supabase'
import { detachTab, slotShared } from './slot'
import { releasePushForSignOut } from './push'

/**
 * Signs out of this tab only. When another open tab is signed in through the same account slot, this tab moves to a fresh
 * slot instead, so the other tab stays signed in. Otherwise the session is ended on this device (other devices unaffected).
 * Returns false when the page is reloading.
 */
export async function signOutThisTab(): Promise<boolean> {
  if (slotShared()) { detachTab('/signin'); return false }
  await releasePushForSignOut()
  await stopLiveSharesForSignOut()
  await supabase.auth.signOut({ scope: 'local' })
  return true
}

/** A live location share started on this device ends when its person signs out here (best effort; it expires anyway). */
async function stopLiveSharesForSignOut() {
  try { if (!localStorage.getItem('vybe:live-shares')) return } catch { return }
  try { await (await import('./livemap')).stopShare() } catch { /* offline: it still expires on time */ } finally { (await import('./livemap')).forgetLive() }
}
