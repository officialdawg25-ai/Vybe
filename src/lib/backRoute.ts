/**
 * What the Android Back button or gesture does, in one place (lib/native calls runBack). In order:
 *  1. a full-screen layer with its own history step (lib/backClose: photo and video viewers, the dock fan, profile sheets)
 *     closes, and the page underneath stays exactly where it was;
 *  2. any other open dialog or sheet is asked to close, the same way Escape would;
 *  3. otherwise go back through the screens visited;
 *  4. with nothing to go back to (opened from a notification or a shared link), go up to the screen's parent;
 *  5. only Home (or the sign-in page), with nothing open, leaves the app.
 * The bug this replaces: on Home, opening a photo does not change the address, so Back saw "Home" and closed VYBE.
 */
const ROOTS = ['/', '/app', '/signin']

const clean = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path)
export const isRoot = (path: string) => ROOTS.includes(clean(path))

/** Screens that are a list of their own: something opened under one goes back up to it. */
const PARENTS = ['discover', 'discover/opportunities', 'plans', 'communities', 'messages', 'settings', 'profile/settings', 'bookings',
  'artist-bookings', 'music', 'stage', 'live', 'recaps', 'tickets', 'boost', 'organizations']

export function parentRoute(path: string): string {
  const p = clean(path)
  if (p.startsWith('/admin/')) return '/admin'
  if (p.startsWith('/org/')) return '/org'
  const music = /^\/app\/u\/([^/]+)\/music$/.exec(p)
  if (music) return `/app/u/${music[1]}`
  const parts = p.split('/').filter(Boolean)
  if (parts[0] !== 'app') return '/app'
  for (let n = parts.length - 1; n > 1; n--) {
    const up = parts.slice(1, n).join('/')
    if (PARENTS.includes(up)) return `/app/${up}`
  }
  return '/app'
}

export type BackStep = { do: 'layer' } | { do: 'back' } | { do: 'up'; to: string } | { do: 'exit' }

export function backStep(at: { path: string; layer: boolean; canGoBack: boolean }): BackStep {
  if (at.layer) return { do: 'layer' }
  if (isRoot(at.path)) return { do: 'exit' }
  return at.canGoBack ? { do: 'back' } : { do: 'up', to: parentRoute(at.path) }
}

const openDialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"]')].filter(d => d.getClientRects().length > 0)
const settle = () => new Promise<void>(done => window.setTimeout(done, 90))

/** Ask the dialog on top to close. True when it did something: closed, opened a "discard?" question, or moved on. */
export async function dismissTopDialog(): Promise<boolean> {
  const before = openDialogs()
  const top = before[before.length - 1]
  if (!top) return false
  const href = window.location.href
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  top.dispatchEvent(escape)
  await settle()
  return escape.defaultPrevented || window.location.href !== href || !top.isConnected || openDialogs().length !== before.length
}

export async function runBack(webViewCanGoBack: boolean, exit: () => void): Promise<void> {
  const state = window.history.state as { __vybeLayer?: number; idx?: number } | null
  const layer = state?.__vybeLayer != null
  if (!layer && await dismissTopDialog()) return
  const step = backStep({ path: window.location.pathname, layer, canGoBack: webViewCanGoBack || (state?.idx ?? 0) > 0 })
  if (step.do === 'layer' || step.do === 'back') return window.history.back()
  if (step.do === 'exit') return exit()
  // react-router follows popstate, so this moves the app without adding a step to go "back" to.
  window.history.replaceState({ idx: 0 }, '', step.to)
  window.dispatchEvent(new PopStateEvent('popstate', { state: { idx: 0 } }))
}
