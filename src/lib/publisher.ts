import { useSyncExternalStore } from 'react'
import type { Post } from './types'

/**
 * Facebook-style publishing: tapping Post or Share hands the work to this queue and the member goes straight back to the
 * feed. The upload and the save carry on here (outside any screen, so leaving the composer does not stop them); a slim bar
 * shows progress, then a short "Shared" confirmation. A failure keeps everything in memory so one tap retries it.
 *
 * Nothing is lost silently: closing the tab while something is still publishing asks first.
 */
export type PublishKind = 'post' | 'memory' | 'reel'
export interface PublishJob {
  id: string; kind: PublishKind; label: string; thumb: string | null
  /** 0–1 when known, null while it cannot be measured (the bar then shows motion instead of a number). */
  progress: number | null
  /** waiting: held until the connection is back (or a short automatic retry); it then sends by itself. */
  status: 'running' | 'waiting' | 'failed' | 'done'; error?: string
}
type Run = (report: (p: number) => void) => Promise<Post | null | void>
interface Entry { job: PublishJob; run: Run; onDiscard?: () => void; autoTries: number; timer?: ReturnType<typeof setTimeout> }

/** Fired with the saved post (detail) when a post or reel is published, so the feed can show it without reloading. */
export const POSTED_EVENT = 'vybe:posted'
/** Fired when a memory is published, so the memory rail refreshes. */
export const MEMORY_POSTED_EVENT = 'vybe:memory-posted'
const DONE_MS = 2600

const entries = new Map<string, Entry>()
let snapshot: PublishJob[] = []
const subs = new Set<() => void>()
const emit = () => { snapshot = [...entries.values()].map(e => e.job); subs.forEach(f => f()) }
const patch = (id: string, p: Partial<PublishJob>) => { const e = entries.get(id); if (e) { e.job = { ...e.job, ...p }; emit() } }

/** A readable reason for any failure: Error, a database error object ({ message }) or anything else, never "[object Object]". */
export const failure = (err: unknown): string => {
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') return (err as { message: string }).message
  return typeof err === 'string' && err ? err : 'Something went wrong'
}
/** A failure caused by the connection (not by the post itself): worth sending again by itself. */
export const isConnectionFailure = (msg: string) => /network|fetch|connection|timed? ?out|offline|load failed|failed to send|unreachable|ERR_|503|502|504/i.test(msg)
/** Automatic retries while online after a connection failure, then the member decides (Retry / Discard). */
export const AUTO_RETRY_MS = [3000, 10000]
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false
/** Pure: what to do after a failure (unit-tested). */
export function afterFailure(msg: string, offline: boolean, autoTries: number): { status: 'waiting' | 'failed'; retryInMs: number | null } {
  if (!isConnectionFailure(msg) && !offline) return { status: 'failed', retryInMs: null }
  if (offline) return { status: 'waiting', retryInMs: null }                                   // sends when 'online' fires
  return autoTries < AUTO_RETRY_MS.length ? { status: 'waiting', retryInMs: AUTO_RETRY_MS[autoTries] } : { status: 'failed', retryInMs: null }
}
function start(id: string) {
  const e = entries.get(id); if (!e) return
  if (e.timer) { clearTimeout(e.timer); e.timer = undefined }
  if (isOffline()) { patch(id, { status: 'waiting', error: 'offline' }); return }
  patch(id, { status: 'running', error: undefined })
  let last = 0
  const report = (p: number) => { const v = Math.max(0, Math.min(1, p)); if (Math.abs(v - last) >= 0.01 || v === 1) { last = v; patch(id, { progress: v }) } }
  e.run(report).then(result => {
    patch(id, { status: 'done', progress: 1 })
    if (e.job.kind === 'memory') window.dispatchEvent(new Event(MEMORY_POSTED_EVENT))
    else if (result) window.dispatchEvent(new CustomEvent<Post>(POSTED_EVENT, { detail: result }))
    setTimeout(() => remove(id), DONE_MS)
  }, err => {
    const msg = failure(err), next = afterFailure(msg, isOffline(), e.autoTries)
    patch(id, { status: next.status, error: msg })
    if (next.retryInMs != null) { e.autoTries++; e.timer = setTimeout(() => { e.timer = undefined; if (entries.get(id)?.job.status === 'waiting') start(id) }, next.retryInMs) }
  })
}
function remove(id: string) {
  const e = entries.get(id); if (!e) return
  if (e.job.thumb?.startsWith('blob:')) URL.revokeObjectURL(e.job.thumb)
  entries.delete(id); emit()
}

/** Start publishing in the background. `thumb` (an object URL is fine) is shown in the bar and released afterwards. */
export function publish(kind: PublishKind, label: string, thumb: string | null, run: Run, opts: { onDiscard?: () => void } = {}): string {
  const id = crypto.randomUUID()
  entries.set(id, { job: { id, kind, label, thumb, progress: null, status: 'running' }, run, onDiscard: opts.onDiscard, autoTries: 0 })
  emit(); start(id)
  return id
}
export const retryPublish = (id: string) => { const e = entries.get(id); if (e) e.autoTries = 0; start(id) }
/** Give up on a failed or waiting item: whatever it had uploaded is cleaned up by its own `onDiscard`. */
export function discardPublish(id: string) { const e = entries.get(id); if (!e || e.job.status === 'running') return; if (e.timer) clearTimeout(e.timer); e.onDiscard?.(); remove(id) }
export const dismissPublish = (id: string) => { const e = entries.get(id); if (e?.job.status === 'done') remove(id) }

export function usePublishing(): PublishJob[] {
  return useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => snapshot)
}

if (typeof window !== 'undefined') {
  // Background sync: everything held for the connection sends as soon as the phone is back online.
  window.addEventListener('online', () => { for (const [id, e] of entries) if (e.job.status === 'waiting') { e.autoTries = 0; start(id) } })
  window.addEventListener('beforeunload', e => {
    if (![...entries.values()].some(x => x.job.status === 'running' || x.job.status === 'waiting')) return
    e.preventDefault(); e.returnValue = ''
  })
}
