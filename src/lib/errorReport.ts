import { supabase } from './supabase'

/**
 * Tells VYBE's own error list (Administration, Engineering) that something broke: which screen, the error and where in the code.
 * Never who, and never what was on the screen; the database strips addresses, ids, numbers and keys again before it keeps anything.
 * Each error is sent once per visit, ten at most, and only by signed-in people.
 */
const seen = new Set<string>()
/** Not faults in VYBE: no connection, a cancelled request, a browser extension, or a page left open across a release. */
const NOISE = /ResizeObserver|Failed to fetch|Load failed|NetworkError|network request failed|AbortError|aborted|The play\(\) request|NotAllowedError|dynamically imported module|Importing a module script|Loading chunk|^Script error\.?$|extension:\/\//i
/** Two steps of the path are enough to know the screen; names and ids in it are left out. */
export const placeOf = (path: string) => '/' + path.split('/').filter(Boolean).slice(0, 2).map(p => (/^[a-z][a-z-]{1,24}$/.test(p) ? p : '-')).join('/')

export function reportError(e: unknown) {
  const err = e as Partial<Error> | null, message = String(err?.message ?? e ?? ''), stack = String(err?.stack ?? '')
  if (!message || NOISE.test(message) || NOISE.test(stack) || seen.has(message) || seen.size >= 10) return
  seen.add(message)
  void supabase.auth.getSession().then(({ data }) => { if (data.session) return supabase.rpc('report_app_error', { p_place: placeOf(location.pathname), p_message: `${err?.name && err.name !== 'Error' ? `${err.name}: ` : ''}${message}`, p_stack: stack.slice(0, 4000), p_release: __BUILD_ID__ }) }).then(() => {}, () => {})
}
export function watchErrors() {
  const onError = (e: ErrorEvent) => reportError(e.error ?? e.message), onReject = (e: PromiseRejectionEvent) => reportError(e.reason)
  window.addEventListener('error', onError); window.addEventListener('unhandledrejection', onReject)
  return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onReject) }
}
