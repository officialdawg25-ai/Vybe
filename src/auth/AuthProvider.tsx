import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { Navigate, useLocation } from 'react-router-dom'
import { supabase, configured } from '../lib/supabase'
import { rememberSlot } from '../lib/slot'
import { publishProfile } from '../lib/liveProfiles'
import { learnAvatar, resetIdentity } from '../lib/identity'
import { clearFeeds } from '../lib/feedCache'
import { OFFLINE_KEYS, readJson, settleVideo, writeJson } from '../lib/offlineMode'
import { isOffline } from '../lib/offlineMode'
import { prefetchLegalPending } from '../lib/legal'
import type { Profile } from '../lib/types'
import { Spinner } from '../ui'

interface Ctx {
  session: Session | null
  uid: string | null
  profile: Profile | null
  loading: boolean
  refreshProfile: () => Promise<void>
}
const AuthCtx = createContext<Ctx>({ session: null, uid: null, profile: null, loading: true, refreshProfile: async () => {} })
export const useAuth = () => useContext(AuthCtx)

/**
 * "This account has finished onboarding on this device" (only that bit, nothing from the profile). It lets the app open on what
 * the device already has while the profile is asked for, instead of holding every screen on a spinner for that round trip:
 * the only decision the guard takes from the profile is the onboarding redirect, and onboarding is never undone. Removed on
 * sign-out. Without it (first sign-in on this device, or a member still onboarding) the app waits for the profile as before.
 */
const READY_KEY = (uid: string) => `vybe:onboarded:${uid}`
const knownReady = (uid: string) => { try { return localStorage.getItem(READY_KEY(uid)) === '1' } catch { return false } }
const clearReadyHints = () => { try { for (const k of Object.keys(localStorage)) if (k.startsWith('vybe:onboarded:')) localStorage.removeItem(k) } catch { /* private mode */ } }
const markReady = (uid: string, on: boolean) => { try { if (on) localStorage.setItem(READY_KEY(uid), '1'); else localStorage.removeItem(READY_KEY(uid)) } catch { /* private mode */ } }

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(configured)

  // getSession() and the initial auth event both ask for the profile on start-up; share one request per account.
  const inflight = useRef<{ uid: string; p: Promise<void> } | null>(null)
  const last = useRef<string | null>(null)                 // who was signed in, for the sign-out below
  const load = (uid: string | undefined) => {
    if (uid) last.current = uid
    if (!uid) { setProfile(null); return Promise.resolve() }
    if (inflight.current?.uid === uid) return inflight.current.p
    // Your own picture from the last visit, at once: the header and composer show it while the profile is asked for again.
    const kept = readJson<{ uid?: string; avatar?: string | null }>(OFFLINE_KEYS.me)
    if (kept?.uid === uid && kept.avatar) learnAvatar(uid, kept.avatar)
    const p = fetchProfile(uid).finally(() => { if (inflight.current?.p === p) inflight.current = null })
    inflight.current = { uid, p }
    return p
  }
  const fetchProfile = async (uid: string) => {
    // Your own full row (private columns included) comes from my_profile(); other members can only read public columns.
    const own = await supabase.rpc('my_profile')
    const row = (x: unknown): x is Profile => Boolean(x && typeof x === 'object' && !Array.isArray(x) && 'id' in x)
    // Servers without my_profile() yet still allow the old full read of your own row.
    const data = row(own.data) && own.data.id === uid ? own.data : (await supabase.from('profiles').select('*').eq('id', uid).maybeSingle()).data
    if (data) {
      publishProfile(data as Profile)                                           // name and photo shown on your posts/comments
      learnAvatar(uid, (data as Profile).avatar_path ?? null)                   // the server's answer is current: every avatar follows it
      writeJson(OFFLINE_KEYS.me, { uid, avatar: (data as Profile).avatar_path ?? null })   // this account only; removed on sign-out
      markReady(uid, Boolean((data as Profile).onboarded_at))
    }
    setProfile(data as Profile | null)
  }

  useEffect(() => {
    if (!configured) return
    supabase.auth.getSession().then(async ({ data }) => {
      settleVideo(data.session?.user.id ?? null)
      setSession(data.session)
      // Opening straight onto Home: fetch Home's code and the first page of posts alongside the profile check below,
      // rather than one after the other (the feed used to wait for the profile, then for Home's code).
      const path = window.location.pathname
      // The default consent check (ConsentGate around every app screen) goes out now, in parallel with the profile.
      if (data.session && /^\/app(\/|$)/.test(path)) prefetchLegalPending(data.session.user.id)
      if (data.session && /^\/app\/?$/.test(path)) {
        const uid = data.session.user.id
        void import('../pages/Home').catch(() => {})
        void import('../lib/posts').then(m => m.prefetchFirstPage(uid)).catch(() => {})
      } else if (data.session && /^\/app\/discover\/?$/.test(path)) void import('../pages/Discover').catch(() => {})
      else if (data.session && /^\/app\/reels\/?$/.test(path)) void import('../pages/Reels').catch(() => {})
      // Offline: open on what this device already has; the profile loads in the background (its requests would only retry).
      if (data.session && (isOffline() || knownReady(data.session.user.id))) { setLoading(false); void load(data.session.user.id); return }
      await load(data.session?.user.id)
      setLoading(false)
    })
    // Each tab has its own account slot (see lib/slot.ts). Tabs on the same slot share a session, so we only drop it on an
    // explicit SIGNED_OUT, and re-read it whenever a tab regains focus in case another tab refreshed the token.
    const resync = () => { if (document.visibilityState === 'visible') supabase.auth.getSession().then(({ data }) => { if (data.session) setSession(cur => (cur?.access_token === data.session!.access_token ? cur : data.session)) }) }
    document.addEventListener('visibilitychange', resync); window.addEventListener('focus', resync)
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (!s && event !== 'SIGNED_OUT' && event !== 'INITIAL_SESSION') return
      if (s) settleVideo(s.user.id)
      setSession(s)
      if (s) rememberSlot()
      // Defer: calling supabase inside this callback can deadlock the auth lock.
      setTimeout(() => load(s?.user.id), 0)
      if (event === 'SIGNED_OUT') { setProfile(null); resetIdentity(); clearFeeds(last.current); last.current = null; clearReadyHints() }
    })
    return () => { sub.subscription.unsubscribe(); document.removeEventListener('visibilitychange', resync); window.removeEventListener('focus', resync) }
  }, [])

  const value: Ctx = { session, uid: session?.user.id ?? null, profile, loading, refreshProfile: () => load(session?.user.id) }
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}

/** Route guard. UX only — all authorization is enforced by Row Level Security. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, profile, loading } = useAuth()
  const loc = useLocation()
  if (loading) return <Spinner />
  if (!session) return <Navigate to="/signin" replace state={{ from: loc.pathname + loc.search }} />
  if (profile && !profile.onboarded_at && loc.pathname !== '/app/onboarding') return <Navigate to="/app/onboarding" replace />
  // Onboarding has its own full screen (no app navigation) and is only for people who have not finished it.
  if (profile?.onboarded_at && loc.pathname === '/app/onboarding') return <Navigate to="/app" replace />
  return <>{children}</>
}

/** Only same-origin app paths are accepted as post-login destinations. */
export const safeRedirect = (from: unknown) => (typeof from === 'string' && /^\/(app|admin|org)(\/|$)/.test(from) && !from.includes('//') ? from : '/app')
